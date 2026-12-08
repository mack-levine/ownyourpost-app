import 'server-only';
import { createHash } from 'node:crypto';
import { localToUtc } from '@sentstamp/engine';
import { FORMAT_LIBRARY, blankCount, rpcResult, type Aspect } from '@sentstamp/slideshow';
import { can, isRole } from '@/lib/permissions';
import { briefFromRow, loadBrand, loadShow, renderShowAssets, renderShowZip, writeForBrand } from '@/lib/slideshow';
import { studioProviders } from '@/lib/studio-keys';
import { runResearch } from '@/lib/studio-research';
import { adminClient } from '@/lib/supabase/admin';

export interface McpActor { userId: string; workspaceId: string; role: string }

export async function actorForToken(header: string | null): Promise<McpActor | null> {
  const raw = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!raw.startsWith('ssm_')) return null;
  const token_hash = createHash('sha256').update(raw).digest('hex');
  const db = adminClient();
  const { data: token } = await db.from('slideshow_mcp_tokens').select('user_id, workspace_id, revoked_at').eq('token_hash', token_hash).maybeSingle();
  if (!token || token.revoked_at) return null;
  const { data: member } = await db.from('memberships').select('role').eq('user_id', token.user_id).eq('workspace_id', token.workspace_id).maybeSingle();
  if (!isRole(member?.role)) return null;
  return { userId: String(token.user_id), workspaceId: String(token.workspace_id), role: member.role };
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function callStudioTool(actor: McpActor, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { userId, workspaceId, role } = actor;
  if (!isRole(role)) return { error: 'No access.' };
  const db = adminClient();
  const { data: ws } = await db.from('workspaces').select('id, org_id, name, timezone').eq('id', workspaceId).maybeSingle();
  if (!ws) return { error: 'Business not found.' };

  if (name === 'studio_formats') {
    const niche = text(args.niche);
    const q = text(args.query).toLowerCase();
    const rows = FORMAT_LIBRARY.filter((f) => (!niche || f.niche === niche) && (!q || `${f.name} ${f.summary}`.toLowerCase().includes(q)))
      .slice(0, 40)
      .map((f) => ({ id: f.id, name: f.name, niche: f.niche, kind: f.kind, summary: f.summary, slides: f.slides.length }));
    return { formats: rows, total: FORMAT_LIBRARY.length };
  }

  if (name === 'studio_research') {
    if (!can(role, 'workspace.read')) return { error: 'Not allowed.' };
    const brand = await loadBrand(workspaceId, db);
    if (!brand?.research_opt_in) return { error: 'Research is off for this business. An owner turns it on in Slideshow Studio.' };
    const bundle = await runResearch(workspaceId, {
      niche: brand.niche || 'general',
      keywords: list(args.keywords),
      hashtags: list(args.hashtags),
      accounts: list(args.accounts),
      limit: 8,
    }, { allowSample: true });
    return bundle;
  }

  if (name === 'studio_get') {
    const loaded = await loadShow(workspaceId, text(args.slideshowId), db);
    if (!loaded) return { error: 'Slideshow not found.' };
    return {
      id: loaded.show.id, revision: loaded.show.revision ?? 0, title: loaded.show.title, caption: loaded.show.caption, aspect: loaded.show.aspect, postId: loaded.show.post_id,
      slides: loaded.slides.map((s) => ({ id: s.id, position: s.position, role: s.role, text: s.body })),
    };
  }

  if (!can(role, 'post.draft')) return { error: 'Not allowed to change slideshows.' };

  if (name === 'studio_generate') {
    const format = FORMAT_LIBRARY.find((f) => f.id === text(args.formatId));
    if (!format) return { error: 'Unknown format id.' };
    const aspect: Aspect = args.aspect === '4:5' ? '4:5' : '9:16';
    const brand = briefFromRow(await loadBrand(workspaceId, db), String(ws.name));
    const draft = await writeForBrand(brand, format, text(args.angle), aspect, await studioProviders(workspaceId));
    const { persistDraft } = await import('@/lib/slideshow');
    const id = await persistDraft({ workspaceId, userId, orgId: String(ws.org_id), draft, aspect });
    const blanks = blankCount(draft.slides.map((sl) => ({ text: sl.text, hasPicture: !!sl.image })), draft.caption);
    return { slideshowId: id, title: draft.title, caption: draft.caption, ...(blanks ? { blanks, note: 'Some text is a [Fill in: ...] blank. It cannot be scheduled until every blank is filled with a fact the owner gave.' } : {}) };
  }

  if (name === 'studio_edit') {
    const slideshowId = text(args.slideshowId);
    const loaded = await loadShow(workspaceId, slideshowId, db);
    if (!loaded) return { error: 'Slideshow not found.' };
    if (loaded.show.post_id) return { error: 'Already on the calendar. Copy it in the app first.' };
    // The version the agent read with studio_get: a person's newer change is never overwritten.
    const readRevision = args.revision;
    if (typeof readRevision !== 'number' || !Number.isInteger(readRevision)) return { error: 'Send the revision that studio_get returned, so a newer change is not overwritten.' };
    const edits = new Map<string, string>();
    for (const edit of Array.isArray(args.slides) ? args.slides : []) {
      const row = (edit && typeof edit === 'object' ? edit : {}) as { id?: unknown; text?: unknown };
      if (typeof row.id !== 'string' || typeof row.text !== 'string') return { error: 'Each slide edit needs an id and text.' };
      if (!loaded.slides.some((sl) => sl.id === row.id)) return { error: `Slide ${row.id} is not in this slideshow. Nothing changed.` };
      edits.set(row.id, row.text);
    }
    // Refused, not cut: the part cut off could be the condition on a claim.
    if (typeof args.caption === 'string' && args.caption.trim().length > 4000) return { error: 'The caption is over 4,000 characters. Nothing changed.' };
    if ([...edits.values()].some((t) => t.length > 280)) return { error: 'A slide is over 280 characters. Nothing changed.' };
    const { error: saveError } = await db.rpc('slideshow_save_slides', {
      p_actor: userId, p_workspace_id: workspaceId, p_slideshow_id: slideshowId,
      p_slides: loaded.slides.map((sl) => ({ id: sl.id, text: edits.get(sl.id) ?? sl.body, style: sl.text_style, color: sl.text_color, align: sl.align, y: sl.y_percent, darken: sl.darken })),
      ...(typeof args.caption === 'string' ? { p_caption: args.caption.trim() } : {}),
      p_revision: readRevision,
    });
    if (saveError) {
      return { error: /already_scheduled/.test(saveError.message) ? 'Already on the calendar. Nothing changed.'
        : /slides_changed/.test(saveError.message) ? 'Someone changed this slideshow since you read it. Read it again with studio_get. Nothing changed.' : 'The edit did not save. Nothing changed.' };
    }
    return { ok: true, slideshowId };
  }

  if (name === 'studio_export') {
    const loaded = await loadShow(workspaceId, text(args.slideshowId), db);
    if (!loaded) return { error: 'Slideshow not found.' };
    const zip = await renderShowZip(workspaceId, loaded.slides, loaded.show.aspect, loaded.show.title || 'slideshow');
    if (zip.length > 3_000_000) return { error: 'The zip is too large to return here. Download it in Slideshow Studio.', slideshowId: loaded.show.id };
    return { filename: 'slideshow.zip', zipBase64: Buffer.from(zip).toString('base64'), slides: loaded.slides.length };
  }

  if (name === 'studio_schedule') {
    const loaded = await loadShow(workspaceId, text(args.slideshowId), db);
    if (!loaded || loaded.show.post_id) return { error: 'Slideshow missing, or already scheduled.' };
    if (blankCount(loaded.slides.map((sl) => ({ text: sl.body, hasPicture: !!sl.media_asset_id })), loaded.show.caption) > 0) return { error: 'Some slides or the caption still have a [Fill in] blank. Nothing was scheduled.' };
    const accountId = text(args.accountId);
    const { data: account } = await db.from('social_accounts').select('id, platform, publish_mode').eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
    if (!account) return { error: 'Account not found.' };
    // An agent never makes a post that goes out by itself and never gives TikTok's consent: a person does
    // both in the app. On a hand-posted account it may set a reminder time; on an account Own Your Post publishes
    // to itself it only leaves an undated draft, which a person schedules and approves.
    if (account.platform === 'tiktok' && account.publish_mode === 'auto') {
      return { error: 'This TikTok account posts from Own Your Post, which needs a person to agree to TikTok\'s terms. Schedule it in Slideshow Studio.' };
    }
    const handPosted = account.publish_mode !== 'auto';
    const mode = handPosted && text(args.mode) !== 'draft' ? 'reminder' : 'draft';
    let when: string | null = null;
    if (mode === 'reminder') {
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(args.date));
      const time = /^(\d{2}):(\d{2})$/.exec(text(args.time));
      if (!date || !time) return { error: 'Provide date YYYY-MM-DD and time HH:MM, or mode draft.' };
      const at = localToUtc({ year: +date[1]!, month: +date[2]!, day: +date[3]!, hour: +time[1]!, minute: +time[2]! }, String(ws.timezone));
      if (at.utcMs < Date.now() - 60_000) return { error: 'That time has passed.' };
      when = new Date(at.utcMs).toISOString();
    }
    const target: Record<string, string> = { accountId, ...(mode === 'reminder' ? { handOnly: 'true' } : {}) };
    const media = await renderShowAssets({ workspaceId, userId, orgId: String(ws.org_id), slides: loaded.slides, aspect: loaded.show.aspect });
    const caption = [loaded.show.caption, ...(loaded.show.hashtags ?? []).map((t: string) => `#${t}`)].filter(Boolean).join('\n');
    const { data: postId, error } = await db.rpc('slideshow_schedule_post', {
      p_actor: userId, p_workspace_id: workspaceId, p_slideshow_id: loaded.show.id, p_caption: caption,
      p_scheduled_at: when, p_tz: ws.timezone, p_targets: [target], p_media: media, p_child_ok: false,
      p_revision: loaded.show.revision ?? null,
    });
    if (error || typeof postId !== 'string') return { error: error?.message ?? 'Schedule failed.' };
    return { postId, mode, ...(handPosted ? {} : { note: 'Saved as a draft. A person picks the time and approves it in Own Your Post.' }) };
  }

  return { error: 'Unknown tool.' };
}

export function toolMessage(id: unknown, payload: unknown) {
  const textOut = JSON.stringify(payload);
  return rpcResult(id, { content: [{ type: 'text', text: textOut }], isError: !!(payload && typeof payload === 'object' && 'error' in payload) });
}

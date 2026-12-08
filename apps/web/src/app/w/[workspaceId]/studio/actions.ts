'use server';

import { FORMAT_LIBRARY, blankCount, imagePrompt, importProductUrl, providersFromEnv, type Aspect, type ImagePolicy, type PictureSource, type PlugMode, type SlideshowFormat } from '@sentstamp/slideshow';
import { checkFileType } from '@sentstamp/media/upload';
import { imageInfo } from '@/lib/image-size';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { practiceMode } from '@/lib/dev/fixture-client';
import { guardedPageFetch } from '@/lib/safe-fetch';
import { briefFromRow, copySlideshow, formatFromOwner, loadBrand, loadShow, persistDraft, renderShowAssets, replaceSlidePicture, writeForBrand } from '@/lib/slideshow';
import { adminClient } from '@/lib/supabase/admin';

export interface StudioState { errors: string[]; revision?: number; saved?: { caption: string; hashtags: string } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLICIES = new Set<ImagePolicy>(['real_photos', 'illustrated', 'generated_ok']);
const PLUGS = new Set<PlugMode>(['none', 'caption', 'end_slide', 'both']);
const ASPECTS = new Set<Aspect>(['9:16', '4:5']);

function words(raw: FormDataEntryValue | null): string[] {
  return String(raw ?? '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 20);
}

export async function saveBrand(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'brand.edit');
  const policy = String(form.get('image_policy') ?? 'real_photos');
  const plug = String(form.get('plug_mode') ?? 'caption');
  if (!POLICIES.has(policy as ImagePolicy) || !PLUGS.has(plug as PlugMode)) redirect(`/w/${workspaceId}/studio/brand?notice=failed`);
  const row = {
    workspace_id: workspaceId,
    product_name: String(form.get('product_name') ?? '').trim().slice(0, 120),
    product_url: String(form.get('product_url') ?? '').trim().slice(0, 300) || null,
    description: String(form.get('description') ?? '').trim().slice(0, 2000),
    voice: String(form.get('voice') ?? '').trim().slice(0, 800),
    audience: String(form.get('audience') ?? '').trim().slice(0, 300),
    niche: String(form.get('niche') ?? 'general').slice(0, 40),
    image_policy: policy,
    image_keywords: words(form.get('keywords')),
    plug_mode: plug,
    shows_children: form.get('shows_children') === 'on',
    extra_banned: words(form.get('extra_banned')).map((w) => w.toLowerCase()),
    updated_at: new Date().toISOString(),
  };
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/brand?notice=saved`);
  const { error } = await adminClient().from('slideshow_brands').upsert(row);
  if (error) redirect(`/w/${workspaceId}/studio/brand?notice=failed`);
  await adminClient().from('audit_log').insert({
    org_id: workspace.org_id, workspace_id: workspaceId, actor_kind: 'user', actor_id: userId,
    action: 'slideshow.brand', subject_type: 'workspace', subject_id: workspaceId,
    after: { niche: row.niche, image_policy: row.image_policy, shows_children: row.shows_children },
  });
  redirect(`/w/${workspaceId}/studio/brand?notice=saved`);
}

export async function importBrandUrl(workspaceId: string, form: FormData) {
  await requireWorkspaceAction(workspaceId, 'brand.edit');
  const raw = String(form.get('product_url') ?? '').trim();
  const back = `/w/${workspaceId}/studio/brand`;
  try {
    const page = await importProductUrl(raw, guardedPageFetch({ maxBytes: 1_000_000, totalMs: 10_000 }));
    if (practiceMode()) redirect(`${back}?notice=imported`);
    const existing = await loadBrand(workspaceId);
    await adminClient().from('slideshow_brands').upsert({
      workspace_id: workspaceId,
      product_name: page.name || existing?.product_name || '',
      product_url: page.finalUrl,
      description: page.description || existing?.description || '',
      voice: existing?.voice ?? '',
      audience: existing?.audience ?? '',
      niche: existing?.niche || 'general',
      image_policy: existing?.image_policy ?? 'real_photos',
      image_keywords: existing?.image_keywords ?? [],
      plug_mode: existing?.plug_mode ?? 'caption',
      shows_children: existing?.shows_children === true,
      extra_banned: existing?.extra_banned ?? [],
      updated_at: new Date().toISOString(),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'That page could not be read.';
    redirect(`${back}?notice=import_failed&why=${encodeURIComponent(msg.slice(0, 180))}`);
  }
  redirect(`${back}?notice=imported`);
}

export async function addReference(workspaceId: string, form: FormData) {
  await requireWorkspaceAction(workspaceId, 'post.draft');
  const caption = String(form.get('caption') ?? '').trim().slice(0, 4000);
  const note = String(form.get('note') ?? '').trim().slice(0, 500);
  if (caption.length < 8 && note.length < 8) redirect(`/w/${workspaceId}/studio/formats?notice=thin`);
  const images: { mediaType: string; base64: string }[] = [];
  for (const file of form.getAll('shots')) {
    if (!(file instanceof File) || file.size < 32 || file.size > 4_000_000) continue;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) continue;
    images.push({ mediaType: file.type, base64: Buffer.from(await file.arrayBuffer()).toString('base64') });
    if (images.length >= 6) break;
  }
  const format = await formatFromOwner(caption, note, images);
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/formats?notice=reference`);
  const { error } = await adminClient().from('slideshow_formats').insert({
    id: crypto.randomUUID(), workspace_id: workspaceId, name: format.name, niche: format.niche, kind: format.kind,
    summary: format.summary, slide_roles: format.slides,
  });
  if (error) redirect(`/w/${workspaceId}/studio/formats?notice=failed`);
  redirect(`/w/${workspaceId}/studio/formats?notice=reference`);
}

function libraryOrCustom(id: string, custom: { name: string; niche: string; kind: string; summary: string; slide_roles: unknown } | null): SlideshowFormat | null {
  const known = FORMAT_LIBRARY.find((f) => f.id === id);
  if (known) return known;
  if (!custom || !Array.isArray(custom.slide_roles)) return null;
  const slides = (custom.slide_roles as { role?: string; guidance?: string; line?: string }[]).filter((s) => s && typeof s.guidance === 'string');
  if (slides.length < 3) return null;
  return {
    id, name: custom.name, niche: custom.niche, kind: (custom.kind as SlideshowFormat['kind']) || 'story', summary: custom.summary,
    slides: slides.map((s) => ({
      role: (s.role as SlideshowFormat['slides'][number]['role']) || 'point',
      guidance: s.guidance || '',
      line: s.line || '{detail}',
    })),
  };
}

export async function generateSlideshow(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const formatId = String(form.get('format') ?? '');
  const aspect = String(form.get('aspect') ?? '9:16');
  const angle = String(form.get('angle') ?? '').slice(0, 280);
  if (!ASPECTS.has(aspect as Aspect)) redirect(`/w/${workspaceId}/studio/new?notice=failed`);
  const { data: custom } = UUID.test(formatId)
    ? await adminClient().from('slideshow_formats').select('name, niche, kind, summary, slide_roles').eq('workspace_id', workspaceId).eq('id', formatId).maybeSingle()
    : { data: null };
  const format = libraryOrCustom(formatId, custom);
  if (!format) redirect(`/w/${workspaceId}/studio/new?notice=format`);
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/00000000-0000-4000-8000-000800000001?notice=wrote`);
  const brand = briefFromRow(await loadBrand(workspaceId), workspace.name);
  const { studioProviders } = await import('@/lib/studio-keys');
  const providers = await studioProviders(workspaceId);
  const draft = await writeForBrand(brand, format, angle, aspect as Aspect, providers);
  // A key is set but the ready-made wording was used: say so, and keep the reason in the log.
  const fellBack = !!providers.text && draft.writer !== 'model';
  if (fellBack) console.warn(`slideshow writer fell back: ${draft.notes[0] ?? 'no reason'}`);
  const id = await persistDraft({ workspaceId, userId, orgId: workspace.org_id, draft, aspect: aspect as Aspect });
  const notice = draft.writer === 'model' ? 'wrote' : !fellBack ? 'blanks' : /credit balance/i.test(draft.notes[0] ?? '') ? 'no_credit' : 'ready_made';
  redirect(`/w/${workspaceId}/studio/${id}?notice=${notice}`);
}

export interface SlideEdit {
  id: string;
  text: string;
  style: 'outline' | 'shadow' | 'plain';
  color: string;
  align: 'left' | 'center';
  y: number;
  darken: number;
}

export async function saveSlides(workspaceId: string, slideshowId: string, payload: { aspect: Aspect; caption: string; hashtags: string; slides: SlideEdit[]; revision: number }): Promise<StudioState> {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(slideshowId)) return { errors: ['That slideshow is not here.'] };
  if (practiceMode()) return { errors: [] };
  const loaded = await loadShow(workspaceId, slideshowId);
  if (!loaded) return { errors: ['That slideshow is not here.'] };
  if (loaded.show.post_id) return { errors: ['This one is already on the calendar. Duplicate it from Slideshows if you want another version.'] };
  const db = adminClient();
  const tags = payload.hashtags.split(/[\s,#]+/).map((t) => t.trim()).filter(Boolean).slice(0, 8);
  // Order, text, caption, tags and size in one step; it refuses if the slides changed underneath or the
  // slideshow went onto the calendar meanwhile.
  const { data: revision, error: saveError } = await db.rpc('slideshow_save_slides', {
    p_actor: userId, p_workspace_id: workspaceId, p_slideshow_id: slideshowId,
    p_slides: payload.slides.map((s) => ({ id: s.id, text: s.text, style: s.style, color: s.color, align: s.align, y: s.y, darken: s.darken })),
    p_caption: payload.caption.slice(0, 4000), p_hashtags: tags, p_aspect: payload.aspect,
    p_revision: Number.isInteger(payload.revision) ? payload.revision : -1,
  });
  if (saveError) {
    return { errors: [/slides_changed/.test(saveError.message) ? 'Someone changed this slideshow since you opened it. Reload, then save again. Nothing changed.'
      : /already_scheduled/.test(saveError.message) ? 'This one is already on the calendar. Nothing changed.' : 'That did not save. Nothing changed.'] };
  }
  // The schedule form carries the version on screen, so the page has to pick up the new one.
  revalidatePath(`/w/${workspaceId}/studio/${slideshowId}`);
  // What the server kept (tags and caption are capped), so the editor shows exactly that.
  return { errors: [], revision: Number(revision), saved: { caption: payload.caption.slice(0, 4000), hashtags: tags.map((t) => `#${t}`).join(' ') } };
}

export interface PhotoHit { url: string; thumbUrl: string; credit: string; source: 'unsplash' | 'pexels'; width: number; height: number }

export async function searchSlidePhotos(workspaceId: string, query: string): Promise<{ photos: PhotoHit[]; error?: string }> {
  await requireWorkspaceAction(workspaceId, 'post.draft');
  const q = query.trim().slice(0, 80);
  if (q.length < 2) return { photos: [], error: 'Type at least two letters.' };
  const brand = await loadBrand(workspaceId);
  if ((brand?.image_policy ?? 'real_photos') === 'illustrated') {
    return { photos: [], error: 'This brand uses drawings, not stock photos.' };
  }
  const stock = providersFromEnv().stock;
  if (!stock) return { photos: [], error: 'No photo service is configured. Upload a picture, or use the color plate.' };
  try {
    const photos = await stock.search(q, 6);
    return { photos };
  } catch (e) {
    return { photos: [], error: e instanceof Error ? e.message : 'The photo search did not answer.' };
  }
}

export async function setSlidePicture(
  workspaceId: string, slideshowId: string, slideId: string,
  input: { source: PictureSource; assetId?: string; remoteUrl?: string; credit?: string; width?: number; height?: number; text?: string; revision: number },
  file?: File,
): Promise<{ errors: string[]; imageUrl: string | null; credit: string | null; revision?: number }> {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (practiceMode()) return { errors: ['Practice mode does not keep new pictures. They save on a real database.'], imageUrl: null, credit: null };
  const brand = await loadBrand(workspaceId);
  const policy = brand?.image_policy ?? 'real_photos';
  try {
    if (input.source === 'generated') {
      const images = providersFromEnv().images;
      if (!images) return { errors: ['No picture model is configured.'], imageUrl: null, credit: null };
      const loaded = await loadShow(workspaceId, slideshowId);
      const slide = loaded?.slides.find((s) => s.id === slideId);
      if (!slide || !loaded) return { errors: ['That slide is not here.'], imageUrl: null, credit: null };
      const brief = briefFromRow(brand, workspace.name);
      const made = await images.generate(imagePrompt(brief, {
        role: slide.role, text: input.text || slide.body, style: slide.text_style, color: slide.text_color,
        align: slide.align, y: slide.y_percent, darken: slide.darken, plateFrom: slide.plate_from, plateTo: slide.plate_to,
      }, loaded.show.aspect), loaded.show.aspect);
      const saved = await replaceSlidePicture({
        workspaceId, userId, orgId: workspace.org_id, slideshowId, slideId, policy, source: 'generated', revision: input.revision,
        bytes: made.bytes, mime: made.mime, width: loaded.show.aspect === '9:16' ? 1024 : 1024, height: loaded.show.aspect === '9:16' ? 1536 : 1024,
      });
      revalidatePath(`/w/${workspaceId}/studio/${slideshowId}`);
      return { errors: [], ...saved };
    }
    if (file && file.size > 0) {
      if (file.size > 8_000_000) return { errors: ['That picture is over 8 MB.'], imageUrl: null, credit: null };
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sniffed = checkFileType(file.type || 'image/jpeg', bytes);
      if (!sniffed.ok) return { errors: ['Use a JPEG or PNG.'], imageUrl: null, credit: null };
      const info = imageInfo(bytes);
      if (!info) return { errors: ['Use a JPEG or PNG.'], imageUrl: null, credit: null };
      const saved = await replaceSlidePicture({
        workspaceId, userId, orgId: workspace.org_id, slideshowId, slideId, policy, source: 'upload', revision: input.revision,
        bytes, mime: info.mime, width: info.width, height: info.height,
      });
      revalidatePath(`/w/${workspaceId}/studio/${slideshowId}`);
      return { errors: [], ...saved };
    }
    const saved = await replaceSlidePicture({
      workspaceId, userId, orgId: workspace.org_id, slideshowId, slideId, policy, source: input.source, revision: input.revision,
      ...(input.assetId ? { existingAssetId: input.assetId } : {}),
      ...(input.remoteUrl ? { remoteUrl: input.remoteUrl } : {}),
      ...(input.credit ? { credit: input.credit } : {}),
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
    });
    revalidatePath(`/w/${workspaceId}/studio/${slideshowId}`);
    return { errors: [], ...saved };
  } catch (e) {
    return { errors: [e instanceof Error ? e.message : 'The picture did not save.'], imageUrl: null, credit: null };
  }
}

export async function duplicateSlideshow(workspaceId: string, slideshowId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/${slideshowId}?notice=practice_copy`);
  const id = await copySlideshow({ workspaceId, userId, slideshowId }).catch(() => null);
  if (!id) redirect(`/w/${workspaceId}/studio/${slideshowId}?notice=failed`);
  redirect(`/w/${workspaceId}/studio/${id}?notice=copied`);
}

export async function scheduleSlideshow(workspaceId: string, slideshowId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const back = `/w/${workspaceId}/studio/${slideshowId}`;
  const loaded = await loadShow(workspaceId, slideshowId);
  if (!loaded) redirect(`/w/${workspaceId}/studio?notice=missing`);
  if (loaded.show.post_id) redirect(`/w/${workspace.id}/posts/${loaded.show.post_id}`);
  const accountId = String(form.get('account') ?? '');
  if (!UUID.test(accountId)) redirect(`${back}?notice=account`);
  // The version on screen when the person pressed Schedule: their approval and consent are for that one.
  if (form.get('revision') === 'unsaved') redirect(`${back}?notice=unsaved`);
  const seen = Number(form.get('revision'));
  if (!Number.isInteger(seen) || seen < 0 || seen !== (loaded.show.revision ?? 0)) redirect(`${back}?notice=changed`);
  if (blankCount(loaded.slides.map((s) => ({ text: s.body, hasPicture: !!s.media_asset_id })), loaded.show.caption) > 0) redirect(`${back}?notice=unfilled`);
  const intent = String(form.get('intent') ?? 'reminder');
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(form.get('date') ?? ''));
  const time = /^(\d{2}):(\d{2})$/.exec(String(form.get('time') ?? ''));
  let when: string | null = null;
  if (form.get('when') !== 'draft') {
    if (!date || !time) redirect(`${back}?notice=time`);
    const { localToUtc } = await import('@sentstamp/engine');
    const at = localToUtc({ year: +date[1]!, month: +date[2]!, day: +date[3]!, hour: +time[1]!, minute: +time[2]! }, workspace.timezone);
    if (at.utcMs < Date.now() - 60_000) redirect(`${back}?notice=time`);
    when = new Date(at.utcMs).toISOString();
  }
  if (practiceMode()) redirect(`/w/${workspaceId}/posts?notice=draft`);
  const { data: account } = await adminClient().from('social_accounts').select('id, platform, publish_mode').eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account) redirect(`${back}?notice=account`);
  const target: Record<string, string> = { accountId };
  // A connected TikTok account posts from Own Your Post, so a reminder there would fail TikTok's consent check later.
  if (account.platform === 'tiktok' && account.publish_mode === 'auto' && intent === 'reminder') redirect(`${back}?notice=tiktok_reminder`);
  if (account.platform === 'tiktok' && account.publish_mode === 'auto' && intent !== 'reminder') {
    // The approval names the version it was given for (tiktok-fields.tsx); an edit saved since then voids it.
    target.consentGiven = String(form.get('consent') ?? '') === String(seen) ? 'true' : 'false';
    target.postMode = intent === 'direct' ? 'DIRECT_POST' : 'MEDIA_UPLOAD';
    if (intent === 'direct') target.privacyLevel = String(form.get('privacy') ?? '');
    if (form.get('commercial') === 'on' && form.get('your_brand') !== 'on' && form.get('branded') !== 'on') {
      redirect(`${back}?notice=commercial`);
    }
    if (form.get('allow_comment') === 'on') target.allowComment = 'true';
    if (form.get('your_brand') === 'on') target.yourBrand = 'true';
    if (form.get('branded') === 'on') target.brandedContent = 'true';
    if (form.get('synthetic') === 'on') target.disclosureAigc = 'true';
  }
  let media: string[];
  try {
    media = await renderShowAssets({
      workspaceId, userId, orgId: workspace.org_id, slides: loaded.slides, aspect: loaded.show.aspect,
    });
  } catch (e) {
    redirect(`${back}?notice=${e instanceof Error && e.message === 'picture_missing' ? 'picture' : 'render'}`);
  }
  const caption = [loaded.show.caption, ...(loaded.show.hashtags ?? []).map((t) => `#${t}`)].filter(Boolean).join('\n');
  const { data: postId, error } = await adminClient().rpc('slideshow_schedule_post', {
    p_actor: userId, p_workspace_id: workspaceId, p_slideshow_id: slideshowId, p_caption: caption,
    p_scheduled_at: when, p_tz: workspace.timezone, p_targets: [target], p_media: media, p_child_ok: form.get('child_ok') === 'on',
    p_revision: seen,
  });
  if (error || typeof postId !== 'string') {
    const code = /tiktok_consent/.test(error?.message ?? '') ? 'consent'
      : /tiktok_privacy/.test(error?.message ?? '') ? 'privacy'
      : /tiktok_owner/.test(error?.message ?? '') ? 'owner'
      : /child_consent/.test(error?.message ?? '') ? 'child'
      : /time_in_past/.test(error?.message ?? '') ? 'time'
      : /slideshow_changed|already_scheduled/.test(error?.message ?? '') ? 'changed'
      : /has_blanks/.test(error?.message ?? '') ? 'unfilled'
      : /photo_shape_instagram/.test(error?.message ?? '') ? 'shape'
      : 'failed';
    redirect(`${back}?notice=${code}`);
  }
  redirect(`/w/${workspaceId}/posts/${postId}?notice=${when ? 'created' : 'draft'}`);
}

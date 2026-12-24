import 'server-only';
import { listPinterestBoards, threadParts } from '@sentstamp/connectors';
import { fileName } from '@/app/ui/media-view';
import type { ComposerAccount, LibraryPhoto, PinBoards } from '@/app/w/[workspaceId]/posts/new/composer';
import { COMPOSER_ACCOUNT_COLUMNS, composerAccount } from '@/lib/composer-accounts';
import { signedMediaUrls } from '@/lib/media-server';
import { pinterestSessions } from '@/lib/pinterest-sessions';
import { platformApp } from '@/lib/platform-apps';
import { accountSecrets } from '@/lib/publisher';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, tokenKey } from '@/lib/token-box';

/**
 * The boards of each automatic Pinterest account, read live each time the composer opens: Pinterest's terms
 * forbid keeping its data, so only the board a post uses is saved, with that post. Null where they could not be read.
 */
async function pinterestBoards(accounts: ComposerAccount[]): Promise<PinBoards> {
  const pins = accounts.filter((a) => a.platform === 'pinterest' && a.auto);
  if (!pins.length || !hasTokenKey()) return {};
  const sessions = pinterestSessions(accountSecrets(adminClient()), tokenKey(), () => platformApp('pinterest'));
  return Object.fromEntries(await Promise.all(pins.map(async (a) => {
    try {
      return [a.id, await listPinterestBoards(fetch, (await sessions(a.id)).accessToken)];
    } catch {
      return [a.id, null];
    }
  })));
}

interface MediaRow { id: string; r2_key: string; alt_text: string | null; mime: string }

/** Photos as the composer shows them. Call only with rows read through the signed-in person's own client. */
export async function asLibraryPhotos(rows: MediaRow[]): Promise<LibraryPhoto[]> {
  const shown = rows.filter((m) => m.mime.startsWith('image/') || m.mime.startsWith('video/'));
  const urls = await signedMediaUrls(shown.map((m) => m.r2_key));
  return shown.flatMap((m) => (urls.get(m.r2_key) ? [{ id: m.id, url: urls.get(m.r2_key)!, alt: m.alt_text, video: m.mime.startsWith('video/'), name: fileName(m.r2_key) }] : []));
}

/** What the composer needs about a business: its accounts, its recent photos, its labels and its rules. */
export async function loadComposer(workspaceId: string): Promise<{
  accounts: ComposerAccount[]; library: LibraryPhoto[]; labels: string[]; childConsent: boolean; ownerApproves: boolean; boards: PinBoards;
}> {
  const supabase = await userClient();
  const [{ data: rows }, { data: holds }, { data: media }, { data: labelRows }] = await Promise.all([
    supabase.from('social_accounts').select(COMPOSER_ACCOUNT_COLUMNS).eq('workspace_id', workspaceId).is('removed_at', null).order('platform'),
    supabase.from('workspace_holds').select('require_child_consent, require_owner_approval_for_changes').eq('workspace_id', workspaceId).maybeSingle(),
    supabase.from('media_assets').select('id, r2_key, alt_text, mime').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(60),
    supabase.from('posts').select('campaign').eq('workspace_id', workspaceId).is('deleted_at', null).not('campaign', 'is', null).limit(500),
  ]);
  const accounts = (rows ?? []).map(composerAccount);
  return {
    accounts,
    boards: await pinterestBoards(accounts),
    library: await asLibraryPhotos((media ?? []) as MediaRow[]),
    labels: [...new Set((labelRows ?? []).map((r) => r.campaign as string))].sort(),
    childConsent: holds?.require_child_consent ?? false,
    ownerApproves: holds?.require_owner_approval_for_changes ?? false,
  };
}

interface SourcePost {
  base_caption: string; campaign: string | null;
  post_targets: { account_id: string; status: string; overrides: { caption?: string; boardId?: string; title?: string; link?: string; parts?: unknown; trialReel?: unknown } | null; last_error_message?: string | null; scheduled_in_app?: string | null }[];
  post_media: { position: number; media_assets: MediaRow | null }[];
}

/** A post as the composer's starting point: its words, accounts, each account's own wording, photos and label. */
export async function composerInitial(post: SourcePost, liveAccountIds: Set<string>) {
  const targets = post.post_targets.filter((t) => t.status !== 'cancelled' && liveAccountIds.has(t.account_id));
  const photos = [...post.post_media].sort((a, b) => a.position - b.position).flatMap((m) => (m.media_assets ? [m.media_assets] : []));
  return {
    caption: post.base_caption,
    picked: targets.map((t) => t.account_id),
    overrides: Object.fromEntries(targets.flatMap((t) => (t.overrides?.caption ? [[t.account_id, t.overrides.caption]] : []))),
    threads: Object.fromEntries(targets.flatMap((t) => { const p = threadParts(t.overrides); return p ? [[t.account_id, p]] : []; })),
    photos: await asLibraryPhotos(photos),
    label: post.campaign ?? '',
    pins: Object.fromEntries(targets.flatMap((t) => (t.overrides?.boardId
      ? [[t.account_id, { boardId: t.overrides.boardId, title: t.overrides.title ?? '', link: t.overrides.link ?? '' }]] : []))),
    trialReel: trialReelOf(targets.map((t) => t.overrides?.trialReel)),
  };
}

/** An Instagram trial reel choice saved on a post's targets (migration 0070), or null for a normal reel. */
export type TrialReel = 'manual' | 'auto';
export const trialReelOf = (values: unknown[]): TrialReel | null =>
  (values.find((v) => v === 'manual' || v === 'auto') as TrialReel | undefined) ?? null;

export const SOURCE_SELECT = 'id, base_caption, campaign, scheduled_at, post_targets(account_id, status, overrides, last_error_message, scheduled_in_app), post_media(position, media_assets(id, r2_key, alt_text, mime))';

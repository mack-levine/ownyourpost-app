import 'server-only';
import { threadParts } from '@sentstamp/connectors';
import type { ComposerAccount, LibraryPhoto } from '@/app/w/[workspaceId]/posts/new/composer';
import { COMPOSER_ACCOUNT_COLUMNS, composerAccount } from '@/lib/composer-accounts';
import { signedMediaUrls } from '@/lib/media-server';
import { userClient } from '@/lib/supabase/server';

interface MediaRow { id: string; r2_key: string; alt_text: string | null; mime: string }

/** Photos as the composer shows them. Call only with rows read through the signed-in person's own client. */
export async function asLibraryPhotos(rows: MediaRow[]): Promise<LibraryPhoto[]> {
  const shown = rows.filter((m) => m.mime.startsWith('image/') || m.mime.startsWith('video/'));
  const urls = await signedMediaUrls(shown.map((m) => m.r2_key));
  return shown.flatMap((m) => (urls.get(m.r2_key) ? [{ id: m.id, url: urls.get(m.r2_key)!, alt: m.alt_text, video: m.mime.startsWith('video/') }] : []));
}

/** What the composer needs about a business: its accounts, its recent photos, its labels and its rules. */
export async function loadComposer(workspaceId: string): Promise<{
  accounts: ComposerAccount[]; library: LibraryPhoto[]; labels: string[]; childConsent: boolean; ownerApproves: boolean;
}> {
  const supabase = await userClient();
  const [{ data: rows }, { data: holds }, { data: media }, { data: labelRows }] = await Promise.all([
    supabase.from('social_accounts').select(COMPOSER_ACCOUNT_COLUMNS).eq('workspace_id', workspaceId).is('removed_at', null).order('platform'),
    supabase.from('workspace_holds').select('require_child_consent, require_owner_approval_for_changes').eq('workspace_id', workspaceId).maybeSingle(),
    supabase.from('media_assets').select('id, r2_key, alt_text, mime').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(60),
    supabase.from('posts').select('campaign').eq('workspace_id', workspaceId).is('deleted_at', null).not('campaign', 'is', null).limit(500),
  ]);
  return {
    accounts: (rows ?? []).map(composerAccount),
    library: await asLibraryPhotos((media ?? []) as MediaRow[]),
    labels: [...new Set((labelRows ?? []).map((r) => r.campaign as string))].sort(),
    childConsent: holds?.require_child_consent ?? false,
    ownerApproves: holds?.require_owner_approval_for_changes ?? false,
  };
}

interface SourcePost {
  base_caption: string; campaign: string | null;
  post_targets: { account_id: string; status: string; overrides: { caption?: string; parts?: unknown } | null; last_error_message?: string | null; scheduled_in_app?: string | null }[];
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
  };
}

export const SOURCE_SELECT = 'id, base_caption, campaign, scheduled_at, post_targets(account_id, status, overrides, last_error_message, scheduled_in_app), post_media(position, media_assets(id, r2_key, alt_text, mime))';

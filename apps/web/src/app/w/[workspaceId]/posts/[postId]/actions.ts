'use server';

import { canDeleteOnPlatform, deleteOrder, handOffLink, handlesFor, resolveTags, threadParts, type Platform } from '@sentstamp/connectors';
import { localToUtc } from '@sentstamp/engine';
import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { inputsFor } from '@/lib/calendar';
import { signedMediaUrls } from '@/lib/media-server';
import { readRepeat, ruleJson } from '@/lib/repeat';
import { webEngine } from '@/lib/engine';
import { liveConnectors } from '@/lib/publisher';
import { adminClient } from '@/lib/supabase/admin';
import { loadPeople } from '@/lib/people';
import { planMatch, type MatchPost } from '@/lib/match-post';
import { readReworded } from '@/lib/reword-lines';
import { EDITABLE, isInApp } from '@/lib/status';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Where an action returns to. A form may carry `back` (the home page's to-do list, the calendar); only a
// path on this site is honored. Otherwise it returns to the post.
function done(workspaceId: string, postId: string | null, notice: string, form?: FormData | null): never {
  const raw = form ? String(form.get('back') ?? '') : '';
  const ok = raw.length < 300 && (raw === '/' || /^\/w\/[0-9a-f-]{36}\/[a-z0-9/?=&_.%-]*$/i.test(raw));
  const url = new URL(ok ? raw : postId ? `/w/${workspaceId}/posts/${postId}` : `/w/${workspaceId}/posts`, 'http://local');
  url.searchParams.set('notice', notice);
  redirect(url.pathname + url.search);
}

// Target actions check the caller's role, then that the target belongs to a post in this business.
async function ownTarget(workspaceId: string, postId: string, targetId: string, form?: FormData | null) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { data } = await adminClient().from('post_targets').select('id, posts!inner(workspace_id)')
    .eq('id', targetId).eq('post_id', postId).eq('posts.workspace_id', workspaceId).maybeSingle();
  if (!data) done(workspaceId, postId, 'failed', form);
  return { userId };
}

export async function markPosted(workspaceId: string, postId: string, targetId: string, form: FormData) {
  const { userId } = await ownTarget(workspaceId, postId, targetId, form);
  const link = String(form.get('link') ?? '').trim();
  if (link && !/^https:\/\/\S+$/.test(link)) done(workspaceId, postId, 'bad_link', form);
  const ok = await webEngine().markPosted(targetId, link || null, { kind: 'user', id: userId });
  done(workspaceId, postId, ok ? 'marked' : 'not_marked', form);
}

export interface HandOffResult {
  ok: boolean;
  message?: string;
  url?: string;
  /** True when the link fills the words in. */
  filled?: boolean;
  /** The words as the hand-off accepted them, to copy. */
  text?: string;
  files?: { url: string; name: string }[];
  /** Photos or videos that couldn't be fetched for saving just now. */
  missing?: number;
}

const HAND_OFF_ERRORS: [RegExp, string][] = [
  [/needs_approval/, 'This post needs approval first. Once it is approved you can post it yourself.'],
  [/post_in_flight|post_changed/, 'Own Your Post is sending this one right now, so nothing was opened. Refresh in a minute to see the result.'],
  [/already_posted/, 'This one has already gone out.'],
  [/post_cancelled/, 'This one was cancelled for this account.'],
  [/has_blanks/, 'The words still have a “[Fill in: …]” blank. Write it first (Edit), then post it.'],
  [/scheduled_in_app/, 'This one is scheduled inside another app. Post or change it there.'],
  [/thread_started/, 'Part of this thread is already out, so Own Your Post finishes it. Nothing was opened. If it is stuck, press Retry.'],
];

/**
 * "Post it yourself": makes this account's post the owner's turn (which stops any automatic send, see
 * migration 0053), then returns where to open the platform, with fresh links to save the photos.
 */
export async function postItYourself(workspaceId: string, postId: string, targetId: string): Promise<HandOffResult> {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const gone: HandOffResult = { ok: false, message: 'That post is no longer here. Refresh the page.' };
  if (!UUID.test(postId) || !UUID.test(targetId)) return gone;
  const db = adminClient();
  const { data: own } = await db.from('post_targets').select('id, posts!inner(workspace_id)')
    .eq('id', targetId).eq('post_id', postId).eq('posts.workspace_id', workspaceId).maybeSingle();
  if (!own) return gone;
  const { error } = await db.rpc('hand_off_target', { p_actor: userId, p_workspace_id: workspaceId, p_target: targetId });
  if (error) return { ok: false, message: HAND_OFF_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'That did not work. Nothing was opened. Refresh and try again.' };

  // Read after the hand-off, so the words and photos are the ones it accepted, even if the post was edited
  // after the page loaded.
  const { data } = await db.from('post_targets')
    .select('overrides, social_accounts(platform, handle), posts!inner(base_caption, post_media(position, media_assets(r2_key, mime)))')
    .eq('id', targetId).maybeSingle();
  const t = data as unknown as {
    overrides: { caption?: string; parts?: unknown } | null; social_accounts: { platform: Platform; handle: string | null } | null;
    posts: { base_caption: string; post_media: { position: number; media_assets: { r2_key: string; mime: string } | null }[] };
  } | null;
  if (!t?.social_accounts) return gone;
  // A thread opens with its first part; the page copies the rest one by one.
  // Tagged people (@[Name]) become their handles on this platform.
  const handles = handlesFor(await loadPeople(workspaceId), t.social_accounts.platform);
  const text = resolveTags(threadParts(t.overrides)?.[0] ?? t.overrides?.caption ?? t.posts.base_caption, t.social_accounts.platform, handles);
  const media = [...(t.posts.post_media ?? [])].sort((a, b) => a.position - b.position).flatMap((m) => (m.media_assets ? [m.media_assets] : []));
  const keys = media.map((m) => m.r2_key);
  const name = (k: string) => `${isVideoMime(media.find((m) => m.r2_key === k)!.mime) ? 'video' : 'photo'}-${keys.indexOf(k) + 1}.${k.split('.').pop()}`;
  const firstPhoto = media.find((m) => !isVideoMime(m.mime))?.r2_key;
  const [saves, views] = await Promise.all([signedMediaUrls(keys, name), signedMediaUrls(firstPhoto ? [firstPhoto] : [])]);
  const link = handOffLink(t.social_accounts.platform, {
    text, handle: t.social_accounts.handle, photoUrl: firstPhoto ? views.get(firstPhoto) : null,
  });
  const files = keys.flatMap((k) => (saves.get(k) ? [{ url: saves.get(k)!, name: name(k) }] : []));
  return { ok: true, url: link.url, filled: link.filled, text, files, missing: keys.length - files.length };
}

const isVideoMime = (mime: string) => mime.startsWith('video/');

const RESUME_ERRORS: [RegExp, string][] = [
  [/not_allowed/, 'owner_only_resume'], [/post_changed/, 'changed'], [/time_in_past/, 'resume_time_passed'],
  [/already_posted/, 'resume_posted'],
];

// "Post automatically again": undoes "Post it yourself" for one account (migration 0053). Same right as
// scheduling without approval; `generation` is the attempt number the page showed.
export async function postAutomaticallyAgain(workspaceId: string, postId: string, targetId: string, generation: number, form?: FormData) {
  const { userId } = await ownTarget(workspaceId, postId, targetId, form);
  const { error } = await adminClient().rpc('resume_auto_target', { p_actor: userId, p_workspace_id: workspaceId, p_target: targetId, p_generation: generation });
  done(workspaceId, postId, error ? RESUME_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'failed' : 'resumed', form);
}

// Takes the "scheduled in <app>" label off an account, for a post that was cancelled or changed in that app.
// The account stays cancelled here and the post drops off the calendars and the feed.
export async function clearScheduledInApp(workspaceId: string, postId: string, targetId: string, form?: FormData) {
  const { userId } = await ownTarget(workspaceId, postId, targetId, form);
  const { error } = await adminClient().rpc('clear_scheduled_in_app', { p_actor: userId, p_workspace_id: workspaceId, p_target: targetId });
  done(workspaceId, postId, error ? 'failed' : 'in_app_cleared', form);
}

// Changes the words Own Your Post shows for one account scheduled inside another app (migration 0030), after
// the person changed them in that app. Nothing is sent anywhere.
export async function setInAppWords(workspaceId: string, postId: string, targetId: string, form: FormData) {
  const { userId } = await ownTarget(workspaceId, postId, targetId, form);
  const caption = String(form.get('caption') ?? '');
  const { error } = await adminClient().rpc('set_in_app_words', { p_actor: userId, p_workspace_id: workspaceId, p_target_id: targetId, p_caption: caption });
  done(workspaceId, postId, !error ? 'in_app_words' : /empty_caption/.test(error.message) ? 'words_empty' : /caption_too_long/.test(error.message) ? 'words_long' : 'failed', form);
}

// Records a new time for a post scheduled inside another app, after it was moved there (migration 0031).
export async function setInAppTime(workspaceId: string, postId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(form.get('date') ?? ''));
  const t = /^(\d{2}):(\d{2})$/.exec(String(form.get('time') ?? ''));
  if (!d || !t) done(workspaceId, postId, 'pick_time', form);
  const at = new Date(localToUtc({ year: +d![1]!, month: +d![2]!, day: +d![3]!, hour: +t![1]!, minute: +t![2]! }, workspace.timezone).utcMs).toISOString();
  const { error } = await adminClient().rpc('set_in_app_time', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_scheduled_at: at });
  done(workspaceId, postId, !error ? 'in_app_time' : /time_in_past/.test(error.message) ? 'time_passed_here' : /has_live_accounts/.test(error.message) ? 'has_live' : /repeat_slot_taken/.test(error.message) ? 'slot_taken' : 'failed', form);
}

export async function cancelTarget(workspaceId: string, postId: string, targetId: string, form?: FormData) {
  const { userId } = await ownTarget(workspaceId, postId, targetId, form);
  const ok = await webEngine().cancel(targetId, { kind: 'user', id: userId });
  done(workspaceId, postId, ok ? 'cancelled' : 'failed', form);
}

const MATCH_ERRORS: [RegExp, string][] = [
  [/time_in_past/, 'time_passed'], [/child_consent_needed/, 'match_child'], [/has_blanks/, 'match_blank'],
  [/post_changed/, 'changed'], [/post_in_flight/, 'in_flight'],
];
const MATCH_REFUSALS = { nothing: 'match_already', no_fit: 'match_no_fit', blank: 'match_blank', broken: 'match_broken' } as const;

/**
 * "Match the others": the listed accounts drop their own wording and say the post's main words (X without the
 * link; a sentence the link was part of comes reworded, as the person just read it). Saved like any edit, so approvals work as they do there. `version` is the post the page showed; an edit
 * made since is never overwritten.
 */
export async function matchOthers(workspaceId: string, postId: string, version: number, targetIds: string[], form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(postId)) done(workspaceId, null, 'failed', form);
  const db = adminClient();
  const [{ data }, people] = await Promise.all([
    db.from('posts')
      .select('base_caption, scheduled_at, content_version, post_targets(id, account_id, status, scheduled_in_app, post_type, overrides, social_accounts(id, platform, handle, publish_mode, caption_max, caption_max_detected)), post_media(position, media_assets(id, mime, width, height, bytes, duration_ms))')
      .eq('id', postId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle(),
    loadPeople(workspaceId),
  ]);
  if (!data) done(workspaceId, postId, 'failed', form);
  const post = data as unknown as MatchPost & {
    content_version: number;
    post_media: { position: number; media_assets: { id: string; mime: string; width: number | null; height: number | null; bytes: number | null; duration_ms: number | null } | null }[];
  };
  if (post.content_version !== version) done(workspaceId, postId, 'changed', form);
  if (post.post_targets.some((t) => (t.status !== 'cancelled' && !EDITABLE.has(t.status)) || isInApp({ status: t.status, scheduled_in_app: t.scheduled_in_app ?? null }))) done(workspaceId, postId, 'failed', form);
  const media = [...post.post_media].sort((a, b) => a.position - b.position).flatMap((m) => (m.media_assets ? [m.media_assets] : []));
  const plan = planMatch(post, new Set(targetIds), media.map((m) => ({
    assetId: m.id, specKey: 'original', url: '', mime: m.mime, width: m.width ?? 0, height: m.height ?? 0, bytes: m.bytes ?? 0,
    ...(m.duration_ms != null ? { durationMs: m.duration_ms } : {}),
  })), people, readReworded(post.base_caption, form?.get('reworded')));
  if (!plan.ok) return done(workspaceId, postId, MATCH_REFUSALS[plan.why], form);
  const { error } = await db.rpc('revise_post_at_version', {
    p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_version: version, p_caption: post.base_caption, p_scheduled_at: post.scheduled_at,
    p_targets: plan.targets, p_media: media.map((m) => m.id), p_child_ok: false, p_parts: plan.parts,
  });
  done(workspaceId, postId, error ? MATCH_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'failed' : 'matched', form);
}

/** Cancels the post for every account still waiting. What already went out keeps its record. */
export async function cancelPost(workspaceId: string, postId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { data: targets } = await adminClient().from('post_targets').select('id, status, posts!inner(workspace_id)')
    .eq('post_id', postId).eq('posts.workspace_id', workspaceId);
  const waiting = (targets ?? []).filter((t) => ['draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk', 'failed'].includes(t.status));
  if (!waiting.length) done(workspaceId, postId, 'failed', form);
  let ok = 0;
  for (const t of waiting) if (await webEngine().cancel(t.id, { kind: 'user', id: userId })) ok++;
  done(workspaceId, postId, ok === waiting.length ? 'cancelled_all' : 'failed', form);
}

// A published post this business can take down: owners and admins only (post.delete_published).
async function publishedTarget(workspaceId: string, postId: string, targetId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.delete_published');
  if (!UUID.test(postId) || !UUID.test(targetId)) done(workspaceId, postId, 'failed', form);
  const { data } = await adminClient().from('post_targets')
    .select('id, account_id, status, removed_at, by_hand_at, platform_post_id, overrides, social_accounts(platform, publish_mode), posts!inner(workspace_id, post_media(position))')
    .eq('id', targetId).eq('post_id', postId).eq('posts.workspace_id', workspaceId).maybeSingle();
  const t = data as unknown as {
    account_id: string; status: string; removed_at: string | null; by_hand_at: string | null; platform_post_id: string | null;
    overrides: { threadPosted?: unknown } | null; social_accounts: { platform: Platform; publish_mode: string } | null;
    posts: { post_media: unknown[] | null };
  } | null;
  if (!t?.social_accounts || t.status !== 'published') done(workspaceId, postId, 'failed', form);
  return { userId, t: t! };
}

const REMOVE_ERRORS: [RegExp, string][] = [[/not_allowed/, 'owner_only_remove'], [/not_published|unknown_target/, 'failed']];

/**
 * "Delete from <platform>": one post, on one confirmed click by an owner or admin, through the platform's own
 * delete call. A thread goes last part first. Then it is recorded as removed; the published record stays.
 */
export async function removeFromPlatform(workspaceId: string, postId: string, targetId: string, form?: FormData) {
  const { userId, t } = await publishedTarget(workspaceId, postId, targetId, form);
  if (t.removed_at) done(workspaceId, postId, 'removed', form);
  const platform = t.social_accounts!.platform;
  const conn = liveConnectors(adminClient())(platform);
  if (!conn || t.social_accounts!.publish_mode === 'assisted' || t.by_hand_at || !t.platform_post_id
    || !canDeleteOnPlatform(platform, t.platform_post_id, t.posts.post_media?.length ?? 0)) done(workspaceId, postId, 'remove_not_here', form);
  const creds = { accountId: t.account_id, accessToken: async (): Promise<string> => { throw new Error('not used'); } };
  let deleted = true;
  try {
    for (const id of deleteOrder(t.platform_post_id!, t.overrides?.threadPosted)) await conn!.deletePost(creds, id);
  } catch (e) {
    // Only the kind of error: a platform's message can echo request details.
    console.error('remove from platform:', platform, e instanceof Error ? e.name : 'error');
    deleted = false;
  }
  if (!deleted) done(workspaceId, postId, 'remove_failed', form);
  const { error } = await adminClient().rpc('mark_target_removed', { p_actor: userId, p_workspace_id: workspaceId, p_target: targetId });
  done(workspaceId, postId, error ? 'remove_not_recorded' : 'removed', form);
}

/** "Mark as removed": the owner deleted it on the platform; only records that. Nothing is sent anywhere. */
export async function markRemoved(workspaceId: string, postId: string, targetId: string, form?: FormData) {
  const { userId } = await publishedTarget(workspaceId, postId, targetId, form);
  const { error } = await adminClient().rpc('mark_target_removed', { p_actor: userId, p_workspace_id: workspaceId, p_target: targetId });
  done(workspaceId, postId, error ? REMOVE_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'failed' : 'marked_removed', form);
}

const DELETE_ERRORS: [RegExp, string][] = [[/post_has_proof/, 'has_proof'], [/post_in_flight/, 'in_flight']];

/** Takes a post off the calendar. A post that went out is the record and stays. */
export async function deletePost(workspaceId: string, postId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { error } = await adminClient().rpc('delete_post', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId });
  if (error) done(workspaceId, postId, DELETE_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'failed', form);
  done(workspaceId, null, 'deleted', form);
}

export async function restorePost(workspaceId: string, postId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { error } = await adminClient().rpc('restore_post', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId });
  done(workspaceId, postId, error
    ? (/replaced_by_repeat/.test(error.message) ? 'restore_replaced' : /repeat_slot_taken/.test(error.message) ? 'restore_slot_taken' : 'failed')
    : 'restored');
}

// A post that didn't go out on an account Own Your Post publishes to itself: try once more, now. The engine starts
// a fresh attempt only from "failed", where it has already checked that nothing was posted.
// Retrying sends the post out now, so it takes the same right as scheduling without approval: the owner,
// or an admin unless the business makes every change wait for the owner.
export async function retryTarget(workspaceId: string, postId: string, targetId: string, form?: FormData) {
  const { userId, role } = await requireWorkspaceAction(workspaceId, 'post.schedule_without_approval');
  const db = adminClient();
  const [{ data: target }, { data: holds }] = await Promise.all([
    db.from('post_targets').select('id, posts!inner(workspace_id)').eq('id', targetId).eq('post_id', postId).eq('posts.workspace_id', workspaceId).maybeSingle(),
    db.from('workspace_holds').select('require_owner_approval_for_changes').eq('workspace_id', workspaceId).maybeSingle(),
  ]);
  if (!target) done(workspaceId, postId, 'failed', form);
  if (role !== 'owner' && holds?.require_owner_approval_for_changes) done(workspaceId, postId, 'owner_only_retry', form);
  const ok = await webEngine().retry(targetId, { kind: 'user', id: userId });
  done(workspaceId, postId, ok ? 'retrying' : 'failed', form);
}

// Approve a post that is waiting, or send it back to its author with a note. decide_post re-checks the
// role, and where the business makes every change wait for the owner, that it is the owner deciding.
// `version` is the version of the post the page showed; decide_post refuses if it has been edited since.
async function decide(workspaceId: string, postId: string, version: number, approve: boolean, comment: string | null, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.approve');
  // A YouTube upload is approved with its choices (approve_youtube_post, migration 0050): that approval is the
  // person's consent YouTube asks for. Without them decide_post refuses, and the post page asks.
  const youtube = approve && form?.get('yt') === '1';
  const kids = String(form?.get('yt_kids') ?? '');
  const synthetic = form?.get('yt_synthetic_shown') === '1' ? form.get('yt_synthetic') === 'on' : null;
  const { error } = youtube
    ? await adminClient().rpc('approve_youtube_post', {
      p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_version: version,
      p_privacy: String(form?.get('yt_privacy') ?? '') || null, p_made_for_kids: kids === 'yes' ? true : kids === 'no' ? false : null, p_synthetic: synthetic,
    })
    : await adminClient().rpc('decide_post', {
      p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_version: version, p_approve: approve, p_comment: comment,
    });
  // Approved from elsewhere (the to-do list): the post page asks the YouTube choices.
  if (error && /youtube_choices_needed/.test(error.message)) done(workspaceId, postId, 'youtube_choices');
  const notice = !error ? (approve ? 'approved' : 'sent_back')
    : /youtube_privacy|youtube_kids/.test(error.message) ? 'youtube_choices'
    : /synthetic_owner_only/.test(error.message) ? 'owner_only'
    : /time_in_past/.test(error.message) ? 'time_passed'
    : /owner_only/.test(error.message) ? 'owner_only'
    : /post_changed/.test(error.message) ? 'changed'
    : /scheduled_in_app/.test(error.message) ? 'in_app_no_send_back'
    : /nothing_waiting/.test(error.message) ? 'nothing_waiting' : 'failed';
  done(workspaceId, postId, notice, form);
}

export async function approvePost(workspaceId: string, postId: string, version: number, form?: FormData) {
  await decide(workspaceId, postId, version, true, null, form);
}

export async function sendBackPost(workspaceId: string, postId: string, version: number, form: FormData) {
  await decide(workspaceId, postId, version, false, String(form.get('comment') ?? '').trim().slice(0, 500) || null);
}

const METRICS = ['likes', 'comments', 'shares', 'views', 'clicks', 'saves', 'reach'] as const;

/** Saves the numbers a person read off the platform for a post that went out. Blank boxes are left out. */
export async function saveResults(workspaceId: string, postId: string, targetId: string, form: FormData) {
  const { userId } = await ownTarget(workspaceId, postId, targetId, form);
  const numbers: Record<string, number> = {};
  for (const m of METRICS) {
    const raw = String(form.get(m) ?? '').replace(/[,\s]/g, '');
    if (raw === '') continue;
    if (!/^\d{1,10}$/.test(raw)) done(workspaceId, postId, 'bad_numbers', form);
    numbers[m] = Number(raw);
  }
  if (!Object.keys(numbers).length) done(workspaceId, postId, 'no_numbers', form);
  const { error } = await adminClient().rpc('record_results', {
    p_actor: userId, p_workspace_id: workspaceId, p_target_id: targetId, p_metrics: numbers, p_source: 'entered by hand',
  });
  done(workspaceId, postId, error ? 'failed' : 'results_saved', form);
}

/** The new moment for a post moved to another day: same time of day, in the business's time zone. */
function sameTimeOn(date: string, scheduledAt: string, tz: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(inputsFor(scheduledAt, tz).time);
  if (!d || !t) return null;
  return new Date(localToUtc({ year: +d[1]!, month: +d[2]!, day: +d[3]!, hour: +t[1]!, minute: +t[2]! }, tz).utcMs).toISOString();
}

const MOVE_ERRORS: [RegExp, string][] = [
  [/time_in_past/, 'That day and time have already passed.'],
  [/post_in_flight/, 'This post is going out or has gone out, so it can’t be moved.'],
  [/post_cancelled/, 'This post was cancelled.'],
  [/scheduled_in_app/, 'Part of this post is scheduled inside another app, so move it there. Own Your Post keeps its copy as it is.'],
  [/repeat_slot_taken/, 'Another post of this repeat already goes out on that account at that time. Pick a different time.'],
];

/** Drag and drop on the calendar: move a post to another day, keeping its time of day. */
export async function movePostToDay(workspaceId: string, postId: string, date: string): Promise<{ ok: boolean; message?: string }> {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(postId)) return { ok: false, message: 'That post is no longer here.' };
  const db = adminClient();
  const { data: post } = await db.from('posts').select('id, scheduled_at').eq('id', postId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (!post?.scheduled_at) return { ok: false, message: 'That post is no longer here.' };
  const at = sameTimeOn(date, post.scheduled_at, workspace.timezone);
  if (!at) return { ok: false, message: 'Pick a day on the calendar.' };
  // reschedule_post reads the words itself, under a lock, so a move never undoes someone's edit.
  const { error } = await db.rpc('reschedule_post', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_scheduled_at: at });
  if (error) return { ok: false, message: MOVE_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'That did not save. Nothing changed.' };
  return { ok: true };
}

/** One action for many posts ticked on the calendar's list: delete them, or move them all to one day. */
export async function bulkPosts(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const ids = [...new Set(form.getAll('post').map(String).filter((id) => UUID.test(id)))].slice(0, 100);
  const intent = String(form.get('intent') ?? '');
  if (!ids.length) done(workspaceId, null, 'none_picked', form);
  const db = adminClient();
  let ok = 0;
  if (intent === 'delete') {
    for (const id of ids) {
      const { error } = await db.rpc('delete_post', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: id });
      if (!error) ok++;
    }
  } else if (intent === 'move') {
    const date = String(form.get('date') ?? '');
    const { data: posts } = await db.from('posts').select('id, scheduled_at').eq('workspace_id', workspaceId).is('deleted_at', null).in('id', ids);
    for (const p of posts ?? []) {
      const at = p.scheduled_at ? sameTimeOn(date, p.scheduled_at, workspace.timezone) : null;
      if (!at) continue;
      const { error } = await db.rpc('reschedule_post', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: p.id, p_scheduled_at: at });
      if (!error) ok++;
    }
  } else {
    done(workspaceId, null, 'failed', form);
  }
  const url = new URL(`/w/${workspaceId}/posts`, 'http://local');
  const back = String(form.get('back') ?? '');
  if (/^\/w\/[0-9a-f-]{36}\/posts[a-z0-9?=&_.%-]*$/i.test(back)) { const b = new URL(back, 'http://local'); url.search = b.search; }
  url.searchParams.set('notice', ok === ids.length ? (intent === 'delete' ? 'bulk_deleted' : 'bulk_moved') : 'bulk_partial');
  url.searchParams.set('n', String(ok));
  url.searchParams.set('of', String(ids.length));
  redirect(url.pathname + url.search);
}

const REPEAT_ERRORS: [RegExp, string][] = [
  [/repeat_needs_time/, 'repeat_needs_time'], [/repeat_slideshow/, 'repeat_slideshow'], [/repeat_trial_reel/, 'repeat_trial_reel'], [/post_cancelled/, 'repeat_cancelled'],
  [/bad_repeat|repeat_needs_end/, 'repeat_bad'], [/has_blanks/, 'repeat_blanks'], [/repeat_later_kept/, 'repeat_later_kept'],
  [/repeat_stopped/, 'repeat_was_stopped'], [/repeat_restarted/, 'repeat_was_restarted'], [/unknown_post/, 'failed'],
  // A repeat met the publishing engine on the same post; Postgres cancelled this side. Nothing changed.
  [/deadlock detected|could not serialize|post_in_flight/, 'repeat_busy'],
];

/** Starts a repeat from this post, or changes the series from this post on (migration 0040). */
export async function setRepeat(workspaceId: string, postId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { data: post } = await adminClient().from('posts').select('id, scheduled_at').eq('id', postId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (!post) done(workspaceId, postId, 'failed', form);
  if (!post.scheduled_at) done(workspaceId, postId, 'repeat_needs_time', form);
  const errors: string[] = [];
  const rule = readRepeat(form, inputsFor(post.scheduled_at, workspace.timezone).date, errors);
  if (!rule) done(workspaceId, postId, 'repeat_bad', form);
  const { error } = await adminClient().rpc('set_post_repeat', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_rule: ruleJson(rule),
    // Only the "Start it again" form sends this: the time of the stop it was shown for. A page left open from
    // before a stop, or from before a newer one, can't restart it.
    p_restart_stop: String(form.get('restart_stop') ?? '') || null });
  done(workspaceId, postId, error ? REPEAT_ERRORS.find(([re]) => re.test(error.message))?.[1] ?? 'failed' : 'repeat_saved', form);
}

/** Stops the series after this post. Later repeats that have not gone out are deleted (restorable). */
export async function stopRepeat(workspaceId: string, postId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { error } = await adminClient().rpc('stop_post_repeat', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId });
  done(workspaceId, postId, error ? (/deadlock detected|could not serialize|post_in_flight/.test(error.message) ? 'repeat_busy' : 'failed') : 'repeat_stopped', form);
}

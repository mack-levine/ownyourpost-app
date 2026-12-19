'use server';

import { accountMax, getCapabilities, MAX_PARTS, THREAD_PLATFORMS, validateTarget, type Platform, type PlatformCapabilities, type PostType, type Rendition } from '@sentstamp/connectors';
import { handlesFor, resolveParts, resolveTags } from '@sentstamp/connectors/tags';
import { videoPostType } from '@/lib/video-post-type';
import { loadPeople } from '@/lib/people';
import { localToUtc } from '@sentstamp/engine';
import { redirect } from 'next/navigation';
import { hasBlank } from '@sentstamp/slideshow';
import { requireWorkspaceAction } from '@/lib/auth';
import { readRepeat, ruleJson } from '@/lib/repeat';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { adminClient } from '@/lib/supabase/admin';
import { AUTO_THREADS, COMPOSER_ACCOUNT_COLUMNS } from '@/lib/composer-accounts';
import { offerFromForm, wantsOffer } from '@/lib/replies/offer-form';
import { explain, repliesOn, saveLinkOffer } from '@/lib/replies/service';
import { instagramDestinations } from '@/lib/replies/store';
import { readFollowUp } from '@/lib/follow-up-shared';
import { saveFollowUp } from '@/lib/follow-up';

export interface ComposeState { errors: string[] }

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Account { id: string; platform: string; handle: string; publish_mode?: string; caption_max?: number | null; caption_max_detected?: number | null }
interface Asset { id: string; mime: string; width: number | null; height: number | null; bytes: number | null; duration_ms: number | null }

// The platform's photo post type that fits this many photos: one photo, or several (carousel).
function photoPostType(caps: PlatformCapabilities, count: number): PostType | null {
  if (!count) return 'text';
  const fits = caps.postTypes.find((p) => (p.type === 'feed_image' || p.type === 'carousel' || p.type === 'pin')
    && p.media.min <= count && count <= p.media.max && p.media.specs.some((s) => s.kind === 'image'));
  return fits?.type ?? null;
}

// Photos go as uploaded (no platform-sized versions yet), so each check runs on the uploaded file.
const asRenditions = (ids: string[], byId: Map<string, Asset>): Rendition[] => ids.flatMap((id) => {
  const m = byId.get(id);
  return m ? [{ assetId: id, specKey: 'original', url: '', mime: m.mime, width: m.width ?? 0, height: m.height ?? 0, bytes: m.bytes ?? 0, ...(m.duration_ms != null ? { durationMs: m.duration_ms } : {}) }] : [];
});

/** The time the form asks for, as UTC, or null for a draft. `keep` is a time already on the post, which may be in the past. */
function readWhen(form: FormData, tz: string, errors: string[], keep: string | null = null): string | null {
  if (form.get('intent') === 'draft') return null;
  const d = DATE.exec(String(form.get('date') ?? ''));
  const t = TIME.exec(String(form.get('time') ?? ''));
  if (!d || !t) {
    errors.push('Pick a date and time, or save it as a draft.');
    return null;
  }
  const at = localToUtc({ year: +d[1]!, month: +d[2]!, day: +d[3]!, hour: +t[1]!, minute: +t[2]! }, tz);
  const unchanged = keep !== null && new Date(keep).getTime() === at.utcMs;
  if (!unchanged && at.utcMs < Date.now() - 60_000) errors.push(`That time has passed in ${tz.replace(/_/g, ' ')}. Pick a later one.`);
  return new Date(at.utcMs).toISOString();
}

/** Where Own Your Post publishes a video by itself: as a Reel on Instagram and Facebook, as a plain video elsewhere. */
const AUTO_VIDEO = new Set(['instagram', 'facebook_page', 'mastodon', 'bluesky', 'threads', 'telegram', 'discord', 'slack', 'youtube', 'pinterest', 'x', 'linkedin']);
// Asked when a person approves the upload (YouTube, migration 0050), so not of the composer.
const ASKED_AT_APPROVAL = new Set(['consent.missing', 'choice.missing']);
const AUTO_REEL = new Set(['instagram', 'facebook_page']);

/** What the person chose for one Pin: its board, title and link. Empty for other platforms. */
export interface PinChoice { boardId: string; title: string; link: string }
const BOARD_ID = /^\d{1,30}$/;

function readPin(form: FormData, accountId: string): PinChoice {
  const field = (name: string) => String(form.get(`${name}_${accountId}`) ?? '').trim();
  return { boardId: field('pin_board'), title: field('pin_title').slice(0, 100), link: field('pin_link') };
}

// The person in the composer is choosing this Pin, which is the per-Pin choice Pinterest asks for; the database
// records it only together with a board.
const pinOverrides = (pin: PinChoice | undefined) => ({ consentGiven: true, ...(pin?.title ? { title: pin.title } : {}), ...(pin?.link ? { link: pin.link } : {}) });

// The same platform limits pre-flight checks later, so problems show up now rather than at post time.
// `captionFor` gives the wording for one account: its own, or the main caption.
function checkAccounts(accounts: Account[], captionFor: (accountId: string) => string, media: Rendition[], scheduledAt: string | null, errors: string[], pins: Map<string, PinChoice>, parts: Map<string, string[]> = new Map()) {
  // Each account's own limit (X Premium, a Mastodon server's setting), its thread if it has one, and a Pin's choices.
  const overridesFor = (a: Account) => {
    const max = accountMax({ captionMax: a.caption_max, captionMaxDetected: a.caption_max_detected });
    return {
      ...(max ? { captionMax: max } : {}), ...(parts.has(a.id) ? { parts: parts.get(a.id) } : {}),
      ...(a.platform === 'pinterest' ? pinOverrides(pins.get(a.id)) : {}),
    };
  };
  const postTypes = new Map<string, PostType>();
  for (const a of accounts) {
    const pin = pins.get(a.id);
    if (a.platform !== 'pinterest' || !pin) continue;
    const name = `${PLATFORM_LABELS.pinterest} @${a.handle}`;
    if (scheduledAt && a.publish_mode && a.publish_mode !== 'assisted' && !BOARD_ID.test(pin.boardId)) errors.push(`${name}: Pick the board this Pin goes on.`);
    if (pin.link && !/^https:\/\/\S+$/.test(pin.link)) errors.push(`${name}: The Pin’s link must be a full web address starting with https://.`);
  }
  // A video on a hand-posted account: the person saves it from Own Your Post and adds it in the app. Own Your Post
  // records the platform's video post type and checks the words; the video's own rules (shape, length,
  // a YouTube title) are the app's to enforce, so they are not checked here or at pre-flight. Where Own Your Post
  // posts by itself, Instagram and Facebook take one video as a Reel, and all of its rules are checked.
  if (media.some((m) => m.mime.startsWith('video/'))) {
    if (media.length > 1) errors.push('Add one video on its own, without photos. Make another post for the photos.');
    const tall = (media[0]?.height ?? 0) > (media[0]?.width ?? 0);
    for (const a of accounts) {
      const name = `${PLATFORM_LABELS[a.platform as Platform]} @${a.handle}`;
      const auto = !!a.publish_mode && a.publish_mode !== 'assisted';
      if (auto && !AUTO_VIDEO.has(a.platform)) {
        errors.push(`${name}: Own Your Post doesn’t post videos there by itself yet. Remove the video or that account.`);
        continue;
      }
      const caps = getCapabilities(a.platform as Platform);
      // An automatic YouTube upload is a plain video (migration 0050); YouTube decides itself whether it is a Short.
      const postType = auto && AUTO_REEL.has(a.platform) ? 'reel_short' : auto && a.platform === 'youtube' ? 'video' : videoPostType(caps, tall);
      if (!postType) {
        errors.push(`${name}: Own Your Post can’t hold a video post for ${PLATFORM_LABELS[a.platform as Platform]}. Remove the video or that account.`);
        continue;
      }
      postTypes.set(a.id, postType);
      const problems = validateTarget(caps, {
        targetId: 'new', accountId: a.id, postType, caption: captionFor(a.id), overrides: overridesFor(a), media: media.slice(0, 1), disclosure: {},
        scheduledAt: scheduledAt ?? new Date().toISOString(),
      }).filter((r) => r.severity === 'error' && (auto || r.code.startsWith('caption.')) && !ASKED_AT_APPROVAL.has(r.code));
      for (const p of problems) errors.push(`${name}: ${p.message}`);
    }
    return postTypes;
  }
  for (const a of accounts) {
    const caps = getCapabilities(a.platform as Platform);
    const name = `${PLATFORM_LABELS[a.platform as Platform]} @${a.handle}`;
    const postType = photoPostType(caps, media.length);
    if (!postType) {
      errors.push(`${name}: can't post ${media.length} photos in one post.`);
      continue;
    }
    postTypes.set(a.id, postType);
    const problems = validateTarget(caps, {
      targetId: 'new', accountId: a.id, postType, caption: captionFor(a.id), overrides: overridesFor(a), media, disclosure: {},
      scheduledAt: scheduledAt ?? new Date().toISOString(),
    }).filter((r) => r.severity === 'error');
    for (const p of problems) errors.push(`${name}: ${p.message}`);
  }
  return postTypes;
}

const SAVE_ERRORS: [RegExp, string][] = [
  [/time_in_past/, 'That time has passed. Pick a later one. Adding an account to a post that is already due needs a new time.'],
  [/platform_blocked/, 'This business never posts to one of those platforms.'],
  [/child_consent_needed/, 'Tick the box about children in the photos or video first.'],
  [/photos_hand_posted_only/, 'Own Your Post publishes photos by itself only to Bluesky, Threads, Instagram, Facebook, Mastodon, Telegram, Discord, Slack and Pinterest so far. Remove the photos or that account.'],
  [/one_pin_item/, 'A Pin takes one photo or one video. Remove the others, or post them as separate Pins.'],
  [/video_length_pinterest/, 'Pinterest takes videos from 4 seconds to 15 minutes long.'],
  [/too_many_photos_bluesky/, 'Bluesky takes up to 4 photos in one post. Remove some, or post the rest separately.'],
  [/x_photos_auto/, 'X takes up to 4 photos in one post (JPEG, PNG or WebP, up to 5 MB each), or one GIF on its own.'],
  [/linkedin_one_item/, 'Own Your Post posts one photo or one video to LinkedIn. Keep one, or untick LinkedIn.'],
  [/linkedin_photo_auto/, 'LinkedIn takes a JPEG, PNG or GIF photo, up to 10 MB.'],
  [/linkedin_video_auto/, 'LinkedIn takes one MP4 video, 3 seconds to 30 minutes, up to 50 MB.'],
  [/x_video_auto/, 'X takes one MP4 video on its own, 0.5 seconds to 20 minutes, at most 1920 pixels on each side.'],
  [/too_many_photos_auto/, 'Too many photos for one of those accounts. Mastodon takes up to 4; Telegram, Discord and Slack up to 10.'],
  [/too_many_photos/, 'A post takes up to 10 photos. Remove some.'],
  [/too_big_discord/, 'Discord takes up to 25 MB of photos in one post. Remove some or make them smaller.'],
  [/video_too_big_auto/, 'The video is too big. Telegram takes up to 50 MB and Discord up to 20 MB.'],
  [/photo_jpeg_instagram/, 'Instagram takes JPEG photos only. Upload the photo again and it will be converted.'],
  [/photo_shape_instagram/, 'A photo is the wrong shape for Instagram. It must be no taller than 4:5 and no wider than 1.91:1. Crop it and add it again.'],
  [/one_video_alone/, 'Add one video on its own, without photos. Make another post for the photos.'],
  [/video_type_auto/, 'Own Your Post publishes MP4 videos by itself (MOV also on Instagram, Mastodon, Discord and Slack). Save the video as MP4 and add it again.'],
  [/video_length_auto/, 'The video is the wrong length. Instagram takes 3 seconds to 15 minutes, Facebook 3 to 90 seconds.'],
  [/video_shape_auto/, 'Facebook takes upright 9:16 videos only. Crop the video or remove the Facebook account.'],
  [/photo_type_auto/, 'For posts Own Your Post sends by itself, photos must be JPEG or PNG. Upload the photo again and it will be converted.'],
  [/photo_too_big_auto/, 'A photo is too big for a post Own Your Post sends by itself. Upload it again and it will be made smaller.'],
  [/photo_shape_auto/, 'A photo is too long and thin for an account Own Your Post publishes to by itself. Crop it closer to square.'],
  [/has_blanks/, 'The words still have a “[Fill in: …]” blank. Write that part, or save it as a draft.'],
  [/repeat_trial_reel/, 'A post that repeats can’t be a trial reel yet. Pick “Normal reel”.'],
  [/repeat_slot_taken/, 'Another post of this repeat already goes out on that account at that time. Pick a different time.'],
  [/post_in_flight/, 'This post is already going out or has gone out, so it can’t be changed.'],
  [/post_cancelled/, 'This post was cancelled. Use it as a new post instead.'],
  [/scheduled_in_app/, 'Part of this post is scheduled inside another app, so it can’t be changed here. Change it in that app, or use it as a new post.'],
  [/post_changed/, 'Someone else changed this post just now. Reload and try again.'],
  [/no_accounts/, 'Pick at least one account.'],
  [/unknown_account/, 'One of those accounts is no longer here. Refresh and pick again.'],
  [/unknown_photo/, 'One of those photos is missing. Remove it and add it again.'],
  [/unknown_post/, 'That post is no longer here.'],
  [/thread_unsupported|bad_parts/, 'One of those accounts can’t take that thread. Write a shorter version instead.'],
];
const saveError = (message: string | undefined): ComposeState =>
  ({ errors: [SAVE_ERRORS.find(([re]) => re.test(message ?? ''))?.[1] ?? 'That did not save. Nothing changed. Try again.'] });

interface Draft {
  caption: string; mediaIds: string[]; label: string; scheduledAt: string | null;
  accounts: Account[]; postTypes: Map<string, PostType>; ownWording: (accountId: string) => string | null;
  pins: Map<string, PinChoice>;
  /** Accounts whose post goes out as a thread, with its parts in order. */
  threads: Map<string, string[]>;
  /** An Instagram trial reel (migration 0070): shown to non-followers first. Null for a normal reel. */
  trialReel: 'manual' | 'auto' | null;
}

// Reads and checks everything the composer sends. Problems are added to `errors` in the order a person fixes them.
async function readDraft(workspaceId: string, tz: string, form: FormData, errors: string[], keepTime: string | null = null): Promise<Draft> {
  // A text box sends line breaks as \r\n; platforms count the \r as a character and the calendar draws it too wide.
  const text = (name: string) => String(form.get(name) ?? '').replace(/\r\n?/g, '\n').trim();
  const caption = text('caption');
  const accountIds = [...new Set(form.getAll('account').map(String).filter((id) => UUID.test(id)))];
  const mediaIds = [...new Set(form.getAll('media').map(String).filter((id) => UUID.test(id)))];
  const label = String(form.get('label') ?? '').trim().slice(0, 40);
  if (!caption) errors.push('Write the post first.');
  if (!accountIds.length) errors.push('Pick at least one account.');
  const scheduledAt = readWhen(form, tz, errors, keepTime);

  const ownWording = (accountId: string) => {
    const own = text(`caption_${accountId}`);
    return own && own !== caption ? own : null;
  };

  const db = adminClient();
  const { data: accounts } = accountIds.length
    ? await db.from('social_accounts').select(COMPOSER_ACCOUNT_COLUMNS).eq('workspace_id', workspaceId).is('removed_at', null).in('id', accountIds)
    : { data: [] as Account[] };
  if ((accounts ?? []).length !== accountIds.length) errors.push('One of those accounts is no longer here. Refresh and pick again.');
  const { data: assets } = mediaIds.length
    ? await db.from('media_assets').select('id, mime, width, height, bytes, duration_ms').eq('workspace_id', workspaceId).in('id', mediaIds)
    : { data: [] as Asset[] };
  const byId = new Map((assets ?? []).map((m) => [m.id, m]));
  if (byId.size !== mediaIds.length) errors.push('One of those photos is missing. Remove it and add it again.');
  // A "[Fill in: ...]" blank (an RSS draft leaves one) keeps a post off the calendar until a person writes it.
  if (scheduledAt && (hasBlank(caption) || accountIds.some((id) => hasBlank(ownWording(id))))) {
    errors.push('The words still have a “[Fill in: …]” blank. Write that part, or save it as a draft.');
  }
  const pins = new Map((accounts ?? []).filter((a) => a.platform === 'pinterest').map((a) => [a.id, readPin(form, a.id)]));
  const threads = readThreads(form, accounts ?? [], errors);
  // Checked as each platform gets it: tagged people (@[Name]) become their handles there, which can change the length.
  const people = await loadPeople(workspaceId);
  const platformOf = new Map((accounts ?? []).map((a) => [a.id, a.platform]));
  const tagged = (id: string, text: string) => resolveTags(text, platformOf.get(id) ?? '', handlesFor(people, platformOf.get(id) ?? ''));
  const taggedThreads = new Map([...threads].map(([id, parts]) => [id, resolveParts(parts, platformOf.get(id) ?? '', handlesFor(people, platformOf.get(id) ?? ''))]));
  const postTypes = checkAccounts(accounts ?? [], (id) => tagged(id, ownWording(id) ?? caption), asRenditions(mediaIds, byId), scheduledAt, errors, pins, taggedThreads);
  const trialReel = readTrialReel(form, accounts ?? [], postTypes, errors);
  return { caption, mediaIds, label, scheduledAt, accounts: accounts ?? [], postTypes, ownWording, pins, threads, trialReel };
}

// The composer's "Trial reel" choice. It is offered only for a video going to an Instagram account Own Your Post
// posts to by itself, where the video goes out as a Reel.
function readTrialReel(form: FormData, accounts: Account[], postTypes: Map<string, PostType>, errors: string[]): 'manual' | 'auto' | null {
  const raw = String(form.get('trial_reel') ?? '');
  if (raw !== 'manual' && raw !== 'auto') return null;
  const reel = accounts.some((a) => a.platform === 'instagram' && a.publish_mode && a.publish_mode !== 'assisted' && postTypes.get(a.id) === 'reel_short');
  if (!reel) errors.push('A trial reel needs a video and an Instagram account Own Your Post posts to by itself. Pick “Normal reel”, or add them.');
  return raw;
}

// A thread the composer split for an account: its parts, in order, as JSON in thread_<accountId>.
function readThreads(form: FormData, accounts: Account[], errors: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const a of accounts) {
    const raw = form.get(`thread_${a.id}`);
    if (typeof raw !== 'string' || !raw) continue;
    const name = `${PLATFORM_LABELS[a.platform as Platform]} @${a.handle}`;
    let parts: unknown = null;
    try { parts = JSON.parse(raw); } catch { /* reported below */ }
    if (!Array.isArray(parts) || !parts.every((p) => typeof p === 'string')) {
      errors.push(`${name}: the thread did not come through. Split it again.`);
      continue;
    }
    const clean = parts.map((p: string) => p.trim());
    if (clean.length < 2) continue;
    if (clean.length > MAX_PARTS) errors.push(`${name}: a thread takes up to ${MAX_PARTS} parts. Make it shorter.`);
    else if (clean.some((p) => !p)) errors.push(`${name}: one part of the thread is empty. Write it or undo the split.`);
    else if (!THREAD_PLATFORMS.has(a.platform)) errors.push(`${name} has no way to post a thread. Write a shorter version instead.`);
    else if (a.publish_mode && a.publish_mode !== 'assisted' && !AUTO_THREADS.has(a.platform)) {
      errors.push(`${name}: Own Your Post can’t post a thread there by itself yet. Write a shorter version.`);
    } else out.set(a.id, clean);
  }
  return out;
}

// Photo descriptions typed in the composer are saved to the photos first, because a post Own Your Post
// publishes itself takes each description from its photo at the moment the post is saved.
async function descriptionChanges(workspaceId: string, form: FormData, mediaIds: string[]): Promise<{ id: string; alt: string }[]> {
  if (!mediaIds.length) return [];
  const { data: current } = await adminClient().from('media_assets').select('id, alt_text').eq('workspace_id', workspaceId).in('id', mediaIds);
  return (current ?? []).flatMap((m) => {
    const typed = form.get(`alt_${m.id}`);
    if (typeof typed !== 'string') return [];
    const alt = typed.trim().slice(0, 1000);
    return alt === (m.alt_text ?? '') ? [] : [{ id: m.id, alt }];
  });
}

async function saveDescriptions(workspaceId: string, userId: string, form: FormData, mediaIds: string[]) {
  const db = adminClient();
  for (const { id, alt } of await descriptionChanges(workspaceId, form, mediaIds)) {
    await db.rpc('set_media_alt', { p_actor: userId, p_workspace_id: workspaceId, p_asset_id: id, p_alt: alt });
  }
}

const targetsOf = (d: Draft) => d.accounts.map((a) => {
  const own = d.ownWording(a.id);
  const pin = d.pins.get(a.id);
  // Every Instagram target says its trial choice (null for a normal reel), saved in the same call as the post
  // (migration 0070), so a post due at once never goes out without it.
  return {
    accountId: a.id, postType: d.postTypes.get(a.id), ...(own ? { caption: own } : {}), ...(pin ? { boardId: pin.boardId, title: pin.title, link: pin.link } : {}),
    ...(a.platform === 'instagram' ? { trialReel: d.trialReel } : {}),
  };
});

export async function createPostAction(workspaceId: string, _prev: ComposeState, form: FormData): Promise<ComposeState> {
  const { userId, workspace, role } = await requireWorkspaceAction(workspaceId, 'post.draft');
  // This form was already saved (the page never moved on): open that post, before any check or photo
  // description change, so a resend can't fail on a time that has since passed or undo a later edit.
  const sent = String(form.get('submission') ?? '');
  if (UUID.test(sent)) {
    const { data: earlier } = await adminClient().from('post_submissions').select('post_id, posts(series_id)')
      .eq('workspace_id', workspaceId).eq('submission_key', sent).eq('created_by', userId).not('post_id', 'is', null).maybeSingle();
    if (earlier?.post_id) {
      const made = earlier.posts as { series_id: string | null } | { series_id: string | null }[] | null;
      const series = Array.isArray(made) ? made[0]?.series_id : made?.series_id;
      redirect(`/w/${workspaceId}/posts/${earlier.post_id}?notice=${series ? 'created_repeat' : 'repeat_failed'}`);
    }
  }
  const errors: string[] = [];
  const d = await readDraft(workspaceId, workspace.timezone, form, errors);
  const rule = readRepeat(form, d.scheduledAt ? String(form.get('date') ?? '') : null, errors);
  if (rule && d.threads.size) errors.push('A repeating post can’t be split into a thread yet. Write a shorter version, or turn off the repeat.');
  if (rule && d.trialReel) errors.push('A repeating post can’t be a trial reel yet. Pick “Normal reel”, or turn off the repeat.');
  // Follow-up reply (migration 0072): owners and admins only, since it goes out on its own.
  const follow = role === 'owner' || role === 'admin' ? readFollowUp(form, errors) : null;
  if (rule && follow?.enabled) errors.push('A repeating post can’t carry a follow-up reply yet. Turn off the repeat, or add the reply on the post’s page later.');
  // Own Your Replies: an offer for the post's Instagram destination, checked before anything is saved.
  const ask = repliesOn(workspaceId) && wantsOffer(form) ? offerFromForm(form) : null;
  if (ask) {
    errors.push(...ask.problems);
    if (rule) errors.push('A repeating post can’t carry an offer yet. Turn off the repeat, or add the offer on the post’s page later.');
    if (!d.accounts.some((a) => a.platform === 'instagram')) errors.push('An offer needs an Instagram account under Where it goes.');
  }
  if (errors.length) return { errors };

  const db = adminClient();
  if (rule) {
    // One post and series per form: the key the form was opened with makes a resubmit open the first post.
    // Photo descriptions are saved inside that same call, only by the send that makes the post.
    const key = String(form.get('submission') ?? '');
    if (!UUID.test(key)) return { errors: ['This form is out of date. Refresh the page and try again.'] };
    const { data, error } = await db.rpc('create_repeating_post', {
      p_actor: userId, p_workspace_id: workspaceId, p_key: key, p_caption: d.caption, p_scheduled_at: d.scheduledAt,
      p_tz: workspace.timezone, p_targets: targetsOf(d), p_media: d.mediaIds, p_child_ok: form.get('child_ok') === 'on',
      p_label: d.label || null, p_rule: ruleJson(rule), p_alts: await descriptionChanges(workspaceId, form, d.mediaIds),
    });
    const made = data as { postId?: string; repeated?: boolean } | null;
    if (error || typeof made?.postId !== 'string') return saveError(error?.message);
    // The post is saved either way; if the repeat can't be set up, the post page says so and offers it again.
    redirect(`/w/${workspaceId}/posts/${made.postId}?notice=${made.repeated ? 'created_repeat' : 'repeat_failed'}`);
  }
  await saveDescriptions(workspaceId, userId, form, d.mediaIds);
  // The post and each account's thread save together, so nothing sends or approves it without its thread.
  const { data: postId, error } = await db.rpc('create_post_with_threads', {
    p_actor: userId, p_workspace_id: workspaceId, p_caption: d.caption, p_scheduled_at: d.scheduledAt, p_tz: workspace.timezone,
    p_targets: targetsOf(d), p_media: d.mediaIds, p_child_ok: form.get('child_ok') === 'on', p_parts: Object.fromEntries(d.threads),
  });
  if (error || typeof postId !== 'string') return saveError(error?.message);
  if (d.label) await db.rpc('set_post_label', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_label: d.label });
  const replies = ask ? await attachOffer(userId, workspaceId, postId, ask.offer) : '';
  const followUp = follow?.enabled ? await followUpNote(userId, workspaceId, postId, follow) : '';
  redirect(`/w/${workspaceId}/posts/${postId}?notice=${d.scheduledAt ? 'created' : 'draft'}${followUp}${replies}`);
}

// The post is saved whatever happens here; the post's Follow-up card says if the reply wasn't.
async function followUpNote(userId: string, workspaceId: string, postId: string, ask: NonNullable<ReturnType<typeof readFollowUp>>): Promise<string> {
  const problem = await saveFollowUp(userId, workspaceId, postId, ask);
  return problem ? `&follow_up_problem=${encodeURIComponent(`The post is saved, but the follow-up reply isn’t: ${problem}`)}` : '';
}

// The post is saved whatever happens here; the post's Replies card says what still needs doing.
async function attachOffer(userId: string, workspaceId: string, postId: string, offer: Parameters<typeof saveLinkOffer>[3]): Promise<string> {
  try {
    for (const dest of await instagramDestinations(workspaceId, postId)) {
      const r = await saveLinkOffer(userId, workspaceId, dest.target_id, offer);
      if (!r.linked) return `&replies_problem=${encodeURIComponent(`The offer is saved, but its link isn’t ready: ${r.error}`)}#replies`;
    }
    return '&replies_notice=linked#replies';
  } catch (e) {
    return `&replies_problem=${encodeURIComponent(`The post is saved, but the offer isn’t: ${explain(e)}`)}#replies`;
  }
}

// Changes a post that has not gone out: its words, each account's own wording, its accounts, photos, label and time.
export async function revisePostAction(workspaceId: string, postId: string, _prev: ComposeState, form: FormData): Promise<ComposeState> {
  const { userId, workspace, role } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const db = adminClient();
  const { data: post } = await db.from('posts').select('id, scheduled_at').eq('id', postId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (!post) return { errors: ['That post is no longer here.'] };
  const errors: string[] = [];
  const d = await readDraft(workspaceId, workspace.timezone, form, errors, post.scheduled_at);
  const follow = role === 'owner' || role === 'admin' ? readFollowUp(form, errors) : null;
  if (errors.length) return { errors };

  await saveDescriptions(workspaceId, userId, form, d.mediaIds);
  const { error } = await db.rpc('revise_post_with_threads', {
    p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_caption: d.caption, p_scheduled_at: d.scheduledAt,
    p_targets: targetsOf(d), p_media: d.mediaIds, p_child_ok: form.get('child_ok') === 'on', p_parts: Object.fromEntries(d.threads),
  });
  if (error) return saveError(error.message);
  await db.rpc('set_post_label', { p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_label: d.label });
  const followUp = follow ? await followUpNote(userId, workspaceId, postId, follow) : '';
  redirect(`/w/${workspaceId}/posts/${postId}?notice=${d.scheduledAt ? 'updated' : 'draft'}${followUp}`);
}

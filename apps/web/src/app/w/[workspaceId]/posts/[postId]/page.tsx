import { canDeleteOnPlatform, handOffLink, handlesFor, resolveParts, resolveTags, threadParts, type Platform } from '@sentstamp/connectors';
import { postedParts } from '@sentstamp/engine';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { Icon } from '@/app/ui/icons';
import { MediaView, isVideo } from '@/app/ui/media-view';
import { Pf, handleText, platformLabel } from '@/app/ui/platform';
import { RepeatFields } from '@/app/ui/repeat-fields';
import { loadBusinesses } from '@/app/ui/shell';
import { requireWorkspaceAction } from '@/lib/auth';
import { signedMediaUrls } from '@/lib/media-server';
import { can } from '@/lib/permissions';
import { inputsFor } from '@/lib/calendar';
import { describeRepeat, pausedReason, type RepeatRule } from '@/lib/repeat';
import { autoReadNote, latestResults, measureWords, RESULT_LABELS, RESULT_METRICS, type ResultRead } from '@/lib/results';
import { hasBlank } from '@sentstamp/slideshow';
import { CANCELLABLE, EDITABLE, formatInZone, historyLine, isInApp, targetLabel } from '@/lib/status';
import { userClient } from '@/lib/supabase/server';
import { loadPeople } from '@/lib/people';
import { targetWording } from '@/lib/match-post';
import { brokenLines, keepsCreditLinks, leavesLinksOut } from '@/lib/match-wording';
import { MatchReworded } from './match-reworded';
import { approvePost, cancelPost, cancelTarget, clearScheduledInApp, setInAppTime, setInAppWords, deletePost, markPosted, markRemoved, matchOthers, postAutomaticallyAgain, removeFromPlatform, restorePost, retryTarget, saveResults, sendBackPost, setRepeat, stopRepeat } from './actions';
import { CopyButton } from './copy-button';
import { PostItYourself } from './post-it-yourself';
import { RepliesCard } from './replies-card';
import { FollowUpCard } from './follow-up-card';

export const metadata: Metadata = { title: 'Post' };

// Not yet due and not gone. Any of these can be posted by hand now with "Post it yourself", once approved;
// on an account Own Your Post posts to itself, that also stops the automatic send (migration 0053).
const EARLY = new Set(['draft', 'pending_approval', 'approved', 'scheduled']);
// From these a hand-posted post can be marked as posted in one press, without waiting for its time.
const MARK_EARLY = new Set(['scheduled', 'at_risk']);
const IN_FLIGHT = ['publishing', 'outcome_unknown', 'platform_processing'];

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  created: { kind: 'ok', text: 'Scheduled. Accounts Own Your Post publishes to itself go out on their own; for the others you get an alert when it’s time.' },
  retrying: { kind: 'ok', text: 'Trying again now. Refresh in a minute or two to see the result.' },
  updated: { kind: 'ok', text: 'Saved.' },
  matched: { kind: 'ok', text: 'Done. It says the same as the others now.' },
  matched_youtube: { kind: 'ok', text: 'Done. It says the same as the others now. YouTube asks you to approve each upload yourself, so this post waits for that below.' },
  match_already: { kind: 'ok', text: 'Nothing to change: it already says the same as the others.' },
  match_no_fit: { kind: 'bad', text: 'The main words don’t fit one of those accounts, so nothing changed. Press Edit to write a version that does.' },
  match_broken: { kind: 'bad', text: 'The link is part of a sentence, so X needs different words there. Nothing changed. Press “Match the others” again, or Edit to write them.' },
  match_blank: { kind: 'bad', text: 'The main words still have a “[Fill in: …]” blank, so nothing changed. Write it first (Edit).' },
  match_child: { kind: 'bad', text: 'This post needs the box about children in the photos or video ticked first. Press Edit, match the accounts there, tick it and save.' },
  draft: { kind: 'ok', text: 'Saved as a draft. It has no time, so nothing will go out until you schedule it.' },
  marked: { kind: 'ok', text: 'Marked as posted.' },
  resumed: { kind: 'ok', text: 'Back on automatic. Own Your Post posts it at its time.' },
  owner_only_resume: { kind: 'bad', text: 'Only someone who schedules without approval can turn automatic posting back on.' },
  resume_time_passed: { kind: 'bad', text: 'Its time has passed, so it stays yours to post. To post it automatically, give it a new time (Edit), then press Post automatically again.' },
  resume_posted: { kind: 'bad', text: 'This one has already gone out.' },
  in_app_no_send_back: { kind: 'bad', text: 'Part of this post is scheduled inside another app, so it can’t go back for changes here. Approve it, or cancel the account that needs changing.' },
  in_app_time: { kind: 'ok', text: 'Saved. Own Your Post shows the new time. Nothing was sent anywhere.' },
  pick_time: { kind: 'bad', text: 'Pick a date and a time. Nothing changed.' },
  time_passed_here: { kind: 'bad', text: 'That time has already passed. Nothing changed.' },
  has_live: { kind: 'bad', text: 'An account on this post still goes out from Own Your Post, so move it on the calendar instead.' },
  in_app_words: { kind: 'ok', text: 'Saved. Own Your Post now shows the new words. Nothing was sent anywhere.' },
  words_empty: { kind: 'bad', text: 'Write the words first. Nothing changed.' },
  words_long: { kind: 'bad', text: 'That is longer than any app takes. Nothing changed.' },
  in_app_cleared: { kind: 'ok', text: 'Taken off the calendar. It no longer shows as scheduled in that app.' },
  not_marked: { kind: 'bad', text: 'That could not be marked as posted: it is not on the schedule, or Own Your Post publishes to that account itself. Refresh and look again.' },
  cancelled: { kind: 'ok', text: 'Cancelled for that account.' },
  cancelled_all: { kind: 'ok', text: 'Cancelled for every account that was still waiting.' },
  restored: { kind: 'ok', text: 'Restored. It is back where it was. If its time had passed, it is now a draft: give it a new time to send it.' },
  results_saved: { kind: 'ok', text: 'Numbers saved.' },
  approved: { kind: 'ok', text: 'Approved and scheduled.' },
  sent_back: { kind: 'ok', text: 'Sent back to drafts for changes.' },
  time_passed: { kind: 'bad', text: 'Its time has already passed. Edit the post to pick a new time, then approve it.' },
  owner_only: { kind: 'bad', text: 'In this business only the owner approves posts.' },
  youtube_held: { kind: 'ok', text: 'Saved. YouTube asks you to approve each upload yourself, so this post waits for that: make the choices below and approve it.' },
  youtube_choices: { kind: 'bad', text: 'YouTube asks you to approve each upload yourself. Pick who can see the video and whether it is made for kids below, then approve it.' },
  owner_only_retry: { kind: 'bad', text: 'In this business only the owner sends a post out again.' },
  changed: { kind: 'bad', text: 'This post was edited after you opened it. Read it again below, then decide.' },
  nothing_waiting: { kind: 'bad', text: 'Nothing on this post is waiting for approval any more.' },
  bad_link: { kind: 'bad', text: 'The link must start with https://. Nothing changed.' },
  bad_numbers: { kind: 'bad', text: 'Use whole numbers only, like 1250. Nothing was saved.' },
  no_numbers: { kind: 'bad', text: 'Type at least one number first.' },
  has_proof: { kind: 'bad', text: 'This post is still up on a platform, so it stays as the record. Delete it from each platform first (on its card below), or cancel what is still waiting.' },
  removed: { kind: 'ok', text: 'Deleted from the platform. Own Your Post keeps its record here, marked as removed.' },
  marked_removed: { kind: 'ok', text: 'Marked as removed. Nothing was sent to the platform.' },
  remove_failed: { kind: 'bad', text: 'The platform did not delete it, so nothing changed here. Open it on the platform to delete it there, then press Mark as removed.' },
  remove_not_here: { kind: 'bad', text: 'Own Your Post can’t delete this one on the platform. Open it there to delete it, then press Mark as removed.' },
  remove_not_recorded: { kind: 'bad', text: 'It was deleted on the platform, but Own Your Post could not record that. Press Mark as removed.' },
  owner_only_remove: { kind: 'bad', text: 'Only an owner or admin can take a post down.' },
  in_flight: { kind: 'bad', text: 'This post is going out right now. Try again in a few minutes.' },
  failed: { kind: 'bad', text: 'That did not go through, probably because the post changed meanwhile. Refresh and try again.' },
  created_repeat: { kind: 'ok', text: 'Scheduled, with its repeats. Each repeat is its own post on the calendar, made two weeks ahead.' },
  repeat_failed: { kind: 'bad', text: 'The post was saved, but its repeat could not be set up. Set it up again under Repeats below.' },
  repeat_busy: { kind: 'bad', text: 'One of the repeats was going out at that moment, so nothing changed. Try again in a minute.' },
  repeat_was_restarted: { kind: 'bad', text: 'Someone started this repeat again while the page was open, so nothing changed. The repeat below is the one in use now.' },
  repeat_was_stopped: { kind: 'bad', text: 'This repeat was stopped while the page was open, so nothing changed. To start it again, use “Start it again from this post”.' },
  slot_taken: { kind: 'bad', text: 'Another post of this repeat already goes out on the same account at that time, so nothing changed. Pick a different time.' },
  restore_slot_taken: { kind: 'bad', text: 'Another post of this repeat now goes out at this post’s time on the same account, so it can’t come back. Use it as a new post instead.' },
  restore_replaced: { kind: 'bad', text: 'This repeat was replaced when the repeat was changed, so it can’t come back: its slot already has a post. Use it as a new post instead.' },
  repeat_saved: { kind: 'ok', text: 'Repeat saved. From this post on, the repeats follow this post and the new rule.' },
  repeat_stopped: { kind: 'ok', text: 'Stopped. No more repeats are made after this post. Later ones that hadn’t gone out are in Recently deleted; any that are going out now or are scheduled in another app stay on the calendar.' },
  repeat_bad: { kind: 'bad', text: 'Check the repeat: a number of posts from 2 to 366, or a last day after this post’s day and within two years. Nothing changed.' },
  repeat_needs_time: { kind: 'bad', text: 'Give this post a time first (Edit), then set the repeat.' },
  repeat_slideshow: { kind: 'bad', text: 'A slideshow post can’t repeat yet. Use it as a new post instead.' },
  repeat_trial_reel: { kind: 'bad', text: 'A trial reel can’t repeat yet, because the copies would go out as normal reels. Use it as a new post instead.' },
  repeat_cancelled: { kind: 'bad', text: 'Every account on this post was cancelled, so there is nothing to repeat.' },
  repeat_blanks: { kind: 'bad', text: 'The words still have a “[Fill in: …]” blank, in the main words or one account’s own words. Write it first, then set the repeat.' },
  repeat_later_kept: { kind: 'bad', text: 'A later repeat is going out now or is scheduled in another app, so the repeat can’t be changed. You can still stop repeating after this post; that one stays.' },
};

interface Series {
  frequency: RepeatRule['frequency']; every: number; until_date: string | null; max_count: number | null;
  hold: boolean; stopped_at: string | null; paused_at: string | null; paused_reason: string | null;
}
interface LaterPost { id: string; scheduled_at: string | null; series_index: number; post_targets: { status: string; scheduled_in_app: string | null; by_hand_at: string | null }[] }

interface Target {
  id: string; account_id: string; status: string; scheduled_in_app: string | null; overrides: { caption?: string; parts?: unknown; threadPosted?: unknown; trialReel?: unknown } | null; permalink: string | null; confirmation: string | null;
  by_hand_at: string | null; attempt_generation: number; platform_post_id: string | null; removed_at: string | null;
  published_at: string | null; last_error_message: string | null; last_error_action: string | null;
  social_accounts: { id: string; platform: string; handle: string; publish_mode: string; caption_max: number | null; caption_max_detected: number | null } | null;
}

// The proof page: every account's state, its link once live, its numbers, and what to do when it needs you.
export default async function PostPage({ params, searchParams }: PageProps<'/w/[workspaceId]/posts/[postId]'>) {
  const { workspaceId, postId } = await params;
  const { notice, replies_notice, replies_problem, follow_up_notice, follow_up_problem } = await searchParams;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const supabase = await userClient();
  const { data: post } = await supabase.from('posts')
    .select('id, base_caption, status, scheduled_at, campaign, deleted_at, content_version, series_id, series_index, post_targets(id, account_id, status, scheduled_in_app, overrides, by_hand_at, attempt_generation, platform_post_id, removed_at, permalink, confirmation, published_at, last_error_message, last_error_action, social_accounts(id, platform, handle, publish_mode, caption_max, caption_max_detected)), post_media(position, media_assets(r2_key, mime, alt_text))')
    .eq('id', postId).eq('workspace_id', workspaceId).maybeSingle();
  if (!post) notFound();
  const targets = (post.post_targets ?? []) as unknown as Target[];
  // The words as each platform gets them: tagged people (@[Name]) become their handles there.
  const people = await loadPeople(workspaceId);
  const say = (platform: string, text: string) => resolveTags(text, platform, handlesFor(people, platform));
  const sayParts = (platform: string, parts: string[] | null) => (parts ? resolveParts(parts, platform, handlesFor(people, platform)) : null);
  const live = targets.filter((t) => t.status !== 'cancelled');
  // An account taken off and put back has a cancelled row and a live one. Show the live one; the cancelled
  // row stays in History. Accounts still in play come first.
  const shown = [...live, ...targets.filter((t) => t.status === 'cancelled' && !live.some((l) => l.account_id === t.account_id))];
  // Read through the signed-in person's client above, so row security has already allowed these.
  const photos = ((post.post_media ?? []) as unknown as { position: number; media_assets: { r2_key: string; mime: string; alt_text: string | null } | null }[])
    .sort((a, b) => a.position - b.position)
    .flatMap((m) => (m.media_assets ? [m.media_assets] : []));
  const keys = photos.map((p) => p.r2_key);
  const kept = photos.every((p) => isVideo(p.mime)) ? 'video' : photos.some((p) => isVideo(p.mime)) ? 'photos and video' : 'photos';
  const ids = targets.map((t) => t.id);
  const [views, saves, { data: history }, { data: decisions }, { data: holds }, { data: snapshots }, { data: readRows }] = await Promise.all([
    signedMediaUrls(keys),
    signedMediaUrls(keys, (k) => `${isVideo(photos[keys.indexOf(k)]?.mime ?? '') ? 'video' : 'photo'}-${keys.indexOf(k) + 1}.${k.split('.').pop()}`),
    supabase.from('state_transitions').select('id, target_id, from_status, to_status, reason, at').in('target_id', ids).order('at', { ascending: true }).limit(100),
    supabase.from('approvals').select('decision, comment, decided_at').eq('subject_type', 'post').eq('subject_id', postId)
      .order('decided_at', { ascending: false }).limit(1),
    supabase.from('workspace_holds').select('require_owner_approval_for_changes').eq('workspace_id', workspaceId).maybeSingle(),
    supabase.from('metrics_snapshots').select('target_id, metric, value, captured_at, source_field').in('target_id', ids).order('captured_at', { ascending: false }).limit(500),
    supabase.from('result_reads').select('target_id, outcome, error_code, read_at, retry_at').in('target_id', ids),
  ]);
  const results = latestResults(snapshots ?? []);
  const reads = new Map(((readRows ?? []) as (ResultRead & { target_id: string })[]).map((r) => [r.target_id, r]));
  // Repeats (migration 0040): the series this post is in, the next few after it, and the RSS item it came from.
  const [{ data: series }, { data: later }, { data: fromFeed }, { data: slideshow }, { count: before }] = await Promise.all([
    post.series_id ? supabase.from('post_series').select('frequency, every, until_date, max_count, hold, stopped_at, paused_at, paused_reason').eq('id', post.series_id).maybeSingle()
      : Promise.resolve({ data: null }),
    post.series_id ? supabase.from('posts').select('id, scheduled_at, series_index, post_targets(status, scheduled_in_app, by_hand_at)').eq('series_id', post.series_id).is('deleted_at', null)
      .gt('series_index', post.series_index ?? 0).order('series_index').limit(4)
      : Promise.resolve({ data: [] }),
    supabase.from('rss_items').select('title, link, rss_feeds(title, url)').eq('post_id', postId).maybeSingle(),
    supabase.from('slideshows').select('id').eq('post_id', postId).maybeSingle(),
    // Its place in the series: replaced repeats keep their numbers, so count the ones still here.
    post.series_id ? supabase.from('posts').select('id', { count: 'exact', head: true }).eq('series_id', post.series_id).is('deleted_at', null)
      .lt('series_index', post.series_index ?? 0)
      : Promise.resolve({ count: 0 }),
  ]);
  const s = series as Series | null;
  const rule: RepeatRule | null = s ? { frequency: s.frequency, every: s.every, until: s.until_date, count: s.max_count } : null;
  const laterPosts = (later ?? []) as unknown as LaterPost[];
  const feed = fromFeed as unknown as { title: string; link: string | null; rss_feeds: { title: string | null; url: string } | null } | null;
  // One preview per account still in play (or scheduled in its own app), in the business's color.
  const previewed = targets.filter((t) => t.status !== 'cancelled' || isInApp(t))
    .filter((t, i, all) => all.findIndex((o) => o.account_id === t.account_id) === i);
  const color = (await loadBusinesses()).businesses.find((b) => b.id === workspaceId)?.color ?? 'var(--accent)';

  const tz = workspace.timezone;
  const editor = can(role, 'post.draft');
  const deleted = !!post.deleted_at;
  // A post with an account scheduled in another app is that app's copy: it is changed there, not here.
  const editable = editor && !deleted && live.length > 0 && live.every((t) => EDITABLE.has(t.status)) && !targets.some(isInApp);
  const waiting = live.some((t) => t.status === 'pending_approval');
  const pendingCount = live.filter((t) => t.status === 'pending_approval').length;
  // An automatic YouTube account: approving is the per-upload consent YouTube asks for, with its two choices.
  const youtubeWaiting = live.some((t) => t.status === 'pending_approval' && t.social_accounts?.platform === 'youtube' && t.social_accounts.publish_mode === 'auto');
  const cancellable = live.filter((t) => CANCELLABLE.has(t.status));
  // A post taken down from its platform (migration 0057) no longer keeps the post from being deleted.
  const hasProof = targets.some((t) => t.status === 'published' && !t.removed_at);
  const mayRemove = can(role, 'post.delete_published');
  const inFlight = targets.some((t) => IN_FLIGHT.includes(t.status));
  // Shown in the header when delete_post would take it; otherwise the menu says why it stays.
  const mayDelete = !hasProof && !inFlight;
  const mayCancelSome = cancellable.length > 0 && (hasProof || inFlight || cancellable.length < live.length);
  const mayDecide = can(role, 'post.approve') && (role === 'owner' || !holds?.require_owner_approval_for_changes);
  const mayRetry = role === 'owner' || (role === 'admin' && !holds?.require_owner_approval_for_changes);
  const sentBack = post.status === 'draft' && decisions?.[0]?.decision === 'changes_requested' ? decisions[0] : null;
  const n = typeof notice === 'string' ? NOTICES[(notice === 'created' || notice === 'updated') && youtubeWaiting ? 'youtube_held' : notice === 'matched' && youtubeWaiting ? 'matched_youtube' : notice] : undefined;
  const nameOf = new Map(targets.map((t) => [t.id, `${platformLabel(t.social_accounts?.platform ?? 'x')} ${handleText(t.social_accounts?.platform ?? 'x', t.social_accounts?.handle ?? '')}`]));
  const base = `/w/${workspaceId}/posts`;
  const direct = role === 'owner' || (role === 'admin' && !holds?.require_owner_approval_for_changes);
  const firstDate = post.scheduled_at ? inputsFor(post.scheduled_at, tz).date : null;
  const mayStartRepeat = editor && !deleted && !s && !!post.scheduled_at && live.length > 0 && !slideshow;

  // Accounts whose words differ from the main ones, and "Match the others", which puts them back.
  const wording = new Map(live.map((t) => [t.id, targetWording(t, post.base_caption, people)]));
  const differ = live.filter((t) => wording.get(t.id)!.state === 'own');
  const matchable = editable && live.length > 1 ? differ.filter((t) => wording.get(t.id)!.match !== null) : [];
  // X's link is part of a sentence: its words are reworded and shown before they are saved.
  const breaks = brokenLines(post.base_caption).length > 0;
  const rewords = (t: (typeof live)[number]) => breaks && leavesLinksOut(t.social_accounts?.platform ?? '');
  // Any edit takes back an approved YouTube upload (migration 0050), so say so before, not after.
  const reapprove = live.some((t) => t.social_accounts?.platform === 'youtube' && t.social_accounts.publish_mode === 'auto' && (t.status === 'scheduled' || t.status === 'approved' || t.status === 'at_risk'))
    ? ' YouTube then waits for your approval again.' : '';

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={base}><Icon name="left" size={14} /> Calendar</Link>
          <h1>{post.scheduled_at ? formatInZone(post.scheduled_at, tz, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Draft, no time yet'}</h1>
          <p className="sub chips" style={{ marginTop: 8 }}>
            {deleted && <span className="chip red">Deleted</span>}
            {post.campaign && <span className="chip">{post.campaign}</span>}
            {rule && <span className="chip"><Icon name="repeat" size={14} /> {s?.stopped_at ? 'Repeat stopped' : 'Repeats'}</span>}
            <span className="pfs">{(live.length ? live : targets).map((t) => t.social_accounts && <Pf key={t.id} platform={t.social_accounts.platform} />)}</span>
            {[...new Map((live.length ? live : targets).map((t) => [targetLabel(t).text, targetLabel(t)])).values()]
              .map((s) => <span key={s.text} className={`chip ${s.tone}`}>{s.text}</span>)}
          </p>
        </div>
        {editor && (
          <div className="row">
            {editable && <Link className="button" href={`${base}/${postId}/edit`}><Icon name="edit" /> Edit</Link>}
            <Link className="button secondary" href={`${base}/new?from=${postId}`}><Icon name="duplicate" /> Use as a new post</Link>
            {deleted && <form action={restorePost.bind(null, workspaceId, postId)}><button type="submit" className="secondary"><Icon name="undo" /> Restore</button></form>}
            {!deleted && mayDelete && (
              <form action={deletePost.bind(null, workspaceId, postId)}>
                <ConfirmSubmit danger label={post.scheduled_at ? 'Delete post' : 'Delete draft'} confirmLabel="Yes, delete it" keepLabel="Keep"
                  question="Delete it? Anything waiting is cancelled. You can restore it from Recently deleted." />
              </form>
            )}
            {!deleted && (mayCancelSome || !mayDelete) && (
              <details className="menu plain-summary">
                <summary className="button secondary icon" aria-label="More actions"><Icon name="more" /></summary>
                <div className="pop stack" style={{ padding: 12, minWidth: 280 }}>
                  {mayCancelSome && (
                    <form action={cancelPost.bind(null, workspaceId, postId)}>
                      <ConfirmSubmit small label="Cancel what is still waiting" confirmLabel="Yes, cancel" keepLabel="Keep"
                        question={`Cancel it for ${cancellable.length === 1 ? 'the 1 account' : `all ${cancellable.length} accounts`} still waiting?`} />
                    </form>
                  )}
                  {!mayDelete && <span className="muted">A post that is still up on a platform can’t be deleted here: it is your record that it was posted. Delete it from each platform first, on its card below.</span>}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {editor && !deleted && live.length === 0 && targets.some(isInApp) && post.scheduled_at && (
        <section className="card flat" aria-label="Moved in the app">
          <details>
            <summary>Moved it to another time in {[...new Set(targets.filter(isInApp).map((t) => t.scheduled_in_app))].join(' and ')}? Change the time here</summary>
            <form action={setInAppTime.bind(null, workspaceId, postId)} className="row" style={{ marginTop: 8, alignItems: 'flex-end' }}>
              <label>Date<input type="date" name="date" defaultValue={inputsFor(post.scheduled_at, tz).date} required /></label>
              <label>Time<input type="time" name="time" step={60} defaultValue={inputsFor(post.scheduled_at, tz).time} required /></label>
              <button type="submit" className="sm">Save the time</button>
              <span className="muted">
                Times in {tz.replace(/_/g, ' ')}. Changes the time Own Your Post shows for every account on this post{targets.filter(isInApp).length > 1 ? ', so move it in each app first' : ''}; nothing is sent.
              </span>
            </form>
          </details>
        </section>
      )}

      {waiting && (
        <section className="card notice warn" aria-labelledby="approve-title" style={{ boxShadow: 'none' }}>
          <h2 id="approve-title">Waiting for approval</h2>
          {mayDecide ? (
            <>
              <p>Read it below. Approving schedules it for its time; sending it back returns it to drafts.</p>
              {youtubeWaiting ? (
                <form action={approvePost.bind(null, workspaceId, postId, post.content_version)} className="stack">
                  <input type="hidden" name="yt" value="1" />
                  <p className="muted">
                    YouTube asks you to approve each upload yourself. The video goes to YouTube at its time with the first line of the words as
                    its title and all of the words as its description.
                  </p>
                  <fieldset>
                    <legend>Who can see the video on YouTube?</legend>
                    <label className="check"><input type="radio" name="yt_privacy" value="public" required /> <span>Public</span></label>
                    <label className="check"><input type="radio" name="yt_privacy" value="unlisted" /> <span>Unlisted: only people with the link</span></label>
                    <label className="check"><input type="radio" name="yt_privacy" value="private" /> <span>Private: only you</span></label>
                  </fieldset>
                  <fieldset>
                    <legend>Is it made for kids?</legend>
                    <label className="check"><input type="radio" name="yt_kids" value="yes" required /> <span>Yes, it is made for kids</span></label>
                    <label className="check"><input type="radio" name="yt_kids" value="no" /> <span>No, it is not made for kids</span></label>
                  </fieldset>
                  {role === 'owner' && (
                    <>
                      <input type="hidden" name="yt_synthetic_shown" value="1" />
                      <label className="check">
                        <input type="checkbox" name="yt_synthetic" />{' '}
                        <span>Tell YouTube this video has realistic altered or synthetic content (a real person seeming to say or do something they did not, an altered real event or place, or a realistic scene that never happened)</span>
                      </label>
                    </>
                  )}
                  <div className="row"><button type="submit"><Icon name="check" /> Approve this upload and schedule</button></div>
                </form>
              ) : (
                <form action={approvePost.bind(null, workspaceId, postId, post.content_version)}><button type="submit"><Icon name="check" /> Approve and schedule</button></form>
              )}
              <form action={sendBackPost.bind(null, workspaceId, postId, post.content_version)} className="stack">
                <label>
                  What should change? (optional)
                  <input name="comment" maxLength={500} autoComplete="off" />
                </label>
                <div className="row"><button type="submit" className="secondary">Send back for changes</button></div>
              </form>
            </>
          ) : (
            <p>{holds?.require_owner_approval_for_changes ? 'The owner approves every post in this business.' : 'An owner, admin or approver needs to approve it before it is scheduled.'}</p>
          )}
        </section>
      )}
      {sentBack && (
        <p className="notice warn" role="status">
          Sent back for changes{sentBack.comment ? `: “${sentBack.comment}”` : '.'} {editor ? 'Edit it, then schedule it again.' : ''}
        </p>
      )}

      <div className="grid-2">
        <div className="stack" style={{ gap: 20 }}>
          <section className="card">
            <div className="card-head"><h2>The post</h2><CopyButton text={post.base_caption} small /></div>
            <p className="caption">{post.base_caption}</p>
            {matchable.length > 1 && (
              <form action={matchOthers.bind(null, workspaceId, postId, post.content_version, matchable.map((t) => t.id))} className="row">
                <span>{new Intl.ListFormat('en').format(matchable.map((t) => platformLabel(t.social_accounts?.platform ?? 'x')))} say something different.</span>
                {matchable.some(rewords)
                  ? <MatchReworded workspaceId={workspaceId} main={post.base_caption} label={`Match all ${matchable.length}`} note={` The others say the words above.${reapprove}`} />
                  : <ConfirmSubmit small label={`Match all ${matchable.length}`} confirmLabel="Yes, match them" keepLabel="Keep them different"
                      question={`Replace their own wording with the words above?${matchable.some((t) => t.social_accounts?.platform === 'x') ? ' X leaves links out, except in a music credit.' : ''}${reapprove}`} />}
              </form>
            )}
            {feed && (
              <p className="muted">
                Made from {feed.rss_feeds?.title ?? 'an RSS feed'}:{' '}
                {feed.link ? <a href={feed.link} rel="noopener noreferrer" target="_blank">{feed.title} <Icon name="external" size={14} /></a> : feed.title}.
                {hasBlank(post.base_caption) ? ' Write the “[Fill in: …]” line (Edit) before you give it a time.' : ''}
              </p>
            )}
            {photos.length > 0 && (
              <>
                <ul className="shots">
                  {photos.map((p, i) => {
                    const word = isVideo(p.mime) ? 'video' : 'photo';
                    return (
                      <li key={p.r2_key} className="shot">
                        {views.get(p.r2_key) && <MediaView src={views.get(p.r2_key)!} video={isVideo(p.mime)} controls={isVideo(p.mime)} alt={p.alt_text ?? `${word} ${i + 1}`} />}
                        <div className="body">
                          <span className="muted">{p.alt_text ?? 'No description yet'}</span>
                          {saves.get(p.r2_key) && <a className="button secondary sm" href={saves.get(p.r2_key)} download><Icon name="download" size={15} /> Save {word}{photos.length > 1 ? ` ${i + 1}` : ''}</a>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <p className="muted">
                  On a phone, press and hold {photos.some((p) => isVideo(p.mime)) ? 'Save video, then choose Save' : 'a photo and choose Save to Photos'}.
                  Then add it to the post in the app.
                </p>
              </>
            )}
          </section>

          {(rule || mayStartRepeat) && (
            <section className="card" aria-labelledby="repeat-title">
              <div className="card-head"><h2 id="repeat-title">Repeats</h2>{rule && <span className="muted">Post {(before ?? 0) + 1} in the series</span>}</div>
              {rule && s ? (
                <>
                  <p>{describeRepeat(rule)}.</p>
                  {s.stopped_at && <p className="muted">Stopped {formatInZone(s.stopped_at, tz, { month: 'short', day: 'numeric' })}. No more repeats are made.</p>}
                  {s.paused_at && !s.stopped_at && (
                    <p className="notice warn">Paused: {pausedReason(s.paused_reason)}. Fix that, then save the repeat again below to start it.</p>
                  )}
                  {laterPosts.length > 0 && (
                    <>
                      <h3 className="small">Next after this one</h3>
                      <ul className="plain">
                        {laterPosts.map((p) => (
                          <li key={p.id}>
                            <Link href={`${base}/${p.id}`}>{p.scheduled_at ? formatInZone(p.scheduled_at, tz, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Draft, no time'}</Link>
                            <span className="muted"> · {[...new Set(p.post_targets.filter((t) => t.status !== 'cancelled' || isInApp(t)).map((t) => targetLabel(t).text))].join(', ') || 'Cancelled'}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {editor && !deleted && (
                    <details>
                      <summary>{s.stopped_at || s.paused_at ? 'Start it again from this post' : 'Change the repeat from this post on'}</summary>
                      <form action={setRepeat.bind(null, workspaceId, postId)} className="stack" style={{ marginTop: 8 }}>
                        {s.stopped_at && <input type="hidden" name="restart_stop" value={s.stopped_at} />}
                        <RepeatFields firstDate={firstDate} initial={rule} allowNone={false} needsApproval={!direct || s.hold} />
                        <div className="row">
                          <button type="submit" className="sm">Save the repeat</button>
                          <span className="muted">Later repeats that haven’t gone out are made again from this post’s words, accounts and photos.</span>
                        </div>
                      </form>
                    </details>
                  )}
                  {editor && !deleted && !s.stopped_at && (
                    <form action={stopRepeat.bind(null, workspaceId, postId)}>
                      <ConfirmSubmit small label="Stop repeating after this post" confirmLabel="Yes, stop" keepLabel="Keep repeating"
                        question="Stop after this post? Later repeats that haven’t gone out are deleted. You can restore them from Recently deleted." />
                    </form>
                  )}
                </>
              ) : (
                <details>
                  <summary>Repeat this post</summary>
                  <form action={setRepeat.bind(null, workspaceId, postId)} className="stack" style={{ marginTop: 8 }}>
                    <RepeatFields firstDate={firstDate} allowNone={false} needsApproval={!direct} />
                    <div className="row"><button type="submit" className="sm"><Icon name="repeat" size={15} /> Start repeating</button></div>
                  </form>
                </details>
              )}
            </section>
          )}

          {previewed.length > 0 && (
            <section className="card" aria-labelledby="preview-title">
              <div className="card-head"><h2 id="preview-title">Preview</h2><span className="muted">A sketch; each app adds its own look</span></div>
              <div className="previews">
                {previewed.map((t) => {
                  const platform = t.social_accounts?.platform ?? 'x';
                  const words = say(platform, t.overrides?.caption ?? post.base_caption);
                  const thread = sayParts(platform, threadParts(t.overrides ?? {}));
                  const shown = photos.filter((p) => views.get(p.r2_key)).slice(0, 4);
                  return (
                    <div key={t.id} className={`preview${isInApp(t) ? ' inapp' : ''}`} style={{ ['--biz' as string]: color }}>
                      <div className="preview-head">
                        <span className="avatar" aria-hidden="true">{workspace.name.slice(0, 1).toUpperCase()}</span>
                        <span className="clip"><strong>{workspace.name}</strong><br /><span className="muted">{handleText(platform, t.social_accounts?.handle ?? '')}</span></span>
                        <span style={{ marginLeft: 'auto' }}><Pf platform={platform} large /></span>
                      </div>
                      {thread
                        ? thread.map((p, i) => <p key={i} className="caption">{thread.length > 1 ? <span className="muted">{`Part ${i + 1} of ${thread.length}`}<br /></span> : null}{p}</p>)
                        : <p className="caption">{words}</p>}
                      {shown.length > 0 && (
                        <div className={`preview-photos${shown.length === 1 ? ' one' : ''}`}>
                          {shown.map((p, i) => <MediaView key={p.r2_key} src={views.get(p.r2_key)!} video={isVideo(p.mime)} controls={isVideo(p.mime)} alt={p.alt_text ?? `Item ${i + 1}`} />)}
                        </div>
                      )}
                      <span className="muted">{targetLabel(t).text}{photos.length > 4 ? ` · ${photos.length} photos` : ''}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {!!history?.length && (
            <section className="card">
              <details>
                <summary>History ({history.length})</summary>
                <ul className="history" style={{ marginTop: 10 }}>
                  {history.map((h) => (
                    <li key={h.id}>
                      <time dateTime={h.at}>{formatInZone(h.at, tz)}</time>
                      {targets.length > 1 ? ` · ${nameOf.get(h.target_id)}` : ''} · {historyLine(h.from_status, h.to_status)}
                      {h.reason ? <span className="muted"> ({h.reason})</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}
        </div>

        <div className="stack" style={{ gap: 14 }}>
          {shown.map((t) => {
            const platform = (t.social_accounts?.platform ?? 'x') as Platform;
            const label = targetLabel(t);
            const caption = t.overrides?.caption ?? post.base_caption;
            const parts = sayParts(platform, threadParts(t.overrides ?? {}));
            const posted = postedParts(t.overrides ?? {});
            // A thread opens with its first part; the rest are copied in order as replies.
            const first = parts?.[0] ?? say(platform, caption);
            const words = parts ? 'first part' : 'words';
            const filled = handOffLink(platform, { text: first, handle: t.social_accounts?.handle, photoUrl: photos.some((p) => !isVideo(p.mime)) ? 'https://photo' : null }).filled;
            const auto = t.social_accounts?.publish_mode !== 'assisted';
            // The owner chose "Post it yourself" on an automatic account: it stays theirs until they undo it.
            const handed = auto && !!t.by_hand_at;
            const stickyNote = <p className="muted">You chose to post this one yourself, so Own Your Post won’t post it, even if you move it to a new time. At its time you get a reminder.</p>;
            // Approval covers every account on the post, so the button here is the same one as in the
            // "Waiting for approval" box at the top. YouTube's choices live only up there.
            const approveRow = (
              <div className="row">
                {mayDecide && !youtubeWaiting && (
                  <form action={approvePost.bind(null, workspaceId, postId, post.content_version)}>
                    <button type="submit" className="sm"><Icon name="check" size={15} /> {pendingCount > 1 ? `Approve for all ${pendingCount} accounts` : 'Approve and schedule'}</button>
                  </form>
                )}
                {mayDecide && youtubeWaiting && <a className="button sm" href="#approve-title">Approve at the top</a>}
                <span className="muted">
                  {auto && !handed
                    ? (post.scheduled_at ? 'Once it is approved, it posts by itself at its time.' : 'Once it is approved and has a time, it posts by itself.')
                    : editor ? 'Once it is approved you can post it yourself.' : 'Once it is approved, someone on the team posts it by hand.'}
                </span>
              </div>
            );
            const resumeForm = handed && direct && !deleted && (
              <form action={postAutomaticallyAgain.bind(null, workspaceId, postId, t.id, t.attempt_generation)}>
                <ConfirmSubmit small label="Post automatically again" confirmLabel="Yes, post it automatically" keepLabel="Keep posting it myself"
                  question={`Turn automatic posting back on for ${platformLabel(platform)}? Own Your Post then posts it at its time. If you already posted it yourself, don’t: it would go out twice.`} />
              </form>
            );
            const compared = wording.get(t.id);
            const own = !parts && caption !== post.base_caption;
            const match = matchable.includes(t) ? compared!.match : null;
            const handOff = (label?: string, secondary?: boolean) => (
              <PostItYourself workspaceId={workspaceId} postId={postId} targetId={t.id} caption={first} platform={platformLabel(platform)} label={label} secondary={secondary} hasMedia={photos.length > 0} />
            );
            const what = filled ? `Opens ${platformLabel(platform)} with the ${words} filled in` : `Copies the ${words} and opens ${platformLabel(platform)}`;
            const numbers = results.get(t.id);
            return (
              <section key={t.id} className="card" aria-label={nameOf.get(t.id)}>
                <div className="card-head">
                  <div className="row" style={{ gap: 10 }}>
                    <Pf platform={platform} large />
                    <div><h2>{platformLabel(platform)}</h2><span className="muted">{handleText(platform, t.social_accounts?.handle ?? '')}</span></div>
                  </div>
                  <span className={`chip ${label.tone}`}>{label.text}</span>
                </div>
                {platform === 'instagram' && (t.overrides?.trialReel === 'manual' || t.overrides?.trialReel === 'auto') && (
                  <p className="muted small">
                    <span className="chip">Trial reel</span>{' '}
                    {t.overrides.trialReel === 'manual'
                      ? 'Shown to non-followers first. To show it to your followers, open the reel in Instagram and share it to everyone.'
                      : 'Shown to non-followers first. Instagram shares it with your followers by itself if it does well.'}
                  </p>
                )}
                {own && (
                  <details>
                    <summary>{compared?.state === 'no_link' ? 'Same as the others, link left out' : compared?.state === 'same' ? 'Same as the others' : 'Its own wording'}</summary>
                    <p className="caption small" style={{ marginTop: 6 }}>{say(platform, caption)}</p>
                  </details>
                )}
                {parts && (
                  <details open={t.status === 'awaiting_owner'}>
                    <summary>A thread of {parts.length} parts{posted.length && t.status !== 'published' ? `, ${posted.length} out so far` : ''}</summary>
                    <ol className="stack" style={{ marginTop: 6 }}>
                      {parts.map((p, i) => (
                        <li key={i} className="stack" style={{ gap: 4 }}>
                          <p className="caption small">{p}</p>
                          <div className="row" style={{ gap: 6 }}>
                            <CopyButton text={p} small label={`Copy part ${i + 1}`} />
                            {posted[i]?.permalink && !t.removed_at && <a href={posted[i]!.permalink} rel="noopener noreferrer" target="_blank">Part {i + 1} live <Icon name="external" size={14} /></a>}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
                {match !== null && (
                  <form action={matchOthers.bind(null, workspaceId, postId, post.content_version, [t.id])}>
                    {rewords(t) ? <MatchReworded workspaceId={workspaceId} main={post.base_caption} label="Match the others" note={reapprove} /> : <ConfirmSubmit small label="Match the others" confirmLabel="Yes, match" keepLabel="Keep its own wording"
                      question={match === post.base_caption
                        ? `Replace its own wording with the same words as the main post?${reapprove}`
                        : `Replace its own wording with the main post, link left out? It will say: “${say(platform, match)}”${keepsCreditLinks(platform, match) ? ' The music credit keeps its links, because its license asks for them.' : ''}${reapprove}`} />}
                  </form>
                )}
                {t.status === 'published' && t.removed_at && (
                  <p>Removed from {platformLabel(platform)} <span className="muted">{formatInZone(t.removed_at, tz)}</span></p>
                )}
                {t.status === 'published' && !t.removed_at && (
                  <p>
                    {t.permalink ? <a href={t.permalink} rel="noopener noreferrer" target="_blank">See it live <Icon name="external" size={14} /></a> : 'Posted.'}
                    {t.published_at && <span className="muted"> {formatInZone(t.published_at, tz)}</span>}
                    {t.confirmation === 'owner_marked' && <span className="muted"> · marked by you, not checked by us</span>}
                    {t.confirmation === 'read_back' && <span className="muted"> · posted by Own Your Post and checked live</span>}
                  </p>
                )}
                {t.status === 'published' && (
                  <>
                    {numbers && (
                      <div className="chips">
                        {RESULT_METRICS.filter((m) => numbers.values[m] !== undefined).map((m) => (
                          <span key={m} className="chip" title={numbers.fields[m] ? `From ${numbers.fields[m]}` : undefined}><strong className="num">{numbers.values[m]!.toLocaleString('en-US')}</strong> {measureWords(m, numbers)}</span>
                        ))}
                        <span className="muted">as of {formatInZone(numbers.at, tz, { month: 'short', day: 'numeric' })}, {numbers.source}</span>
                      </div>
                    )}
                    {(() => {
                      const note = autoReadNote(platform, (platform === 'bluesky' || t.social_accounts?.publish_mode === 'auto') && (t.confirmation === 'read_back' || t.confirmation === 'accepted_only'), reads.get(t.id));
                      return note ? <p className="muted">{note}</p> : null;
                    })()}
                    {editor && (
                      <details>
                        <summary>{numbers ? 'Update its numbers' : 'Add its numbers'}</summary>
                        <form action={saveResults.bind(null, workspaceId, postId, t.id)} className="stack" style={{ marginTop: 8 }}>
                          <div className="row">
                            {RESULT_METRICS.map((m) => (
                              <label key={m} style={{ flex: '1 1 84px' }}>
                                {RESULT_LABELS[m]}
                                <input name={m} inputMode="numeric" pattern="[0-9,]*" maxLength={12} defaultValue={numbers?.values[m] ?? ''} autoComplete="off" />
                              </label>
                            ))}
                          </div>
                          <div className="row"><button type="submit" className="sm">Save numbers</button><span className="muted">Read them off the post in {platformLabel(platform)}. Blank boxes are left out.</span></div>
                        </form>
                      </details>
                    )}
                    {mayRemove && !t.removed_at && (() => {
                      const name = `${platformLabel(platform)} ${handleText(platform, t.social_accounts?.handle ?? '')}`;
                      const viaApi = auto && !t.by_hand_at && canDeleteOnPlatform(platform, t.platform_post_id, photos.length);
                      const mark = (
                        <form action={markRemoved.bind(null, workspaceId, postId, t.id)}>
                          <ConfirmSubmit small label="Mark as removed" confirmLabel="Yes, mark it removed" keepLabel="Keep"
                            question={`Mark it as removed from ${name}? Do this after you deleted it there. Nothing is sent to ${platformLabel(platform)}.`} />
                        </form>
                      );
                      return viaApi ? (
                        <details>
                          <summary>Take it down</summary>
                          <div className="stack" style={{ marginTop: 8 }}>
                            <form action={removeFromPlatform.bind(null, workspaceId, postId, t.id)}>
                              <ConfirmSubmit small danger label={`Delete from ${platformLabel(platform)}`} confirmLabel="Yes, delete it there" keepLabel="Keep it up"
                                question={`Delete this post${posted.length > 1 ? `, all ${posted.length} parts of the thread,` : ''} from ${name}? It can’t be undone on ${platformLabel(platform)}. Own Your Post keeps its record here, marked as removed.${platform === 'x' ? ' X may charge Own Your Post about $0.01 for each post it deletes.' : platform === 'telegram' ? ' Telegram only deletes posts sent in the last 48 hours.' : ''}`} />
                            </form>
                            <p className="muted">Already deleted it on {platformLabel(platform)}? Then only record it:</p>
                            {mark}
                          </div>
                        </details>
                      ) : (
                        <details>
                          <summary>Take it down</summary>
                          <div className="stack" style={{ marginTop: 8 }}>
                            <p className="muted">
                              Own Your Post can’t delete this one on {platformLabel(platform)}.{' '}
                              {t.permalink ? <a href={t.permalink} rel="noopener noreferrer" target="_blank">Open on {platformLabel(platform)} to delete it <Icon name="external" size={14} /></a> : `Open ${platformLabel(platform)} to delete it.`}
                              {' '}Then mark it as removed here.
                            </p>
                            {mark}
                          </div>
                        </details>
                      );
                    })()}
                  </>
                )}
                {isInApp(t) && (
                  <p className="muted">
                    Scheduled inside {t.scheduled_in_app}, which posts it at its time. Own Your Post does not remind you about it and
                    cannot see whether it went out. To change it, change it in {t.scheduled_in_app}.
                  </p>
                )}
                {isInApp(t) && editor && !deleted && (
                  <details>
                    <summary>Changed the words in {t.scheduled_in_app}? Update them here</summary>
                    <form action={setInAppWords.bind(null, workspaceId, postId, t.id)} className="stack" style={{ marginTop: 8 }}>
                      <label>
                        The words as they are now in {t.scheduled_in_app}
                        <textarea name="caption" rows={6} maxLength={10000} defaultValue={caption} required />
                      </label>
                      <div className="row">
                        <button type="submit" className="sm">Save the words</button>
                        <span className="muted">Only changes what Own Your Post shows. Nothing is sent.</span>
                      </div>
                    </form>
                  </details>
                )}
                {isInApp(t) && editor && !deleted && (
                  <form action={clearScheduledInApp.bind(null, workspaceId, postId, t.id)}>
                    <ConfirmSubmit small label={`Cancelled in ${t.scheduled_in_app}?`} confirmLabel="Yes, take it off" keepLabel="Keep it"
                      question={`Take it off Own Your Post’s calendar? Do this if you cancelled or deleted it in ${t.scheduled_in_app}. Nothing changes in ${t.scheduled_in_app}.`} />
                  </form>
                )}
                {t.last_error_message && t.status !== 'published' && t.status !== 'cancelled' && (
                  <p className="notice warn">{t.last_error_message} <strong>{t.last_error_action}</strong></p>
                )}
                {t.status === 'failed' && mayRetry && (
                  <form action={retryTarget.bind(null, workspaceId, postId, t.id)}>
                    <div className="row"><button type="submit">Retry now</button></div>
                  </form>
                )}
                {IN_FLIGHT.includes(t.status) && (
                  <p className="muted">Own Your Post is on it. This page shows the live link once the post is confirmed.</p>
                )}
                {/* Before its time (or with no time yet): post it yourself now. On an account Own Your Post posts to
                    itself, both choices show, and choosing this one stops the automatic send. */}
                {/* Approvers can't write posts, so the block below is hidden for them; the Approve row still shows. */}
                {!editor && !deleted && !isInApp(t) && t.status === 'pending_approval' && <div className="stack">{approveRow}</div>}
                {editor && !deleted && !isInApp(t) && (EARLY.has(t.status) || t.status === 'at_risk') && (
                  <div className="stack">
                    {handed && stickyNote}
                    {auto && !handed && t.status === 'scheduled' && <p className="muted">Posts automatically at its time, and the live link shows here. Or post it yourself instead.</p>}
                    {auto && !handed && t.status === 'draft' && <p className="muted">To post it automatically, give it a time (Edit). Or post it yourself now.</p>}
                    {t.status === 'pending_approval' ? (
                      approveRow
                    ) : t.status === 'draft' && !direct ? (
                      <p className="muted">Once it is approved you can post it yourself.</p>
                    ) : (
                      <div className="row">
                        {handOff(undefined, auto && !handed && t.status === 'scheduled')}
                        <span className="muted">{what}{photos.length > 0 ? ` and saves the ${kept}` : ''}.{auto && !handed ? ' Own Your Post then won’t post it.' : ''}</span>
                      </div>
                    )}
                    {resumeForm}
                    {(!auto || handed) && MARK_EARLY.has(t.status) && (
                      <details>
                        <summary>Already posted it?</summary>
                        <form action={markPosted.bind(null, workspaceId, postId, t.id)} className="stack" style={{ marginTop: 8 }}>
                          <label>
                            Paste its link (optional, keeps the proof)
                            <input name="link" type="url" inputMode="url" placeholder="https://" autoComplete="off" />
                          </label>
                          <div className="row"><button type="submit" className="sm"><Icon name="check" size={15} /> Mark as posted</button><span className="muted">Own Your Post then won’t remind you about it.</span></div>
                        </form>
                      </details>
                    )}
                  </div>
                )}
                {t.status === 'awaiting_owner' && editor && (
                  <>
                    {auto && <p className="muted">You chose to post this one yourself, so Own Your Post won’t post it, even if you move it to a new time.</p>}
                    <ol className="plain">
                      <li>{filled ? `Open ${platformLabel(platform)} with the ${words} filled in` : `Copy the ${words} and open ${platformLabel(platform)}`}{photos.length > 0 ? `, add the saved ${kept} (on a computer, drag ${kept === 'video' ? 'it' : 'them'} in from your downloads),` : ''} and press Post.</li>
                      {parts && <li>Reply to that post with part 2, then reply to each new part with the next one, in order, using the copy buttons above.</li>}
                      <li>Come back and mark it as posted.</li>
                    </ol>
                    <div className="row">
                      {handOff(`Open ${platformLabel(platform)}`)}
                      <CopyButton text={first} />
                    </div>
                    <form action={markPosted.bind(null, workspaceId, postId, t.id)} className="stack">
                      <label>
                        Link to the live post (optional, keeps the proof)
                        <input name="link" type="url" inputMode="url" placeholder="https://" autoComplete="off" />
                      </label>
                      <div className="row"><button type="submit"><Icon name="check" /> Mark as posted</button></div>
                    </form>
                    {resumeForm}
                  </>
                )}
                {editor && !deleted && CANCELLABLE.has(t.status) && (
                  <form action={cancelTarget.bind(null, workspaceId, postId, t.id)}>
                    <ConfirmSubmit
                      small label={t.status === 'awaiting_owner' ? 'Skip this account' : 'Cancel for this account'} confirmLabel="Yes, cancel it" keepLabel="Keep it"
                      question="Cancel it for this account? You can put the account back by editing the post, as long as the post hasn’t gone out anywhere."
                    />
                  </form>
                )}
              </section>
            );
          })}
          {!deleted && live.length > 0 && (
            <FollowUpCard workspaceId={workspaceId} postId={postId} tz={tz} mayChange={can(role, 'post.schedule_without_approval')}
              targets={live.map((t) => ({ id: t.id, platform: t.social_accounts?.platform ?? 'x', handle: t.social_accounts?.handle ?? '',
                auto: t.social_accounts?.publish_mode === 'auto' && !t.by_hand_at, status: t.status }))}
              notice={typeof follow_up_notice === 'string' ? follow_up_notice : undefined} problem={typeof follow_up_problem === 'string' ? follow_up_problem : undefined} />
          )}
          {!deleted && (
            <RepliesCard workspaceId={workspaceId} postId={postId} business={workspace.name} role={role} tz={tz}
              notice={typeof replies_notice === 'string' ? replies_notice : undefined} problem={typeof replies_problem === 'string' ? replies_problem : undefined} />
          )}
        </div>
      </div>
    </>
  );
}

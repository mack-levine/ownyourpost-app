import type { Metadata } from 'next';
import Link from 'next/link';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { Icon } from '@/app/ui/icons';
import { Pf, platformLabel } from '@/app/ui/platform';
import { loadBusinesses } from '@/app/ui/shell';
import { Todo } from '@/app/ui/todo';
import { requireWorkspaceAction } from '@/lib/auth';
import {
  addDays, addMonths, dayKey, dayTitle, groupCalendar, isDayKey, matchesFilter, monthDays, monthTitle, onCalendar, pillTone, startOfWeek, weekDays,
  type CalendarPost,
} from '@/lib/calendar';
import { can } from '@/lib/permissions';
import { EDITABLE, formatInZone, isInApp, targetLabel } from '@/lib/status';
import { userClient } from '@/lib/supabase/server';
import { firstMedia } from '@/lib/thumbs';
import { loadTodos } from '@/lib/todo';
import { MediaView } from '@/app/ui/media-view';
import { bulkPosts, restorePost } from './[postId]/actions';
import { PostItYourself } from './[postId]/post-it-yourself';
import { CalendarGrid, type Cell, type Pill } from './calendar-grid';
import { repliesOn } from '@/lib/replies/service';
import { campaignsOf } from '@/lib/replies/store';
import { Filters } from './filters';

export const metadata: Metadata = { title: 'Calendar' };

const PAST_DAYS = 30;
const AHEAD_DAYS = 60;
const DAY = 86_400_000;
const MAX_PILLS = 3;
const DATED_LIMIT = 1000;
const DRAFT_LIMIT = 200;
// Target states "Post it yourself" works from without a new approval (migration 0053).
const HAND_OFF = new Set(['approved', 'scheduled', 'at_risk', 'awaiting_owner']);

const NOTICES: Record<string, (n: string, of: string) => { kind: 'ok' | 'bad'; text: string }> = {
  deleted: () => ({ kind: 'ok', text: 'Post deleted. It is under Recently deleted if you want it back.' }),
  bulk_deleted: (n) => ({ kind: 'ok', text: `${n === '1' ? '1 post' : `${n} posts`} deleted.` }),
  bulk_moved: (n) => ({ kind: 'ok', text: `${n === '1' ? '1 post' : `${n} posts`} moved.` }),
  bulk_partial: (n, of) => ({ kind: 'bad', text: `${n} of ${of} changed. The rest have gone out, are going out, or would land in the past.` }),
  none_picked: () => ({ kind: 'bad', text: 'Tick at least one post first.' }),
  marked: () => ({ kind: 'ok', text: 'Marked as posted.' }),
  cancelled: () => ({ kind: 'ok', text: 'Skipped. It shows as cancelled for that account.' }),
  retrying: () => ({ kind: 'ok', text: 'Trying again now. Check back in a minute or two.' }),
  approved: () => ({ kind: 'ok', text: 'Approved and scheduled.' }),
  time_passed: () => ({ kind: 'bad', text: 'Its time has already passed. Open the post, pick a new time, then schedule it.' }),
  owner_only: () => ({ kind: 'bad', text: 'In this business only the owner approves posts.' }),
  changed: () => ({ kind: 'bad', text: 'That post was edited after this page loaded. Read it again, then decide.' }),
  nothing_waiting: () => ({ kind: 'bad', text: 'Nothing on that post is waiting for approval any more.' }),
  bad_link: () => ({ kind: 'bad', text: 'The link must start with https://. Nothing changed.' }),
  failed: () => ({ kind: 'bad', text: 'That did not go through. Nothing changed. Refresh and try again.' }),
};

type Post = CalendarPost & { campaign: string | null; deleted_at: string | null };
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');

// The business's calendar as a month, a week or a list, with search, filters, drafts and what needs someone.
export default async function CalendarPage({ params, searchParams }: PageProps<'/w/[workspaceId]/posts'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const supabase = await userClient();
  const now = new Date();
  const tz = workspace.timezone;
  const today = dayKey(now, tz);
  const view = (['month', 'week', 'list', 'deleted'] as const).find((v) => v === one(sp.view)) ?? 'month';
  const day = isDayKey(one(sp.d)) ? one(sp.d) : today;
  const showCancelled = sp.cancelled === '1';
  const filter = { platform: one(sp.platform), status: one(sp.status), label: one(sp.label), q: one(sp.q).trim().slice(0, 80) };
  const filtering = !!(filter.platform || filter.status || filter.label || filter.q);

  const shown = view === 'month' ? monthDays(day) : view === 'week' ? weekDays(day) : [];
  const since = shown.length ? new Date(new Date(`${shown[0]}T00:00:00Z`).getTime() - 2 * DAY) : new Date(now.getTime() - PAST_DAYS * DAY);
  const until = shown.length ? new Date(new Date(`${shown.at(-1)}T00:00:00Z`).getTime() + 3 * DAY) : new Date(now.getTime() + AHEAD_DAYS * DAY);
  const select = 'id, base_caption, status, scheduled_at, campaign, deleted_at, post_targets(id, status, scheduled_in_app, by_hand_at, overrides, social_accounts(platform, handle)), post_media(position, media_assets(r2_key, mime))';

  const [{ data: dated, error }, { data: undated, error: undatedError }, { data: gone }, { data: accounts }, { data: labelRows }, { businesses }] = await Promise.all([
    supabase.from('posts').select(select).eq('workspace_id', workspaceId).is('deleted_at', null)
      .gte('scheduled_at', since.toISOString()).lte('scheduled_at', until.toISOString()).order('scheduled_at', { ascending: true }).limit(DATED_LIMIT),
    supabase.from('posts').select(select).eq('workspace_id', workspaceId).is('deleted_at', null).is('scheduled_at', null)
      .order('created_at', { ascending: false }).limit(DRAFT_LIMIT),
    supabase.from('posts').select(select).eq('workspace_id', workspaceId).not('deleted_at', 'is', null).order('deleted_at', { ascending: false }).limit(50),
    supabase.from('social_accounts').select('platform').eq('workspace_id', workspaceId).is('removed_at', null),
    supabase.from('posts').select('campaign').eq('workspace_id', workspaceId).is('deleted_at', null).not('campaign', 'is', null).limit(500),
    loadBusinesses(),
  ]);
  const todoList = await loadTodos(businesses, workspaceId);
  // Own Your Replies: destinations with an offer that hasn't ended get a small mark.
  const offerTargets = new Set(repliesOn(workspaceId) ? (await campaignsOf(workspaceId, { limit: 200 })).filter((c) => c.status !== 'archived').map((c) => c.target_id) : []);
  const hasOffer = (p: Post) => p.post_targets.some((t) => offerTargets.has(t.id));
  const todos = todoList.items;

  const editor = can(role, 'post.draft');
  const all = ([...(dated ?? []), ...(undated ?? [])] as unknown as Post[]).filter((p) => matchesFilter(p, filter));
  const thumbs = await firstMedia(view === 'deleted' ? [] : all);
  const deleted = (gone ?? []) as unknown as Post[];
  const platforms = [...new Set((accounts ?? []).map((a) => a.platform as string))].map((key) => ({ key, label: platformLabel(key) }));
  const labels = [...new Set((labelRows ?? []).map((r) => r.campaign as string))].sort();
  const base = `/w/${workspaceId}/posts`;

  // Links keep the filters; `over` changes or removes one thing.
  const href = (over: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const state: Record<string, string> = { view, d: day === today ? '' : day, platform: filter.platform, status: filter.status, label: filter.label, q: filter.q };
    for (const [k, v] of Object.entries({ ...state, ...over })) if (v) q.set(k, v);
    if (q.get('view') === 'month') q.delete('view');
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };
  const filterQuery = new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString();

  const pill = (p: Post): Pill => ({ ...basePill(p), thumb: thumbs.get(p.id), offer: hasOffer(p) });
  const basePill = (p: Post): Pill => {
    const live = p.post_targets.filter((t) => t.status !== 'cancelled');
    const inApp = p.post_targets.filter(isInApp);
    const states = [...new Set([...live, ...inApp].map((t) => targetLabel(t).text))];
    return {
      id: p.id, time: p.scheduled_at ? formatInZone(p.scheduled_at, tz, { hour: 'numeric', minute: '2-digit' }).replace(' ', ' ').toLowerCase() : '',
      caption: p.base_caption, tone: pillTone(p.post_targets),
      platforms: (live.length || inApp.length ? live : p.post_targets).flatMap((t) => (t.social_accounts ? [t.social_accounts.platform] : [])),
      inApp: inApp.flatMap((t) => (t.social_accounts ? [t.social_accounts.platform] : [])),
      movable: live.length > 0 && inApp.length === 0 && live.every((t) => EDITABLE.has(t.status)), state: states.join(', ') || 'Cancelled',
    };
  };

  let cells: Cell[] = [];
  if (shown.length) {
    const byDay = new Map<string, Post[]>();
    for (const p of all) {
      if (!p.scheduled_at || (!onCalendar(p) && !showCancelled)) continue;
      const k = dayKey(p.scheduled_at, tz);
      byDay.set(k, [...(byDay.get(k) ?? []), p]);
    }
    const month = day.slice(0, 7);
    cells = shown.map((key) => {
      const posts = byDay.get(key) ?? [];
      const cap = view === 'month' ? MAX_PILLS : 50;
      return {
        key, day: Number(key.slice(8)), title: dayTitle(key, view === 'week' ? { weekday: 'short', month: 'short', day: 'numeric' } : undefined),
        out: view === 'month' && key.slice(0, 7) !== month, today: key === today, past: key < today,
        posts: posts.slice(0, cap).map(pill), more: Math.max(0, posts.length - cap),
      };
    });
  }

  const g = groupCalendar(all, tz, now, { canApprove: can(role, 'post.approve'), showCancelled });
  const drafts = all.filter((p) => !p.scheduled_at && p.status !== 'cancelled');
  const cancelledHidden = all.filter((p) => !onCalendar(p)).length;
  const title = view === 'month' ? monthTitle(day) : view === 'week'
    ? `${dayTitle(startOfWeek(day), { month: 'short', day: 'numeric' })} to ${dayTitle(addDays(startOfWeek(day), 6), { month: 'short', day: 'numeric', year: 'numeric' })}`
    : view === 'deleted' ? 'Recently deleted' : 'All posts';
  const step = (n: number) => (view === 'month' ? addMonths(day, n) : addDays(day, n * 7));
  const noticeKey = one(sp.notice);
  const n = NOTICES[noticeKey]?.(one(sp.n), one(sp.of));
  const nowMs = now.getTime();

  // Accounts whose post can go out by hand from the list: approved or on the schedule, or a draft for someone
  // who schedules without approval (hand_off_target re-checks, including the owner-approval hold).
  const handsOff = (t: Post['post_targets'][number]) => !!t.social_accounts && !isInApp(t)
    && (HAND_OFF.has(t.status) || (t.status === 'draft' && (role === 'owner' || role === 'admin')));
  const row = (p: Post, withDay = false, pick = false) => {
    const photos = p.post_media?.length ?? 0;
    const live = p.post_targets.filter((t) => t.status !== 'cancelled' || isInApp(t));
    const when = !p.scheduled_at ? 'No time' : formatInZone(p.scheduled_at, tz, withDay ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { timeStyle: 'short' });
    const states = [...new Map((live.length ? live : p.post_targets).map((t) => [targetLabel(t).text, targetLabel(t)])).values()];
    return (
      <li key={p.id} className="post-row">
        {pick && <input type="checkbox" name="post" value={p.id} aria-label={`Select the post: ${p.base_caption.slice(0, 60)}`} />}
        <Link href={`${base}/${p.id}`}>
          <span className="post-line">
            <span className="time" style={withDay ? { width: 118 } : undefined}>{when}</span>
            <span className="pfs">{(live.length ? live : p.post_targets).map((t) => t.social_accounts && <span key={t.id} className={isInApp(t) ? 'pf-inapp' : undefined}><Pf platform={t.social_accounts.platform} /></span>)}</span>
            {thumbs.get(p.id) && <span className="row-thumb"><MediaView src={thumbs.get(p.id)!.url} video={thumbs.get(p.id)!.video} alt="" /></span>}
            <span className="clip clamp" style={{ flex: '1 1 auto' }}>{p.base_caption}</span>
            <span className="chips">
              {p.campaign && <span className="chip">{p.campaign}</span>}
              {hasOffer(p) && <span className="chip blue" title="Has a comment-to-email offer">Offer</span>}
              {photos > 0 && <span className="chip grey"><Icon name="image" size={13} />{photos}</span>}
              {states.map((s) => <span key={s.text} className={`chip ${s.tone}`}>{s.text}</span>)}
            </span>
          </span>
        </Link>
        {editor && p.post_targets.some(handsOff) && (
          <span className="stack" style={{ gap: 6, flex: 'none' }}>
            {p.post_targets.filter(handsOff).map((t) => (
              <PostItYourself key={t.id} small secondary workspaceId={workspaceId} postId={p.id} targetId={t.id} caption={t.overrides?.caption ?? p.base_caption}
                platform={platformLabel(t.social_accounts!.platform)} label={`Post on ${platformLabel(t.social_accounts!.platform)} yourself`} />
            ))}
          </span>
        )}
      </li>
    );
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Calendar</h1>
          <p className="sub">Times in {tz.replace(/_/g, ' ')}</p>
        </div>
        {editor && <Link className="button" href={`${base}/new`}><Icon name="plus" /> New post</Link>}
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {(error || undatedError) && <p className="notice bad" role="alert">We could not load the calendar. Refresh to try again.</p>}
      {todoList.failed && <p className="notice bad" role="alert">We could not load what needs you. Refresh to try again.</p>}
      {(dated ?? []).length >= DATED_LIMIT && <p className="notice warn" role="status">This stretch of the calendar holds more than {DATED_LIMIT.toLocaleString('en-US')} posts, so some are not shown. Pick a shorter view or a filter.</p>}
      {(undated ?? []).length >= DRAFT_LIMIT && <p className="notice warn" role="status">Only the newest {DRAFT_LIMIT} drafts are shown.</p>}

      {todos.length > 0 && view !== 'deleted' && (
        <section className="card needs-card" aria-labelledby="needs-title">
          <details open={todos.length <= 3}>
            <summary id="needs-title"><span className="needs-n">{todos.length}</span>{todos.length === 1 ? 'post needs you' : 'posts need you'}<span className="needs-toggle" aria-hidden="true" /></summary>
            <ul className="todos" style={{ marginTop: 10 }}>
              {todos.map((t) => <Todo key={t.targetId} item={t} back={href({})} showBusiness={false} now={nowMs} />)}
            </ul>
          </details>
        </section>
      )}

      <div className="toolbar" style={{ justifyContent: 'space-between' }}>
        <div className="row">
          {(view === 'month' || view === 'week') && (
            <>
              <Link className="button secondary icon" href={href({ d: step(-1) })} aria-label={view === 'month' ? 'Previous month' : 'Previous week'}><Icon name="left" /></Link>
              <Link className="button secondary" href={href({ d: null })}>Today</Link>
              <Link className="button secondary icon" href={href({ d: step(1) })} aria-label={view === 'month' ? 'Next month' : 'Next week'}><Icon name="right" /></Link>
            </>
          )}
          <h2 style={{ fontSize: 18, marginLeft: 4 }}>{title}</h2>
        </div>
        <nav className="seg" aria-label="Calendar view">
          <Link href={href({ view: 'month' })} aria-current={view === 'month' ? 'true' : undefined}><Icon name="grid" size={15} /> Month</Link>
          <Link href={href({ view: 'week' })} aria-current={view === 'week' ? 'true' : undefined}><Icon name="columns" size={15} /> Week</Link>
          <Link href={href({ view: 'list' })} aria-current={view === 'list' ? 'true' : undefined}><Icon name="list" size={15} /> List</Link>
        </nav>
      </div>

      {view !== 'deleted' && (
        <div className="row spread">
          <Filters action={base} view={view} day={day === today ? '' : day} platforms={platforms} labels={labels} value={filter} />
          {filtering && <Link href={href({ platform: null, status: null, label: null, q: null })} className="small">Clear filters</Link>}
        </div>
      )}

      {(view === 'month' || view === 'week') && (
        <CalendarGrid workspaceId={workspaceId} view={view} cells={cells} canEdit={editor} weekQuery={filterQuery} />
      )}
      {view === 'month' && <p className="muted">On a computer, drag a post to another day to move it. It keeps its time.</p>}
      {(view === 'month' || view === 'week') && <p className="muted cal-key"><span className="cal-pill inapp" aria-hidden="true">7:00pm</span> Dashed and faded: scheduled inside the platform’s own app, which posts it. Own Your Post shows it so the plan is complete, but does not send it or remind you.</p>}

      {view === 'list' && (
        <form action={bulkPosts.bind(null, workspaceId)} className="stack" style={{ gap: 16 }}>
          <input type="hidden" name="back" value={href({})} />
          {!g.upcoming.length && !g.needsYou.length && (
            <section className="card"><div className="empty">
              <strong>{filtering ? 'No posts match' : 'Nothing coming up'}</strong>
              <span>{filtering ? 'Try fewer filters.' : `No posts are scheduled in the next ${AHEAD_DAYS} days.`}</span>
            </div></section>
          )}
          {g.needsYou.length > 0 && (
            <section className="card"><h2>Needs someone</h2><ul className="list">{g.needsYou.map((p) => row(p as Post, true, editor))}</ul></section>
          )}
          {g.upcoming.map((d) => (
            <section key={d.key} className="card">
              <div className="day-head"><h2>{d.label}</h2><span className="muted">{d.posts.length === 1 ? '1 post' : `${d.posts.length} posts`}</span></div>
              <ul className="list">{d.posts.map((p) => row(p as Post, false, editor))}</ul>
            </section>
          ))}
          {g.earlier.length > 0 && (
            <section className="card">
              <details>
                <summary>Earlier, last {PAST_DAYS} days ({g.earlier.reduce((sum, d) => sum + d.posts.length, 0)})</summary>
                <div className="stack" style={{ marginTop: 10 }}>
                  {g.earlier.map((d) => (
                    <div key={d.key} className="stack" style={{ gap: 6 }}>
                      <h3 className="muted">{d.label}</h3>
                      <ul className="list">{d.posts.map((p) => row(p as Post))}</ul>
                    </div>
                  ))}
                </div>
              </details>
            </section>
          )}
          {editor && (
            <div className="bulkbar" role="region" aria-label="Change the ticked posts">
              <strong>With the ticked posts:</strong>
              <label className="sr" htmlFor="bulk-date">Move to this day</label>
              <input id="bulk-date" type="date" name="date" min={today} defaultValue={addDays(today, 1)} />
              <button type="submit" name="intent" value="move" className="secondary sm">Move to that day</button>
              <ConfirmSubmit small danger name="intent" value="delete" label="Delete" confirmLabel="Yes, delete them" keepLabel="Keep" question="Delete the ticked posts?" />
            </div>
          )}
        </form>
      )}

      {view === 'deleted' && (
        <section className="card">
          {deleted.length === 0 ? <div className="empty"><strong>Nothing here</strong><span>Deleted posts show up here.</span></div> : (
            <ul className="list">
              {deleted.map((p) => (
                <li key={p.id} className="item">
                  <span className="clip clamp grow">{p.base_caption}</span>
                  <span className="row">
                    <span className="muted">{p.scheduled_at ? formatInZone(p.scheduled_at, tz) : 'No time'}</span>
                    {editor && <form action={restorePost.bind(null, workspaceId, p.id)} style={{ margin: 0 }}><button type="submit" className="secondary sm"><Icon name="undo" size={15} /> Restore</button></form>}
                    {editor && <Link className="button secondary sm" href={`${base}/new?from=${p.id}`}>Use as a new post</Link>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">A restored post goes back where it was, with its words, photos and accounts: on the calendar at its time, or in drafts if that time has passed.</p>
        </section>
      )}

      {view !== 'deleted' && view !== 'list' && drafts.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Drafts</h2><span className="muted">No time set. Open one to schedule it.</span></div>
          <ul className="list">{drafts.map((p) => row(p))}</ul>
        </section>
      )}
      {view === 'list' && drafts.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Drafts</h2><span className="muted">No time set. Open one to schedule it.</span></div>
          <ul className="list">{drafts.map((p) => row(p))}</ul>
        </section>
      )}

      <div className="row small">
        {showCancelled
          ? <Link href={href({})}>Hide cancelled posts</Link>
          : cancelledHidden > 0 && view !== 'deleted' && <Link href={`${href({})}${href({}).includes('?') ? '&' : '?'}cancelled=1`}>Show {cancelledHidden} cancelled</Link>}
        {view === 'deleted'
          ? <Link href={base}>Back to the calendar</Link>
          : deleted.length > 0 && <Link href={`${base}?view=deleted`}>Recently deleted ({deleted.length})</Link>}
      </div>
    </>
  );
}

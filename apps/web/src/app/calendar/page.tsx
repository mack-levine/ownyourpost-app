import type { Metadata } from 'next';
import Link from 'next/link';
import { addDays, addMonths, dayKey, dayTitle, isDayKey, monthDays, monthTitle, onCalendar, pillTone, startOfWeek, weekDays } from '@/lib/calendar';
import { can } from '@/lib/permissions';
import { EDITABLE, formatInZone, isInApp, targetLabel } from '@/lib/status';
import { userClient } from '@/lib/supabase/server';
import { firstMedia } from '@/lib/thumbs';
import { Icon } from '../ui/icons';
import { AppShell, loadBusinesses } from '../ui/shell';
import { CalendarGrid, type Cell, type Pill } from '../w/[workspaceId]/posts/calendar-grid';

export const metadata: Metadata = { title: 'All calendars' };
export const dynamic = 'force-dynamic';

const DAY = 86_400_000;
const MAX_PILLS = 4;
const LIMIT = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Post {
  id: string; workspace_id: string; base_caption: string; status: string; scheduled_at: string;
  post_targets: { id: string; status: string; scheduled_in_app: string | null; by_hand_at: string | null; social_accounts: { platform: string } | null }[];
  post_media?: { position: number; media_assets: { r2_key: string; mime: string } | null }[];
}
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');

// Every business on one calendar, each post marked with its business's color. Tick a business off to hide it.
export default async function AllCalendarsPage({ searchParams }: PageProps<'/calendar'>) {
  const sp = await searchParams;
  const { businesses } = await loadBusinesses();
  const supabase = await userClient();
  const now = new Date();
  const byId = new Map(businesses.map((b) => [b.id, b]));
  const tz = businesses[0]?.timezone ?? 'America/New_York';
  const today = dayKey(now, tz);
  const view = one(sp.view) === 'week' ? 'week' : 'month';
  const day = isDayKey(one(sp.d)) ? one(sp.d) : today;
  const only = one(sp.only).split(',').filter((id) => UUID.test(id) && byId.has(id));
  const shownIds = new Set(only.length ? only : businesses.map((b) => b.id));

  const shown = view === 'month' ? monthDays(day) : weekDays(day);
  const since = new Date(new Date(`${shown[0]}T00:00:00Z`).getTime() - 2 * DAY);
  const until = new Date(new Date(`${shown.at(-1)}T00:00:00Z`).getTime() + 3 * DAY);
  // Row-level security limits this to the businesses this person belongs to.
  const { data, error } = await supabase.from('posts')
    .select('id, workspace_id, base_caption, status, scheduled_at, post_targets(id, status, scheduled_in_app, by_hand_at, social_accounts(platform)), post_media(position, media_assets(r2_key, mime))')
    .in('workspace_id', [...shownIds]).is('deleted_at', null).gte('scheduled_at', since.toISOString()).lte('scheduled_at', until.toISOString())
    .order('scheduled_at', { ascending: true }).limit(LIMIT);

  const byDay = new Map<string, Post[]>();
  for (const p of (data ?? []) as unknown as Post[]) {
    const b = byId.get(p.workspace_id);
    if (!b || !shownIds.has(b.id) || !onCalendar(p)) continue;
    const k = dayKey(p.scheduled_at, b.timezone);
    byDay.set(k, [...(byDay.get(k) ?? []), p]);
  }
  const thumbs = await firstMedia([...byDay.values()].flat());
  const pill = (p: Post): Pill => ({ ...basePill(p), thumb: thumbs.get(p.id) });
  const basePill = (p: Post): Pill => {
    const b = byId.get(p.workspace_id)!;
    const live = p.post_targets.filter((t) => t.status !== 'cancelled');
    const inApp = p.post_targets.filter(isInApp);
    return {
      id: p.id, workspaceId: b.id, color: b.color, business: b.name,
      time: formatInZone(p.scheduled_at, b.timezone, { hour: 'numeric', minute: '2-digit' }).replace(' ', ' ').toLowerCase(),
      caption: p.base_caption, tone: pillTone(p.post_targets),
      platforms: live.flatMap((t) => (t.social_accounts ? [t.social_accounts.platform] : [])),
      inApp: inApp.flatMap((t) => (t.social_accounts ? [t.social_accounts.platform] : [])),
      movable: can(b.role, 'post.draft') && live.length > 0 && inApp.length === 0 && live.every((t) => EDITABLE.has(t.status)),
      state: [...new Set([...live, ...inApp].map((t) => targetLabel(t).text))].join(', ') || 'Cancelled',
    };
  };
  const month = day.slice(0, 7);
  const cap = view === 'month' ? MAX_PILLS : 60;
  const cells: Cell[] = shown.map((key) => {
    const posts = byDay.get(key) ?? [];
    return {
      key, day: Number(key.slice(8)), title: dayTitle(key, view === 'week' ? { weekday: 'short', month: 'short', day: 'numeric' } : undefined),
      out: view === 'month' && key.slice(0, 7) !== month, today: key === today, past: key < today,
      posts: posts.slice(0, cap).map(pill), more: Math.max(0, posts.length - cap),
    };
  });

  const href = (over: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const state: Record<string, string> = { view: view === 'week' ? 'week' : '', d: day === today ? '' : day, only: only.join(',') };
    for (const [k, v] of Object.entries({ ...state, ...over })) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `/calendar?${s}` : '/calendar';
  };
  const toggle = (id: string) => {
    const next = new Set(shownIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    return href({ only: next.size === businesses.length || next.size === 0 ? null : [...next].join(',') });
  };
  const step = (n: number) => (view === 'month' ? addMonths(day, n) : addDays(day, n * 7));
  const title = view === 'month' ? monthTitle(day)
    : `${dayTitle(startOfWeek(day), { month: 'short', day: 'numeric' })} to ${dayTitle(addDays(startOfWeek(day), 6), { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const total = cells.reduce((n, c) => n + c.posts.length + c.more, 0);

  return (
    <AppShell>
      <div className="page-head">
        <div>
          <h1>All calendars</h1>
          <p className="sub">Every business on one calendar. Each post shows at its own business’s local time.</p>
        </div>
      </div>
      {error && <p className="notice bad" role="alert">We could not load the calendar. Refresh to try again.</p>}
      {(data ?? []).length >= LIMIT && <p className="notice warn" role="status">This stretch holds more than {LIMIT.toLocaleString('en-US')} posts, so some are not shown. Switch to the week, or hide a business.</p>}

      <div className="toolbar" style={{ justifyContent: 'space-between' }}>
        <div className="row">
          <Link className="button secondary icon" href={href({ d: step(-1) })} aria-label={view === 'month' ? 'Previous month' : 'Previous week'}><Icon name="left" /></Link>
          <Link className="button secondary" href={href({ d: null })}>Today</Link>
          <Link className="button secondary icon" href={href({ d: step(1) })} aria-label={view === 'month' ? 'Next month' : 'Next week'}><Icon name="right" /></Link>
          <h2 style={{ fontSize: 18, marginLeft: 4 }}>{title}</h2>
          <span className="muted">{total === 1 ? '1 post' : `${total} posts`}</span>
        </div>
        <nav className="seg" aria-label="Calendar view">
          <Link href={href({ view: null })} aria-current={view === 'month' ? 'true' : undefined}><Icon name="grid" size={15} /> Month</Link>
          <Link href={href({ view: 'week' })} aria-current={view === 'week' ? 'true' : undefined}><Icon name="columns" size={15} /> Week</Link>
        </nav>
      </div>

      <nav className="chips" aria-label="Businesses shown">
        {businesses.map((b) => (
          <Link key={b.id} href={toggle(b.id)} className={`chip ${shownIds.has(b.id) ? '' : 'grey'}`} aria-pressed={shownIds.has(b.id)}
            style={{ padding: '6px 12px', fontSize: 13, textDecoration: shownIds.has(b.id) ? 'none' : 'line-through' }}>
            <span className="dot" style={{ ['--biz' as string]: shownIds.has(b.id) ? b.color : 'var(--field)' }} />{b.name}
          </Link>
        ))}
      </nav>

      {businesses.length === 0 ? (
        <section className="card"><div className="empty"><strong>No businesses yet</strong><Link className="button" href="/onboarding">Add a business</Link></div></section>
      ) : (
        <CalendarGrid view={view} cells={cells} canEdit weekQuery={only.length ? `only=${only.join(',')}` : ''} allHref="/calendar" />
      )}
      <p className="muted">On a computer, drag a post to another day to move it. It keeps its time. To write a post, open a business’s own calendar.</p>
      <p className="muted cal-key"><span className="cal-pill inapp" aria-hidden="true">7:00pm</span> Dashed and faded: scheduled inside the platform’s own app, which posts it. Own Your Post shows it so the plan is complete, but does not send it or remind you.</p>
    </AppShell>
  );
}

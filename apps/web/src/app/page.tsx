import type { Metadata } from 'next';
import Link from 'next/link';
import { notWebSignIn } from '@/lib/app-token';
import { dayKey, dayLabel } from '@/lib/calendar';
import { practiceMode } from '@/lib/dev/fixture-client';
import { can, ROLE_LABELS } from '@/lib/permissions';
import { STALE_HOURS, formatInZone, isInApp, labelFor } from '@/lib/status';
import { userClient } from '@/lib/supabase/server';
import { firstMedia } from '@/lib/thumbs';
import { TODO_LIMIT, loadTodos } from '@/lib/todo';
import { MediaView } from './ui/media-view';
import { ConfirmSubmit } from './confirm-submit';
import { skipOldReminders } from './home-actions';
import { AlertsToggle } from './alerts-toggle';
import { Icon } from './ui/icons';
import { Pf } from './ui/platform';
import { LinkAccountsButton } from './ui/platform-grid';
import { AppShell, loadBusinesses } from './ui/shell';
import { Todo } from './ui/todo';
import { brand } from '@/lib/brand';
import { Marketing, marketingMetadata } from './marketing';
import { appOrigin } from '@/lib/platform-apps';

export const dynamic = 'force-dynamic';

async function signedIn(): Promise<boolean> {
  if (practiceMode()) return true;
  try {
    const supabase = await userClient();
    const { data } = await supabase.auth.getUser();
    // A token issued to an OAuth app is not a web sign-in (lib/app-token.ts): show the marketing page.
    return Boolean(data.user) && !notWebSignIn((await supabase.auth.getSession()).data.session?.access_token);
  } catch {
    return false;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  if (await signedIn()) return {};
  const { name, origin } = brand();
  return marketingMetadata(name, await appOrigin().catch(() => origin));
}

const DAY = 86_400_000;
const AGENDA_LIMIT = 500;
const SENT_LIMIT = 5000;
const DRAFT_LIMIT = 2000;
/** To-dos shown before "Show more", so the page opens on a short list instead of a wall. */
const TODOS_SHOWN = 5;

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  connect_expired: { kind: 'bad', text: 'That sign-in took too long or was started somewhere else, so nothing changed. Open the business, go to Accounts and try again.' },
  marked: { kind: 'ok', text: 'Marked as posted.' },
  cancelled: { kind: 'ok', text: 'Skipped. It shows as cancelled for that account.' },
  retrying: { kind: 'ok', text: 'Trying again now. Check back in a minute or two.' },
  approved: { kind: 'ok', text: 'Approved and scheduled.' },
  skipped_old: { kind: 'ok', text: 'Skipped the old reminders. They show as cancelled.' },
  time_passed: { kind: 'bad', text: 'Its time has already passed. Open the post, pick a new time, then schedule it.' },
  owner_only: { kind: 'bad', text: 'In that business only the owner approves posts.' },
  changed: { kind: 'bad', text: 'That post was edited after this page loaded. Read it again, then decide.' },
  nothing_waiting: { kind: 'bad', text: 'Nothing on that post is waiting for approval any more.' },
  bad_link: { kind: 'bad', text: 'The link must start with https://. Nothing changed.' },
  owner_only_retry: { kind: 'bad', text: 'In that business only the owner sends a post out again.' },
  failed: { kind: 'bad', text: 'That did not go through, probably because the post changed meanwhile. Nothing else changed.' },
};

interface AgendaPost {
  id: string; workspace_id: string; base_caption: string; scheduled_at: string;
  post_targets: { id: string; status: string; scheduled_in_app: string | null; social_accounts: { platform: string } | null }[];
  post_media?: { position: number; media_assets: { r2_key: string; mime: string } | null }[];
}

export default async function Home(props: PageProps<'/'>) {
  if (!(await signedIn())) return <Marketing />;
  return <ControlRoom {...props} />;
}

// The control room: what needs someone now, what goes out this week, and every business at a glance.
async function ControlRoom({ searchParams }: PageProps<'/'>) {
  const { notice } = await searchParams;
  const { businesses, failed: businessesFailed } = await loadBusinesses();
  const supabase = await userClient();
  const now = new Date();
  const tz = businesses[0]?.timezone ?? 'America/New_York';
  const [todoList, { data: coming, error }, { data: sent, error: sentError }, { data: accounts, error: accountsError }, { data: drafts, error: draftsError }] = await Promise.all([
    loadTodos(businesses),
    supabase.from('posts')
      .select('id, workspace_id, base_caption, scheduled_at, post_targets(id, status, scheduled_in_app, social_accounts(platform)), post_media(position, media_assets(r2_key, mime))')
      .is('deleted_at', null).gte('scheduled_at', new Date(now.getTime() - DAY).toISOString()).lte('scheduled_at', new Date(now.getTime() + 8 * DAY).toISOString())
      .order('scheduled_at', { ascending: true }).limit(AGENDA_LIMIT),
    supabase.from('post_targets').select('id, published_at').eq('status', 'published').gte('published_at', new Date(now.getTime() - 7 * DAY).toISOString()).limit(SENT_LIMIT),
    supabase.from('social_accounts').select('id, workspace_id, platform, publish_mode, status').is('removed_at', null).limit(2000),
    supabase.from('posts').select('id, workspace_id').is('scheduled_at', null).is('deleted_at', null).eq('status', 'draft').limit(DRAFT_LIMIT),
  ]);

  const todos = todoList.items;
  const byId = new Map(businesses.map((b) => [b.id, b]));
  const today = dayKey(now, tz);
  const upcoming = ((coming ?? []) as unknown as AgendaPost[]).filter((p) => byId.has(p.workspace_id)
    && dayKey(p.scheduled_at, byId.get(p.workspace_id)!.timezone) >= today
    && p.post_targets.some((t) => ['scheduled', 'approved', 'pending_approval'].includes(t.status) || isInApp(t)));
  const thumbs = await firstMedia(upcoming);
  // Photos or videos waiting to be put on scheduled posts (migration 0029), per business.
  const { data: proposalRows } = await supabase.from('media_proposals').select('workspace_id, asset_id').limit(1000);
  const waitingMedia = businesses.map((b) => ({ b, n: new Set((proposalRows ?? []).filter((r) => r.workspace_id === b.id).map((r) => r.asset_id)).size })).filter((x) => x.n > 0);
  const days = new Map<string, { label: string; posts: AgendaPost[] }>();
  for (const p of upcoming) {
    const zone = byId.get(p.workspace_id)!.timezone;
    const key = dayKey(p.scheduled_at, zone);
    const d = days.get(key) ?? { label: dayLabel(p.scheduled_at, zone, now), posts: [] };
    d.posts.push(p);
    days.set(key, d);
  }
  const todayCount = days.get(today)?.posts.length ?? 0;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const failed = todos.filter((t) => t.status === 'failed').length;
  const n = typeof notice === 'string' ? NOTICES[notice] : undefined;
  const nowMs = now.getTime();
  const stale = todos.filter((t) => t.status === 'awaiting_owner' && t.mayPost && t.scheduledAt && nowMs - new Date(t.scheduledAt).getTime() > STALE_HOURS * 3_600_000).length;

  return (
    <AppShell>
      <div className="page-head">
        <div>
          <h1>{greeting}</h1>
          <p className="sub">
            {formatInZone(now.toISOString(), tz, { weekday: 'long', month: 'long', day: 'numeric' })}
            {businesses.length > 0 && ` · ${businesses.length === 1 ? '1 business' : `${businesses.length} businesses`}`}
          </p>
        </div>
        {businesses.length > 0 && <LinkAccountsButton />}
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {(error || sentError || accountsError || draftsError) && <p className="notice bad" role="alert">We could not load everything on this page, so some counts may be short. Refresh to try again.</p>}

      {waitingMedia.map(({ b, n }) => (
        <p key={b.id} className="notice info" role="status">
          {n === 1 ? '1 video or photo is' : `${n} videos or photos are`} ready to show on {b.name}’s scheduled posts.{' '}
          <Link href={`/w/${b.id}/media#proposals-title`}>Open the Library to put {n === 1 ? 'it' : 'them'} on</Link>
        </p>
      ))}
      {todoList.failed && <p className="notice bad" role="alert">We could not load what needs you. Refresh to try again.</p>}
      {todoList.cutShort && <p className="notice warn" role="status">More than {TODO_LIMIT.toLocaleString('en-US')} things are waiting, so this list shows the oldest ones first.</p>}
      {(coming ?? []).length >= AGENDA_LIMIT && <p className="notice warn" role="status">The next seven days hold more posts than this page shows. Open a business’s calendar to see them all.</p>}
      {businesses.length === 0 && businessesFailed ? null : businesses.length === 0 ? (
        <section className="card">
          <div className="empty">
            <strong>Add your first business</strong>
            <span>Each business gets its own accounts, calendar and rules.</span>
            <Link className="button" href="/onboarding"><Icon name="plus" /> Add a business</Link>
          </div>
        </section>
      ) : (
        <>
          <div className="tiles">
            <a className={`tile ${failed ? 'bad' : todos.length ? 'warn' : ''}`} href="#needs">
              <span className="n">{todos.length}</span><span className="l">{todos.length === 1 ? 'needs you' : 'need you'}</span>
            </a>
            <a className="tile" href="#week"><span className="n">{todayCount}</span><span className="l">still to go out today</span></a>
            <a className="tile" href="#week"><span className="n">{upcoming.length}</span><span className="l">scheduled, next 7 days</span></a>
            <div className="tile"><span className="n">{(sent?.length ?? 0).toLocaleString('en-US')}{(sent?.length ?? 0) >= SENT_LIMIT ? '+' : ''}</span><span className="l">went out, last 7 days</span></div>
          </div>

          <div className="grid-2">
            <div className="stack" style={{ gap: 20 }}>
              <section className="card" id="needs" aria-labelledby="needs-title">
                <div className="card-head">
                  <h2 id="needs-title">Needs you</h2>
                  {todos.length > 0 && <span className="muted">Finish each one right here</span>}
                </div>
                {todos.length === 0 ? (
                  <div className="empty"><Icon name="check" size={28} /><strong>All caught up</strong><span>Nothing is waiting on you in any business.</span></div>
                ) : (
                  <>
                    <ul className="todos">{todos.slice(0, TODOS_SHOWN).map((t) => <Todo key={t.targetId} item={t} back="/" showBusiness={businesses.length > 1} now={nowMs} />)}</ul>
                    {todos.length > TODOS_SHOWN && (
                      <details className="more-todos">
                        <summary>Show {todos.length - TODOS_SHOWN} more</summary>
                        <ul className="todos">{todos.slice(TODOS_SHOWN).map((t) => <Todo key={t.targetId} item={t} back="/" showBusiness={businesses.length > 1} now={nowMs} />)}</ul>
                      </details>
                    )}
                  </>
                )}
                {stale > 1 && (
                  <form action={skipOldReminders}>
                    <ConfirmSubmit small label={`Skip the ${stale} reminders more than 2 days late`} confirmLabel="Yes, skip them" keepLabel="Keep them"
                      question={`Skip ${stale} old reminders? Each shows as cancelled for its account. Posts you already made by hand are not touched on the platform.`} />
                  </form>
                )}
              </section>

              <section className="card" id="week" aria-labelledby="week-title">
                <div className="card-head">
                  <h2 id="week-title">Going out, next 7 days</h2>
                  {businesses.length > 1 && <Link href="/calendar" className="small">See the whole month</Link>}
                </div>
                {days.size === 0 ? (
                  <div className="empty"><strong>Nothing scheduled this week</strong><span>Write a post and pick a time.</span></div>
                ) : [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, d]) => (
                  <div key={key} className="stack" style={{ gap: 6 }}>
                    <h3 className="muted">{d.label}</h3>
                    <ul className="list">
                      {d.posts.map((p) => {
                        const b = byId.get(p.workspace_id)!;
                        const live = p.post_targets.filter((t) => t.status !== 'cancelled');
                        const waiting = live.some((t) => t.status === 'pending_approval');
                        const inApp = p.post_targets.filter(isInApp);
                        return (
                          <li key={p.id}>
                            <Link href={`/w/${p.workspace_id}/posts/${p.id}`}>
                              <span className="post-line">
                                <span className="time">{formatInZone(p.scheduled_at, b.timezone, { timeStyle: 'short' })}</span>
                                <span className="dot" style={{ ['--biz' as string]: b.color }} title={b.name} />
                                {thumbs.get(p.id) && <span className="row-thumb"><MediaView src={thumbs.get(p.id)!.url} video={thumbs.get(p.id)!.video} alt="" /></span>}
                                <span className="clip clamp" style={{ flex: '1 1 auto' }}>{p.base_caption}</span>
                                <span className="pfs">{live.map((t) => t.social_accounts && <Pf key={t.id} platform={t.social_accounts.platform} />)}{inApp.map((t) => t.social_accounts && <span key={t.id} className="pf-inapp"><Pf platform={t.social_accounts.platform} /></span>)}</span>
                                {waiting && <span className="chip grey">{labelFor('pending_approval').text}</span>}
                                {inApp.length > 0 && live.length === 0 && <span className="chip inapp">Posts from {inApp[0]!.scheduled_in_app}</span>}
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </section>
            </div>

            <div className="stack" style={{ gap: 14 }}>
              {businesses.map((b) => {
                const mine = (accounts ?? []).filter((a) => a.workspace_id === b.id);
                const next = upcoming.find((p) => p.workspace_id === b.id);
                const draftCount = (drafts ?? []).filter((d) => d.workspace_id === b.id).length;
                const broken = mine.filter((a) => a.status !== 'active').length;
                return (
                  <section key={b.id} className="card">
                    <div className="card-head">
                      <Link href={`/w/${b.id}/posts`} className="row" style={{ color: 'inherit', textDecoration: 'none', gap: 10 }}>
                        <span className="dot" style={{ ['--biz' as string]: b.color, width: 12, height: 12 }} />
                        <h2>{b.name}</h2>
                      </Link>
                      {b.needs > 0 && <span className="chip amber">{b.needs === 1 ? '1 needs you' : `${b.needs} need you`}</span>}
                    </div>
                    <div className="row">
                      {mine.length === 0
                        ? <Link href={`/link#b-${b.id}`} className="small">Link its first account</Link>
                        : <span className="pfs">{mine.map((a) => <Pf key={a.id} platform={a.platform} />)}</span>}
                      {broken > 0 && <Link href={`/w/${b.id}/accounts`} className="chip red">{broken === 1 ? '1 account needs connecting again' : `${broken} accounts need connecting again`}</Link>}
                    </div>
                    <p className="muted">
                      {next ? `Next post ${formatInZone(next.scheduled_at, b.timezone, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Nothing scheduled'}
                      {draftCount > 0 && ` · ${draftCount === 1 ? '1 draft' : `${draftCount}${(drafts ?? []).length >= DRAFT_LIMIT ? '+' : ''} drafts`}`}
                      {` · you are ${ROLE_LABELS[b.role].toLowerCase()}`}
                    </p>
                    <div className="row">
                      {can(b.role, 'post.draft') && <Link className="button sm" href={`/w/${b.id}/posts/new`}><Icon name="plus" size={15} /> New post</Link>}
                      <Link className="button secondary sm" href={`/w/${b.id}/posts`}><Icon name="calendar" size={15} /> Calendar</Link>
                      <Link className="button ghost sm" href={`/w/${b.id}/results`}><Icon name="chart" size={15} /> Results</Link>
                      <Link className="button ghost sm" href={`/link#b-${b.id}`}><Icon name="link" size={15} /> Link accounts</Link>
                    </div>
                  </section>
                );
              })}
              <AlertsToggle />
            </div>
          </div>
        </>
      )}
    </AppShell>
  );
}

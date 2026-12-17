import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from '@/app/ui/icons';
import { Pf, platformLabel } from '@/app/ui/platform';
import { requireWorkspaceAction } from '@/lib/auth';
import { MIN_IN_SLOT, MIN_POSTS, WEEKDAYS, bestTimes, hourText } from '@/lib/best-time';
import { dayKey, addDays, dayTitle } from '@/lib/calendar';
import { can } from '@/lib/permissions';
import { RESULT_LABELS, RESULT_METRICS, delayText, engagement, hasReactions, summarize } from '@/lib/results';
import { RANGES, loadSent, rangeOf, type SentRow } from '@/lib/results-data';
import { formatInZone } from '@/lib/status';
import { MIN_TO_COMPARE, SETTLE_HOURS, averages, avgText, crossPosts, didntLand, hasLink, kindOf, type Average } from '@/lib/whats-working';
import { refreshBluesky } from './actions';

export const metadata: Metadata = { title: 'Results' };

const COLORS: Record<string, string> = {
  x: '#3b3b44', threads: '#6b6b76', tiktok: '#fe2c55', bluesky: '#1185fe', facebook_page: '#0b4fb3', linkedin: '#0a66c2',
  instagram: '#dc2743', youtube: '#e62117', pinterest: '#c8232c', google_business: '#34a853',
  substack: '#ff6719', reddit: '#ff4500',
};
/** Posts Own Your Post sent itself: the Bluesky button leaves them to the automatic reads (results/actions.ts). */
const READ_ITSELF = new Set(['read_back', 'accepted_only']);
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const NOTICES: Record<string, (n: string) => { kind: 'ok' | 'bad'; text: string }> = {
  bluesky_read: (n) => ({ kind: 'ok', text: `Read the numbers for ${n === '1' ? '1 Bluesky post' : `${n} Bluesky posts`}.` }),
  bluesky_none: () => ({ kind: 'bad', text: 'No hand-posted Bluesky posts went out in this range. Own Your Post reads the ones it sent by itself.' }),
  bluesky_no_links: () => ({ kind: 'bad', text: 'None of the Bluesky posts in this range has a link to the live post, so there was nothing to read. Paste the link when you mark a post as posted.' }),
  bluesky_down: () => ({ kind: 'bad', text: 'We could not reach Bluesky just now. Nothing changed. Try again in a minute.' }),
  bluesky_not_saved: () => ({ kind: 'bad', text: 'Bluesky gave the numbers, but we could not save them. Nothing changed. Try again in a minute.' }),
};
const percent = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : 'n/a');
const num = (n: number | undefined) => (n === undefined ? '' : n.toLocaleString('en-US'));
const CROSS_SHOWN = 8;
/** One row of an averages table: the group, how many posts, and its average per post, or "not enough yet". */
function AvgRow({ a, label }: { a: Average; label: ReactNode }) {
  return (
    <tr>
      <td>{label}</td>
      <td className="r num">{a.posts}</td>
      <td className="r num">{a.reactions === null ? <span className="muted">none yet</span> : <>{avgText(a.reactions)} <span className="muted">from {a.withReactions}</span></>}</td>
      <td className="r num">{a.views === null ? <span className="muted">none yet</span> : <>{avgText(a.views)} <span className="muted">from {a.withViews}</span></>}</td>
    </tr>
  );
}
const reactions = (avg: number) => `${avg.toLocaleString('en-US', { maximumFractionDigits: avg < 10 ? 1 : 0 })} ${avg === 1 ? 'reaction' : 'reactions'}`;

// What went out, whether it went out on time and with proof, and how it did, for one business.
export default async function ResultsPage({ params, searchParams }: PageProps<'/w/[workspaceId]/results'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const days = rangeOf(sp.days);
  const n = typeof sp.notice === 'string' ? NOTICES[sp.notice]?.(typeof sp.n === 'string' ? sp.n : '0') : undefined;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const tz = workspace.timezone;
  const { sent, results, error, cutShort } = await loadSent(workspaceId, days);
  const all = summarize(sent, results);
  const base = `/w/${workspaceId}`;

  // Posts per day, stacked by platform.
  const today = dayKey(new Date(), tz);
  const dayKeys = Array.from({ length: days }, (_, i) => addDays(today, i - days + 1));
  const perDay = new Map<string, Map<string, number>>(dayKeys.map((k) => [k, new Map()]));
  for (const s of sent) {
    const d = perDay.get(dayKey(s.published_at, tz));
    if (d) d.set(s.platform, (d.get(s.platform) ?? 0) + 1);
  }
  const peak = Math.max(1, ...[...perDay.values()].map((m) => [...m.values()].reduce((a, b) => a + b, 0)));
  const platforms = [...new Set(sent.map((s) => s.platform))].sort();

  const group = (key: (s: SentRow) => string | null) => {
    const m = new Map<string, SentRow[]>();
    for (const s of sent) { const k = key(s); if (k) m.set(k, [...(m.get(k) ?? []), s]); }
    return [...m.entries()].map(([k, rows]) => ({ key: k, ...summarize(rows, results) })).sort((a, b) => b.sent - a.sent);
  };
  const byPlatform = group((s) => s.platform);
  const byLabel = group((s) => s.campaign);

  // What's working: the same post on each platform, averages per post, and the posts that did worst.
  const cross = crossPosts(sent, results);
  const crossPlatforms = [...new Set(cross.flatMap((c) => c.cells.map((x) => x.platform)))].sort();
  const perPlatform = averages(sent, results, (s) => s.platform);
  const perKind = averages(sent, results, (s) => kindOf(s.postType));
  const perLink = averages(sent, results, (s) => (hasLink(s.caption) ? 'Has a link' : 'No link'));
  // Instagram reels: trial reels (shown first to non-followers) against normal ones, once any trial reel went out.
  const reels = sent.filter((s) => s.platform === 'instagram' && s.postType === 'reel_short');
  const perTrial = reels.some((s) => s.trial) ? averages(reels, results, (s) => (s.trial ? 'Instagram trial reel' : 'Instagram normal reel')) : [];
  const scored = sent.flatMap((s) => { const r = results.get(s.id); return r && hasReactions(r.values) ? [{ s, r, score: engagement(r.values) }] : []; }).sort((a, b) => b.score - a.score);
  const missing = sent.filter((s) => !results.has(s.id));
  const flops = didntLand(sent, results, new Set(scored.slice(0, 5).map((x) => x.s.id)));
  const shownMetrics = RESULT_METRICS.filter((m) => all.totals[m] !== undefined);

  // When posts went out: weekday by hour, in the business's time zone.
  const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const s of sent) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(s.published_at));
    const wd = DOW.indexOf(parts.find((p) => p.type === 'weekday')?.value ?? '');
    const hr = Number(parts.find((p) => p.type === 'hour')?.value ?? -1);
    if (wd >= 0 && hr >= 0 && hr < 24) heat[wd]![hr]!++;
  }
  const hottest = Math.max(1, ...heat.flat());
  const best = bestTimes(sent, results, tz);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Results</h1>
          <p className="sub">What went out in the last {days} days, and how it did</p>
        </div>
        <div className="row">
          <nav className="seg" aria-label="Time range">
            {RANGES.map((d) => <Link key={d} href={`${base}/results?days=${d}`} aria-current={d === days ? 'true' : undefined}>{d} days</Link>)}
          </nav>
          {can(role, 'post.draft') && (cutShort || sent.some((s) => s.platform === 'bluesky' && !READ_ITSELF.has(s.confirmation ?? ''))) && (
            <form action={refreshBluesky.bind(null, workspaceId)}>
              <input type="hidden" name="days" value={days} />
              <button type="submit" className="secondary"><Pf platform="bluesky" /> Read Bluesky numbers</button>
            </form>
          )}
          <a className="button secondary" href={`${base}/results/export?days=${days}`}><Icon name="download" /> Spreadsheet</a>
        </div>
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {error && <p className="notice bad" role="alert">We could not load all of the results. What you see may be incomplete. Refresh to try again.</p>}
      {cutShort && <p className="notice warn" role="status">This range holds more posts or saved numbers than this page reads. Pick a shorter range for exact figures.</p>}

      {sent.length === 0 ? (
        <section className="card"><div className="empty">
          <Icon name="chart" size={28} />
          <strong>Nothing went out in the last {days} days</strong>
          <span>Once posts go out, this page shows how many, how punctual, and how they did.</span>
          {can(role, 'post.draft') && <Link className="button" href={`${base}/posts/new`}><Icon name="plus" /> New post</Link>}
        </div></section>
      ) : (
        <>
          <div className="tiles">
            <div className="tile"><span className="n">{all.sent}</span><span className="l">{all.sent === 1 ? 'post went out' : 'posts went out'}</span></div>
            <div className="tile"><span className="n">{percent(all.withLink, all.sent)}</span><span className="l">have a link as proof</span></div>
            <div className="tile"><span className="n">{percent(all.onTime, all.timed)}</span><span className="l">went out within 30 min of their time</span></div>
            <div className="tile"><span className="n">{all.medianDelayMin === null ? 'n/a' : delayText(all.medianDelayMin)}</span><span className="l">typical wait after the scheduled time</span></div>
          </div>

          <section className="card">
            <div className="card-head"><h2>Same post, every platform</h2><span className="muted">Where each cross-post did best</span></div>
            {cross.length === 0 ? <p className="muted">No post went to two or more platforms in this range.</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr>
                    <th scope="col">Post</th>
                    {crossPlatforms.map((p) => <th key={p} scope="col" className="r"><span className="row" style={{ gap: 6, flexWrap: 'nowrap', justifyContent: 'flex-end' }}><Pf platform={p} /> {platformLabel(p)}</span></th>)}
                  </tr></thead>
                  <tbody>
                    {cross.slice(0, CROSS_SHOWN).map((c) => (
                      <tr key={c.postId}>
                        <td>
                          <Link href={`${base}/posts/${c.postId}`} className="clip clamp" style={{ display: 'block', maxWidth: 320 }}>{c.caption}</Link>
                          <span className="muted">{formatInZone(c.publishedAt, tz, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                        </td>
                        {crossPlatforms.map((p) => {
                          const cells = c.cells.filter((x) => x.platform === p);
                          if (!cells.length) return <td key={p} className="r muted">–</td>;
                          return (
                            <td key={p} className="r num">
                              {cells.map((cell) => (
                                <div key={cell.targetId}>
                                  {cells.length > 1 && cell.handle && <div className="muted">@{cell.handle}</div>}
                                  {!cell.read ? <span className="muted">{cell.readable ? 'Waiting' : 'Not read'}</span> : (
                                    <>
                                      {cell.reactions === null ? <span className="muted">no reactions read</span> : <>{cell.reactions.toLocaleString('en-US')} <span className="muted">{cell.reactions === 1 ? 'reaction' : 'reactions'}</span></>}
                                      {cell.views !== null && <div className="muted">{cell.views.toLocaleString('en-US')} views</div>}
                                    </>
                                  )}
                                  {c.best === cell.targetId && <div><span className="chip green">Best</span></div>}
                                </div>
                              ))}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted">Reactions are likes, comments, shares and saves together, the one measure every platform gives. Bluesky does not share views. “Waiting” means the first read has not happened yet (an hour after posting; X is read at 1 day and 7 days). “Not read” means Own Your Post does not read that one by itself (a platform it cannot read, or a post you put up by hand): open the post and choose “Add its numbers”.</p>
          </section>

          <div className="grid-2">
            <section className="card">
              <div className="card-head"><h2>Average per post</h2><span className="muted">By platform</span></div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th scope="col">Platform</th><th scope="col" className="r">Posted</th><th scope="col" className="r">Reactions a post</th><th scope="col" className="r">Views a post</th></tr></thead>
                  <tbody>{perPlatform.map((a) => <AvgRow key={a.key} a={a} label={<span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Pf platform={a.key} /> {platformLabel(a.key)}</span>} />)}</tbody>
                </table>
              </div>
              <p className="muted">Averages, not totals, so a platform you post to more does not look better just for that. “From 3” means 3 posts had that number.</p>
            </section>

            <section className="card">
              <div className="card-head"><h2>What kind of post works</h2><span className="muted">Average per post</span></div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th scope="col">Kind</th><th scope="col" className="r">Posted</th><th scope="col" className="r">Reactions a post</th><th scope="col" className="r">Views a post</th></tr></thead>
                  <tbody>
                    {perKind.map((a) => <AvgRow key={a.key} a={a} label={a.key} />)}
                    {perLink.map((a) => <AvgRow key={a.key} a={a} label={a.key} />)}
                    {perTrial.map((a) => <AvgRow key={a.key} a={a} label={a.key} />)}
                  </tbody>
                </table>
              </div>
              <p className="muted">
                {[...perKind, ...perLink, ...perTrial].some((a) => !a.enough) && `A row needs ${MIN_TO_COMPARE} posts with numbers before it says much. `}
                These mix platforms, so a kind that mostly went to your strongest platform will look better. Check “Same post, every platform” before reading too much into it.
              </p>
            </section>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Posts per day</h2>
              <span className="legend">{platforms.map((p) => <span key={p}><i style={{ background: COLORS[p] ?? '#888' }} />{platformLabel(p)}</span>)}</span>
            </div>
            <div className="bars" role="img" aria-label={`Posts per day for the last ${days} days. The busiest day had ${peak}.`}>
              {dayKeys.map((k) => {
                const m = perDay.get(k)!;
                const total = [...m.values()].reduce((a, b) => a + b, 0);
                return (
                  <div key={k} className="bar" title={`${dayTitle(k, { month: 'short', day: 'numeric' })}: ${total === 1 ? '1 post' : `${total} posts`}`}>
                    {platforms.map((p) => m.get(p) ? <div key={p} className="seg-v" style={{ height: `${(m.get(p)! / peak) * 100}%`, background: COLORS[p] ?? '#888' }} /> : null)}
                  </div>
                );
              })}
            </div>
            <div className="bars-x"><span>{dayTitle(dayKeys[0]!, { month: 'short', day: 'numeric' })}</span><span>Today</span></div>
          </section>

          <section className="card">
              <h2>By platform</h2>
              <div className="table-wrap">
                <table>
                  <thead><tr>
                    <th scope="col">Platform</th><th scope="col" className="r">Posted</th><th scope="col" className="r">With link</th><th scope="col" className="r">On time</th>
                    {shownMetrics.map((m) => <th key={m} scope="col" className="r">{RESULT_LABELS[m]}</th>)}
                  </tr></thead>
                  <tbody>
                    {byPlatform.map((p) => (
                      <tr key={p.key}>
                        <td><span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Pf platform={p.key} /> {platformLabel(p.key)}</span></td>
                        <td className="r num">{p.sent}</td><td className="r num">{percent(p.withLink, p.sent)}</td><td className="r num">{percent(p.onTime, p.timed)}</td>
                        {shownMetrics.map((m) => (
                          <td key={m} className="r num">
                            {num(p.totals[m])}
                            {p.totals[m] !== undefined && (p.counted[m] ?? 0) < p.withNumbers && <span className="muted"> from {p.counted[m]}</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {all.withNumbers < all.sent && (
                <p className="muted">Numbers are in for {all.withNumbers} of {all.sent} posts. Totals count only those.</p>
              )}
              <p className="muted">“From 3” means only 3 of the posts with numbers had that one. Reach is not added up here: the same people are counted on each post. Open a post to see its reach.</p>
          </section>

          <div className="grid-2">
            <section className="card">
              <h2>By label</h2>
              {byLabel.length === 0 ? <p className="muted">Give posts a label in the composer (a campaign or a theme) to compare them here.</p> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th scope="col">Label</th><th scope="col" className="r">Posted</th><th scope="col" className="r">Reactions</th><th scope="col" className="r">Views</th></tr></thead>
                    <tbody>
                      {byLabel.map((l) => (
                        <tr key={l.key}>
                          <td><span className="chip">{l.key}</span></td><td className="r num">{l.sent}</td>
                          <td className="r num">{l.withReactions ? engagement(l.totals).toLocaleString('en-US') : ''}{l.withReactions > 0 && l.withReactions < l.withNumbers && <span className="muted"> from {l.withReactions}</span>}</td><td className="r num">{num(l.totals.views)}{l.totals.views !== undefined && (l.counted.views ?? 0) < l.withNumbers && <span className="muted"> from {l.counted.views}</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="muted">Reactions are likes, comments, shares and saves together.</p>
            </section>

            <section className="card">
              <h2>Best posts</h2>
              {scored.length === 0 ? <p className="muted">No numbers yet. Open a post that went out and add its numbers.</p> : (
                <ul className="list">
                  {scored.slice(0, 5).map(({ s, r, score }) => (
                    <li key={s.id}>
                      <Link href={`${base}/posts/${s.postId}`}>
                        <span className="post-line">
                          <Pf platform={s.platform} />
                          <span className="clip clamp" style={{ flex: '1 1 auto' }}>{s.caption}</span>
                          <span className="chips">
                            <span className="chip green"><strong className="num">{score.toLocaleString('en-US')}</strong> reactions</span>
                            {r.values.views !== undefined && <span className="chip"><span className="num">{r.values.views.toLocaleString('en-US')}</span> views</span>}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="grid-2">
            <section className="card">
              <h2>Didn’t land</h2>
              {flops.length === 0 ? <p className="muted">Nothing yet. Posts show here once they are a day old and have their numbers.</p> : (
                <ul className="list">
                  {flops.map(({ row: s, reactions: score, views }) => (
                    <li key={s.id}>
                      <Link href={`${base}/posts/${s.postId}`}>
                        <span className="post-line">
                          <Pf platform={s.platform} />
                          <span className="clip clamp" style={{ flex: '1 1 auto' }}>{s.caption}</span>
                          <span className="chips">
                            <span className="chip red"><strong className="num">{score.toLocaleString('en-US')}</strong> {score === 1 ? 'reaction' : 'reactions'}</span>
                            {views !== null && <span className="chip"><span className="num">{views.toLocaleString('en-US')}</span> views</span>}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted">The fewest reactions among posts whose numbers were read at least {SETTLE_HOURS} hours after they went out, leaving out the best posts above.</p>
            </section>

            <section className="card">
              <div className="card-head"><h2>Waiting for numbers</h2><span className="muted">{missing.length} of {sent.length}</span></div>
              {missing.length === 0 ? <p className="muted">Every post in this range has its numbers.</p> : (
                <>
                  <ul className="list">
                    {missing.slice(0, 5).map((s) => (
                      <li key={s.id}>
                        <Link href={`${base}/posts/${s.postId}`}>
                          <span className="post-line">
                            <Pf platform={s.platform} />
                            <span className="clip clamp" style={{ flex: '1 1 auto' }}>{s.caption}</span>
                            <span className="muted">{formatInZone(s.published_at, tz, { month: 'short', day: 'numeric' })}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <p className="muted">Own Your Post reads the numbers by itself for posts it sent to Instagram, Facebook, Threads, Bluesky, Mastodon, YouTube and Pinterest, from an hour after they go out, and to X at 1 day and 7 days. Bluesky posts you marked as posted can be read with the button at the top. For the rest, open a post and choose “Add its numbers”.</p>
                </>
              )}
            </section>

            <section className="card">
              <div className="card-head"><h2>Best time to post</h2><span className="muted">From the last {days} days</span></div>
              {best.length === 0 ? (
                <p className="muted">Once a platform has {MIN_POSTS} posts with likes or comments read in this range, this shows the day and hour its posts did best.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th scope="col">Platform</th><th scope="col">Best day</th><th scope="col">Best hour</th><th scope="col" className="r">Posts with numbers</th></tr></thead>
                    <tbody>
                      {best.map((b) => (
                        <tr key={b.platform}>
                          <td><span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Pf platform={b.platform} /> {platformLabel(b.platform)}</span></td>
                          <td>{b.day ? <>{WEEKDAYS[b.day.at]} <span className="muted">{reactions(b.day.average)} a post, from {b.day.posts}</span></> : <span className="muted">Not enough yet</span>}</td>
                          <td>{b.hour ? <>{hourText(b.hour.at)} <span className="muted">{reactions(b.hour.average)} a post, from {b.hour.posts}</span></> : <span className="muted">Not enough yet</span>}</td>
                          <td className="r num">{b.posts} <span className="muted">avg {reactions(b.average)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="muted">Worked out from the numbers saved here: the average likes, comments, shares and saves per post, by the day and the hour each post went out ({tz}). A day or hour needs {MIN_IN_SLOT} posts to count. Fewer posts make it a rougher guide.</p>
            </section>

            <section className="card">
            <div className="card-head"><h2>When posts went out</h2><span className="muted">Darker means more posts in that hour</span></div>
            <div className="heat" role="img" aria-label="Posts by weekday and hour">
              <span />
              {Array.from({ length: 24 }, (_, h) => <span key={h} style={{ textAlign: 'center' }}>{h % 6 === 0 ? (h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`) : ''}</span>)}
              {heat.map((row, wd) => [
                <span key={`l${wd}`}>{DOW[wd]}</span>,
                ...row.map((count, h) => (
                  <b key={`${wd}-${h}`} title={`${DOW[wd]} ${h}:00, ${count === 1 ? '1 post' : `${count} posts`}`}
                    style={count ? { background: `color-mix(in srgb, var(--accent) ${25 + Math.round((count / hottest) * 75)}%, var(--sunk))` } : undefined} />
                )),
              ])}
            </div>
            </section>
          </div>
        </>
      )}
    </>
  );
}

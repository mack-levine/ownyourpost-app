'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Icon } from '@/app/ui/icons';
import { MediaView } from '@/app/ui/media-view';
import { Pf } from '@/app/ui/platform';
import { movePostToDay } from './[postId]/actions';

export interface Pill {
  id: string; time: string; caption: string; tone: string; platforms: string[]; movable: boolean; state: string;
  /** Accounts on this post that the platform's own app will post (not Own Your Post); shown faded. */
  inApp?: string[];
  /** The post's first photo or video, for a small preview. */
  thumb?: { url: string; video: boolean; more: number };
  /** On the calendar for all businesses: which business the post belongs to, and its color. */
  workspaceId?: string; color?: string; business?: string;
  /** Has an Own Your Replies offer that hasn't ended. */
  offer?: boolean;
}
export interface Cell { key: string; day: number; title: string; out: boolean; today: boolean; past: boolean; posts: Pill[]; more: number }

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TYPE = 'application/x-sentstamp-post';

/**
 * The month or week grid. On a computer a post can be dragged to another day; it keeps its time of day.
 * Everything also works without dragging: each post opens its page, where the time can be changed.
 */
export function CalendarGrid({ workspaceId, view, cells, canEdit, weekQuery, allHref }: {
  /** The business this calendar is for. Left out on the calendar for all businesses. */
  workspaceId?: string; view: 'month' | 'week'; cells: Cell[]; canEdit: boolean;
  /** The current filters as a query string. A day number and "+3 more" lead to that day in the week view. */
  weekQuery: string;
  /** The page address of the calendar for all businesses, when this is it. */
  allHref?: string;
}) {
  const router = useRouter();
  const [over, setOver] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const base = allHref ?? `/w/${workspaceId}/posts`;
  const postHref = (p: Pill) => `/w/${p.workspaceId ?? workspaceId}/posts/${p.id}`;
  const moreHref = (key: string) => `${base}?${weekQuery}${weekQuery ? '&' : ''}view=week&d=${key}`;

  function drop(key: string, e: React.DragEvent) {
    const id = e.dataTransfer.getData(TYPE);
    setOver(null);
    if (!id) return;
    e.preventDefault();
    const from = cells.find((c) => c.posts.some((p) => p.id === id));
    if (from?.key === key) return;
    setMessage(null);
    start(async () => {
      const owner = from?.posts.find((p) => p.id === id)?.workspaceId ?? workspaceId;
      if (!owner) return;
      const res = await movePostToDay(owner, id, key);
      if (res.ok) router.refresh();
      else setMessage(res.message ?? 'That did not save. Nothing changed.');
    });
  }

  return (
    <>
      <div role="status" aria-live="polite">
        {message && <p className="notice bad">{message}</p>}
        {pending && <p className="muted">Moving the post…</p>}
      </div>
      <div className={`cal ${view}`}>
        <div className="cal-dow" aria-hidden="true">{DOW.map((d) => <span key={d}>{d}</span>)}</div>
        <div className="cal-grid">
          {cells.map((c) => (
            <div
              key={c.key}
              className={`cal-cell${c.out ? ' out' : ''}${c.today ? ' today' : ''}${over === c.key ? ' drop' : ''}`}
              onDragOver={canEdit && !c.past ? (e) => { if (e.dataTransfer.types.includes(TYPE)) { e.preventDefault(); setOver(c.key); } } : undefined}
              onDragLeave={() => setOver((k) => (k === c.key ? null : k))}
              onDrop={canEdit && !c.past ? (e) => drop(c.key, e) : undefined}
            >
              <div className="cal-top">
                <Link className="cal-date" href={moreHref(c.key)} aria-label={`${c.title}, ${c.posts.length + c.more === 1 ? '1 post' : `${c.posts.length + c.more} posts`}`}>
                  {view === 'week' ? c.title : c.day}
                </Link>
                {canEdit && !c.past && workspaceId && (
                  <Link className="cal-add" href={`${base}/new?date=${c.key}`} aria-label={`New post on ${c.title}`}><Icon name="plus" size={16} /></Link>
                )}
              </div>
              <div className="cal-pills stack" style={{ gap: 4 }}>
                {c.posts.map((p) => (
                  <Link
                    key={p.id} href={postHref(p)} className={`cal-pill ${p.tone}`} title={`${p.business ? `${p.business} · ` : ''}${p.time} · ${p.state}${p.offer ? ' · has an offer' : ''} · ${p.caption}`}
                    draggable={canEdit && p.movable}
                    onDragStart={canEdit && p.movable ? (e) => { e.dataTransfer.setData(TYPE, p.id); e.dataTransfer.effectAllowed = 'move'; } : undefined}
                  >
                    {p.color && <span className="dot" style={{ ['--biz' as string]: p.color, width: 8, height: 8 }} />}
                    <span className="t">{p.time}</span>
                    {p.offer && <span className="cal-offer" title="Has a comment-to-email offer" aria-label="Has an offer"><Icon name="link" size={12} /></span>}
                    <span className="pfs">
                      {p.platforms.slice(0, view === 'week' ? 8 : 3).map((pl, i) => <Pf key={`${pl}${i}`} platform={pl} />)}
                      {view === 'month' && p.platforms.length > 3 && <span className="n">+{p.platforms.length - 3}</span>}
                      {(p.inApp ?? []).slice(0, view === 'week' ? 8 : Math.max(1, 3 - p.platforms.length)).map((pl, i) => <span key={`in${pl}${i}`} className="pf-inapp"><Pf platform={pl} /></span>)}
                    </span>
                    <span className="c">{p.caption}</span>
                    {p.thumb && (
                      <span className="cal-thumb">
                        <MediaView src={p.thumb.url} video={p.thumb.video} alt="" />
                        {p.thumb.video && <span className="badge" aria-hidden="true">▶</span>}
                        {p.thumb.more > 0 && <span className="badge more" aria-hidden="true">+{p.thumb.more}</span>}
                      </span>
                    )}
                  </Link>
                ))}
                {c.more > 0 && <Link className="cal-more" href={moreHref(c.key)}>+{c.more} more</Link>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

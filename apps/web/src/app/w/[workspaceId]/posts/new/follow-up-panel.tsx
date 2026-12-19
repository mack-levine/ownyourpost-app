'use client';

// The composer's Follow-up reply panel (migration 0072): off unless ticked. Says which picked accounts get it.
import { useState } from 'react';
import { captionRule, splitThread } from '@sentstamp/connectors/thread';
import { Pf, platformLabel } from '@/app/ui/platform';
import { FOLLOW_UP_DELAYS, FOLLOW_UP_MAX, followUpWhyNot, type FollowUpAsk } from '@/lib/follow-up-shared';

export function FollowUpPanel({ initial, accounts }: {
  initial: FollowUpAsk | null;
  accounts: { id: string; platform: string; handle: string; auto: boolean; max: number | null }[];
}) {
  const [on, setOn] = useState(initial?.enabled ?? false);
  const [body, setBody] = useState(initial?.body ?? '');
  const [delay, setDelay] = useState(initial?.delay ?? 0);
  const getting = accounts.filter((a) => !followUpWhyNot(a.platform, a.auto));
  const skipped = accounts.filter((a) => followUpWhyNot(a.platform, a.auto));
  const partsOn = (a: (typeof accounts)[number]) => {
    const rule = captionRule(a.platform, 'text', { captionMax: a.max });
    return rule && body.trim() ? splitThread(body.trim(), rule).length : 1;
  };

  return (
    <section className="card" aria-labelledby="follow-up-title">
      <input type="hidden" name="follow_up_present" value="1" />
      <div className="card-head"><h2 id="follow-up-title">Follow-up reply</h2><span className="muted">A reply under your own post</span></div>
      <label className="check">
        <input type="checkbox" name="follow_up_on" checked={on} onChange={(e) => setOn(e.target.checked)} />
        Also post a reply under this post
      </label>
      {on && (
        <div className="stack">
          <label>
            <span>The reply <span className="hint">(same words on every account; a link here keeps it out of the post)</span></span>
            <textarea name="follow_up_body" rows={3} maxLength={FOLLOW_UP_MAX} value={body} onChange={(e) => setBody(e.target.value)}
              placeholder="Link’s here: https://…" />
          </label>
          <label>
            <span>When</span>
            <select name="follow_up_delay" value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
              {FOLLOW_UP_DELAYS.map((d) => <option key={d.minutes} value={d.minutes}>{d.label}</option>)}
            </select>
          </label>
          {getting.length > 0 && (
            <p className="muted">
              Replies by itself on{' '}
              {getting.map((a, i) => {
                const n = partsOn(a);
                return <span key={a.id}>{i > 0 && ', '}<Pf platform={a.platform} /> {platformLabel(a.platform)}{n > 1 ? ` (${n} replies, it’s long)` : ''}</span>;
              })}.
            </p>
          )}
          {getting.some((a) => partsOn(a) > 5) && <p className="notice warn">That is more than 5 replies on one account. Shorten it.</p>}
          {skipped.length > 0 && (
            <p className="muted">
              Not on {skipped.map((a, i) => <span key={a.id}>{i > 0 && '; '}{platformLabel(a.platform)} ({followUpWhyNot(a.platform, a.auto)})</span>)}.
            </p>
          )}
          {accounts.length > 0 && getting.length === 0 && <p className="notice warn">None of the picked accounts can take a follow-up reply yet.</p>}
        </div>
      )}
      {!on && <input type="hidden" name="follow_up_body" value={body} />}
      {!on && <input type="hidden" name="follow_up_delay" value={delay} />}
    </section>
  );
}

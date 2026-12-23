'use client';

// The composer's Replies panel (docs/replies.md): collapsed until opened, shown only when an Instagram account is
// picked. Link mode only for now; automatic replies show why they can't be picked. Nothing here sends anything.
import { useState } from 'react';
import Link from 'next/link';
import { captionProblems } from '@sentstamp/replies/keyword';
import { OfferFields } from '@/app/ui/offer-fields';

export interface ComposerReplies {
  /** The connected Own Your Email brand and list; null when the business isn't connected yet. */
  connected: { brand: string; list: string } | null;
  settingsHref: string;
  /** Why automatic replies can't be picked, in plain words. */
  nativeWhy: string | null;
}

const PROMISE = /\bcomment\s+["“']?([A-Za-z0-9]{2,30})\b/i;

export function RepliesPanel({ replies, business, caption, onInsertCaption }: {
  replies: ComposerReplies; business: string; caption: string; onInsertCaption: (line: string) => void;
}) {
  const [on, setOn] = useState(false);
  const [word, setWord] = useState('MENU');
  const promised = PROMISE.exec(caption)?.[1]?.toUpperCase() ?? null;
  const missing = on ? captionProblems(caption, word) : [];

  return (
    <section className="card oyr" aria-labelledby="replies-panel-title">
      <div className="card-head"><h2 id="replies-panel-title">Replies</h2><span className="muted">Comment to email, Instagram only</span></div>
      {!replies.connected ? (
        <>
          <p className="muted">Turn comments into email subscribers. Connect {business} to Own Your Email first.</p>
          <p><Link href={replies.settingsHref}>Connect Own Your Email</Link></p>
          {promised && <p className="notice warn">Your caption asks people to comment {promised}. Nothing here will answer them: make sure your DM tool does.</p>}
        </>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" name="replies_on" checked={on} onChange={(e) => setOn(e.target.checked)} />
            Add an offer people get when they comment
          </label>
          {!on && promised && <p className="notice warn">Your caption asks people to comment {promised}, but this post has no offer. Add one, or make sure your DM tool answers.</p>}
          {on && (
            <div className="stack">
              <fieldset className="stack">
                <legend className="muted">How the link reaches people</legend>
                <label className="check"><input type="radio" name="replies_mode" value="link" defaultChecked /> My DM tool sends it (you paste the link there)</label>
                <label className="check" aria-disabled="true"><input type="radio" name="replies_mode" value="native" disabled /> Own Your Post replies automatically</label>
                {replies.nativeWhy && <span className="muted">{replies.nativeWhy}</span>}
              </fieldset>
              <OfferFields business={business} onInsertCaption={onInsertCaption} onWordChange={setWord} />
              {missing.map((m) => <p key={m} className="notice warn">{m}</p>)}
              <p className="muted">Sign-ups join {replies.connected.list} in {replies.connected.brand} after they confirm by email. You get the link on the post’s page once it’s saved.</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

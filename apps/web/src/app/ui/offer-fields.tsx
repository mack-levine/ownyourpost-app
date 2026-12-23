'use client';

// The offer form for Own Your Replies (docs/replies.md): what the page says, an optional sign-up, and the comment word
// used for the suggested caption line. Used in the composer and on a post's page. Nothing here sends anything.
import { useState } from 'react';
import { explainMatch, normalizeKeyword } from '@sentstamp/replies/keyword';

export interface OfferDefaults { title: string; body: string; resource_url: string; signup: boolean; signup_text: string; word: string }

export const EMPTY_OFFER: OfferDefaults = { title: '', body: '', resource_url: '', signup: true, signup_text: '', word: 'MENU' };

export function OfferFields({ business, defaults = EMPTY_OFFER, onInsertCaption, onWordChange, disabled }: {
  business: string; defaults?: OfferDefaults; disabled?: boolean; onWordChange?: (word: string) => void;
  /** Composer only: puts the suggested line at the end of the caption, when the person presses the button. */
  onInsertCaption?: (line: string) => void;
}) {
  const [title, setTitle] = useState(defaults.title);
  const [body, setBody] = useState(defaults.body);
  const [signup, setSignup] = useState(defaults.signup);
  const [signupText, setSignupText] = useState(defaults.signup_text || `Email me news and offers from ${business}.`);
  const [word, setWord] = useState(defaults.word);
  const [tryText, setTryText] = useState('');
  const keyword = normalizeKeyword(word);
  const line = `Comment ${keyword ?? 'MENU'} and we’ll send you the link.`;
  const tried = tryText.trim() && keyword ? explainMatch(tryText, keyword) : null;

  return (
    <fieldset className="stack" disabled={disabled}>
      <legend className="muted">What people get</legend>
      <label>
        Title
        <input name="replies_title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="This week’s cookie menu" autoComplete="off" />
      </label>
      <label>
        <span>What the page says <span className="hint">(optional)</span></span>
        <textarea name="replies_body" rows={4} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={'Brown butter chocolate chip\nOatmeal raisin\nPickup Saturday 9 to noon'} />
      </label>
      <label>
        <span>A link on the page <span className="hint">(optional, https only)</span></span>
        <input name="replies_resource_url" type="url" inputMode="url" maxLength={500} defaultValue={defaults.resource_url} placeholder="https://" autoComplete="off" />
      </label>
      <label className="check">
        <input type="checkbox" name="replies_signup" checked={signup} onChange={(e) => setSignup(e.target.checked)} />
        Offer an email sign-up on the page
      </label>
      {signup && (
        <label>
          What people agree to
          <input name="replies_signup_text" required maxLength={300} value={signupText} onChange={(e) => setSignupText(e.target.value)} autoComplete="off" />
          <span className="muted">Shown next to an unticked box. People join only after they click the link in the confirmation email.</span>
        </label>
      )}

      <div className="stack" style={{ gap: 8 }}>
        <label>
          <span>Comment word <span className="hint">(for your DM tool and the caption)</span></span>
          <input name="replies_word" maxLength={30} value={word} onChange={(e) => { setWord(e.target.value); onWordChange?.(e.target.value); }} autoComplete="off" spellCheck={false} />
          {!keyword && <span className="muted">Use 2 to 30 letters or numbers, no spaces.</span>}
        </label>
        <p className="small">Suggested caption line: <em>{line}</em></p>
        <div className="row">
          {onInsertCaption && <button type="button" className="secondary sm" onClick={() => onInsertCaption(line)} disabled={!keyword}>Add this line to the caption</button>}
          <CopyText text={line} label="Copy caption line" />
        </div>
        <label>
          <span>Try a comment <span className="hint">(nothing is sent)</span></span>
          <input value={tryText} onChange={(e) => setTryText(e.target.value)} placeholder={`e.g. ${keyword?.toLowerCase() ?? 'menu'}!`} autoComplete="off" />
        </label>
        {tried && <p className={`try-result ${tried.matches ? 'yes' : 'no'}`} role="status">{tried.matches ? 'Matches. ' : 'No match. '}{tried.why}</p>}
        <p className="muted">Set your DM tool to answer exactly this word. Own Your Post doesn’t read comments in this mode.</p>
      </div>

      <details>
        <summary>Preview the page</summary>
        <div className="oyr-shot">
          <strong>{title || 'Your title'}</strong>
          {body && <p style={{ whiteSpace: 'pre-line', margin: 0 }}>{body}</p>}
          {signup && (
            <div className="stack" style={{ gap: 6 }}>
              <input disabled placeholder="you@example.com" aria-label="Email (preview)" />
              <label className="check"><input type="checkbox" disabled /> {signupText}</label>
              <button type="button" disabled>Send me the confirmation email</button>
            </div>
          )}
          <span className="muted">From {business}. The real page is hosted by your Own Your Email.</span>
        </div>
      </details>
    </fieldset>
  );
}

/** `main` makes it the one filled button of its group. */
export function CopyText({ text, label, main }: { text: string; label: string; main?: boolean }) {
  const [done, setDone] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button type="button" className={main ? 'sm' : 'secondary sm'} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setDone('copied'); } catch { setDone('failed'); }
    }}>
      {done === 'copied' ? 'Copied' : done === 'failed' ? 'Select it and copy' : label}
    </button>
  );
}

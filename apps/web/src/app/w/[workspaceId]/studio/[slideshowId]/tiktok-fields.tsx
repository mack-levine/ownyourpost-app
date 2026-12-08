'use client';

import { useState } from 'react';
import type { CreatorState } from '@/lib/tiktok-creator-state';

const PRIVACY_LABEL: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me',
};

export function TikTokScheduleFields({
  accounts, creators, owner, tiktokReady, timezone, requireChild,
}: {
  accounts: { id: string; platform: string; handle: string; publish_mode: string }[];
  creators: Record<string, CreatorState>;
  owner: boolean;
  tiktokReady: boolean;
  timezone: string;
  requireChild: boolean;
}) {
  const [accountId, setAccountId] = useState('');
  const [intent, setIntent] = useState('reminder');
  const [privacy, setPrivacy] = useState('');
  const [commercial, setCommercial] = useState(false);
  const [yourBrand, setYourBrand] = useState(false);
  const [branded, setBranded] = useState(false);
  const [allowComment, setAllowComment] = useState(false);
  const [consent, setConsent] = useState(false);
  const [synthetic, setSynthetic] = useState(false);
  // The version of the slideshow on screen when the box was ticked. The server accepts the approval only
  // for that version, so an edit saved afterwards needs a fresh tick.
  const [consentFor, setConsentFor] = useState('');
  const shownRevision = () => document.querySelector<HTMLInputElement>('input[name="revision"][form="slideshow-schedule"]')?.value ?? '';
  // Any change to where or how the post goes out clears the approval, so it always matches what is on screen.
  const changed = <T,>(set: (v: T) => void) => (v: T) => { set(v); setConsent(false); };
  const selected = accounts.find((a) => a.id === accountId);
  const creator = selected?.platform === 'tiktok' ? creators[selected.id] : undefined;
  const live = creator?.ok ? creator : null;
  const choices = (live?.privacyOptions ?? []).filter((option) => !(branded && option === 'SELF_ONLY'));
  // An account Own Your Post sends for takes no reminders, and only an owner or admin may send through TikTok.
  const autoTikTok = selected?.platform === 'tiktok' && selected.publish_mode === 'auto';
  const directBlocked = !owner || !tiktokReady || !live;
  const inboxBlocked = !owner || !tiktokReady || !live;
  const commentLocked = !!live?.commentDisabled;
  const sends = selected?.platform === 'tiktok' && intent !== 'reminder';
  const commercialIncomplete = sends && commercial && !yourBrand && !branded;
  const noWay = autoTikTok && (intent === 'reminder' || intent === '');
  const scheduleBlocked = noWay || commercialIncomplete || (sends && !consent) || (intent === 'direct' && !privacy);
  const consentLine = branded
    ? 'By posting, you agree to TikTok’s Branded Content Policy and Music Usage Confirmation.'
    : 'By posting, you agree to TikTok’s Music Usage Confirmation.';

  return (
    <div className="stack">
      <label>Account
        <select name="account" required value={accountId} onChange={(e) => {
          const next = accounts.find((a) => a.id === e.target.value);
          const nextCreator = next ? creators[next.id] : undefined;
          const auto = next?.platform === 'tiktok' && next.publish_mode === 'auto';
          setAccountId(e.target.value); setPrivacy(''); setConsent(false);
          setIntent(auto ? (owner && tiktokReady && nextCreator?.ok ? 'inbox' : '') : 'reminder');
        }}>
          <option value="" disabled>Choose</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.platform === 'tiktok' ? 'TikTok' : 'Instagram'} @{a.handle}
              {a.publish_mode === 'auto' ? ' (Own Your Post can send)' : ' (you post)'}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="stack">
        <legend>How it goes out</legend>
        <label className="check"><input type="radio" name="intent" value="reminder" checked={intent === 'reminder'} disabled={autoTikTok} onChange={() => changed(setIntent)('reminder')} /> Remind me. I will post it, or I will download it.</label>
        <label className="check"><input type="radio" name="intent" value="inbox" checked={intent === 'inbox'} disabled={inboxBlocked || selected?.platform !== 'tiktok'} onChange={() => changed(setIntent)('inbox')} /> Send to the TikTok inbox, so a sound can be added there.</label>
        <label className="check">
          <input type="radio" name="intent" value="direct" checked={intent === 'direct'} disabled={directBlocked || selected?.platform !== 'tiktok'} onChange={() => changed(setIntent)('direct')} />
          Post straight to TikTok.{owner ? '' : ' An owner has to do this.'}
        </label>
        {autoTikTok && noWay && <p className="notice warn" role="status">{owner ? 'This TikTok account posts from Own Your Post. Choose the inbox or a direct post, or download the slides.' : 'Only an owner or admin can send a post on this TikTok account. You can download the slides.'}</p>}
      </fieldset>

      {selected?.platform === 'tiktok' && (
        <fieldset className="stack">
          <legend>TikTok post</legend>
          {live ? (
            <>
              <p>Posting to <strong>{live.nickname || live.username}</strong>{live.username ? ` (@${live.username})` : ''}.</p>
              {live.sample && <p className="notice warn">Practice mode: these privacy choices are an example, not a live answer from TikTok.</p>}
              {live.maxVideoPostDurationSec != null && <p className="muted">These are photos, so the {live.maxVideoPostDurationSec}-second video limit on this account does not apply.</p>}
            </>
          ) : (
            <p className="notice warn" role="status">{creator && !creator.ok ? creator.message : 'Choose a TikTok account to load its settings.'}</p>
          )}

          <label>Who can see a direct post
            <select name="privacy" value={privacy} onChange={(e) => changed(setPrivacy)(e.target.value)}>
              <option value="">Choose</option>
              {choices.map((option) => <option key={option} value={option}>{PRIVACY_LABEL[option] ?? option}</option>)}
            </select>
          </label>
          <p className="muted">No audience is selected until you pick one. TikTok does not allow a default.</p>
          {branded && <p className="muted">Branded content visibility cannot be set to private.</p>}

          <label className="check">
            <input type="checkbox" name="allow_comment" checked={allowComment && !commentLocked} disabled={commentLocked} onChange={(e) => changed(setAllowComment)(e.target.checked)} />
            Allow comments{commentLocked ? ' (turned off on this TikTok account)' : ''}
          </label>

          <label className="check">
            <input type="checkbox" name="commercial" checked={commercial} onChange={(e) => { changed(setCommercial)(e.target.checked); if (!e.target.checked) { setYourBrand(false); setBranded(false); } }} />
            Disclose commercial content
          </label>
          {commercial && (
            <>
              <p className="muted">You need to indicate if your content promotes yourself, a third party, or both.</p>
              <label className="check"><input type="checkbox" name="your_brand" checked={yourBrand} onChange={(e) => changed(setYourBrand)(e.target.checked)} /> Your brand</label>
              <label className="check"><input type="checkbox" name="branded" checked={branded} onChange={(e) => { changed(setBranded)(e.target.checked); if (e.target.checked && privacy === 'SELF_ONLY') setPrivacy(''); }} /> Branded content</label>
              {yourBrand && !branded && <p>TikTok will label this Promotional content.</p>}
              {branded && <p>TikTok will label this Paid partnership.</p>}
            </>
          )}

          <label className="check"><input type="checkbox" name="synthetic" checked={synthetic} onChange={(e) => changed(setSynthetic)(e.target.checked)} /> Ask TikTok to add a synthetic-content label. Off unless you tick it.</label>
          <label className="check"><input type="checkbox" name="consent" value={consentFor || 'on'} checked={consent} onChange={(e) => { setConsent(e.target.checked); setConsentFor(e.target.checked ? shownRevision() : ''); }} /> I approve this exact post.</label>
          <p>{consentLine}</p>
          <p className="muted">TikTok can take a few minutes to finish. Own Your Post will show the status here after it is sent. Nothing is uploaded until you schedule this post.</p>
        </fieldset>
      )}

      <div className="row">
        <label>Date<input type="date" name="date" /></label>
        <label>Time<input type="time" name="time" /> <span className="hint">{timezone.replace(/_/g, ' ')}</span></label>
        <label className="check"><input type="checkbox" name="when" value="draft" /> Save as a draft, no time</label>
      </div>
      {requireChild && (
        <label className="check"><input type="checkbox" name="child_ok" /> A parent said yes for any child in these pictures.</label>
      )}
      <button
        type="submit"
        disabled={scheduleBlocked}
        title={commercialIncomplete ? 'You need to indicate if your content promotes yourself, a third party, or both.' : undefined}
      >Schedule</button>
    </div>
  );
}

'use client';

import { useState, useTransition } from 'react';
import { useFormStatus } from 'react-dom';
import { matchedText, type Reworded } from '@/lib/match-wording';
import { rewordWithoutLinks } from '../reword-action';

// "Match the others" for a post whose link is part of a sentence: X's words are reworded first, shown here, and
// saved only once the person agrees. Use inside the matchOthers <form>.
export function MatchReworded({ workspaceId, main, label, note }: { workspaceId: string; main: string; label: string; note: string }) {
  const [reworded, setReworded] = useState<Reworded | null>(null);
  const [failed, setFailed] = useState(false);
  const [working, start] = useTransition();
  const { pending } = useFormStatus();
  const words = reworded && matchedText('x', main, reworded);
  const ask = () => start(async () => {
    const got = await rewordWithoutLinks(workspaceId, main).catch(() => null);
    setFailed(!got || matchedText('x', main, got) === null);
    setReworded(got);
  });
  if (!words) {
    return (
      <span className="confirm">
        <button type="button" className="secondary sm" onClick={ask} disabled={working}>{working ? 'Taking the link out…' : label}</button>
        {failed && <span role="alert">The link is part of a sentence, and rewording it didn’t work just now. Nothing changed. Try again, or press Edit to write X’s words.</span>}
      </span>
    );
  }
  return (
    <span className="confirm">
      <input type="hidden" name="reworded" value={JSON.stringify(reworded)} />
      <span role="alert" style={{ whiteSpace: 'pre-line' }}>The link was part of a sentence, so X’s words were reworded. X will say: “{words}”{note}</span>
      <button type="submit" className="sm" disabled={pending} autoFocus>{pending ? 'Working…' : 'Yes, match'}</button>
      <button type="button" className="secondary sm" onClick={ask} disabled={pending || working}>{working ? 'Rewording…' : 'Try other words'}</button>
      <button type="button" className="secondary sm" onClick={() => setReworded(null)} disabled={pending || working}>Keep its own wording</button>
    </span>
  );
}

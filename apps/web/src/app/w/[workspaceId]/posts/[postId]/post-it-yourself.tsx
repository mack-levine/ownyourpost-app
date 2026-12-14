'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Icon } from '@/app/ui/icons';
import { postItYourself } from './actions';

/**
 * One press: copies the words, makes this account's post the owner's turn (so Own Your Post won't also post
 * it), opens the platform with the words filled in where it can, and saves the photos. The owner presses
 * Post there, then marks it posted here.
 */
export function PostItYourself({ workspaceId, postId, targetId, caption, platform, label = 'Post it yourself', small, secondary }: {
  workspaceId: string; postId: string; targetId: string; caption: string; platform: string; label?: string; small?: boolean; secondary?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean; url?: string } | null>(null);

  async function go() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    // Both started inside the press, while the browser still counts it as one: copying, and the new tab,
    // which is pointed at the platform only once nothing else can post it.
    const copied = (navigator.clipboard?.writeText(caption) ?? Promise.reject(new Error('no clipboard'))).then(() => true, () => false);
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
      const r = await postItYourself(workspaceId, postId, targetId);
      if (!r.ok || !r.url) {
        tab?.close();
        setNote({ text: r.message ?? 'That did not work. Nothing was opened.', bad: true });
        return;
      }
      if (tab) tab.location.href = r.url;
      for (const f of r.files ?? []) {
        const a = document.createElement('a');
        a.href = f.url;
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      const n = r.files?.length ?? 0;
      // The post may have been edited since this page loaded: copy the words the hand-off accepted.
      const ok = r.text === undefined || r.text === caption ? await copied
        : await (navigator.clipboard?.writeText(r.text) ?? Promise.reject(new Error('no clipboard'))).then(() => true, () => false);
      const words = r.filled ? `${platform} opened with the words filled in.` : ok ? `Words copied. Paste them into ${platform}.` : `Copy the words from the post, then paste them into ${platform}.`;
      const media = n ? ` Saving ${n === 1 ? 'the photo' : `${n} photos`}: add ${n === 1 ? 'it' : 'them'} to the post.` : '';
      const lost = r.missing ? ` ${r.missing === 1 ? 'One photo' : `${r.missing} photos`} couldn’t be saved just now: press the button again, or use Save on the post.` : '';
      setNote({ text: `${words}${media}${lost} Press Post there, then mark it as posted here.`, bad: !!r.missing, url: tab ? undefined : r.url });
      router.refresh();
    } catch {
      tab?.close();
      setNote({ text: 'That did not work. Nothing was opened. Refresh and try again.', bad: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="stack" style={{ gap: 6 }}>
      <button type="button" className={[secondary ? 'secondary' : '', small ? 'sm' : ''].join(' ').trim() || undefined} onClick={go} disabled={busy} aria-busy={busy}>
        <Icon name="external" size={small ? 15 : 18} /> {busy ? 'Opening…' : label}
      </button>
      {note && (
        <span className={note.bad ? 'notice warn small' : 'muted'} role="status">
          {note.text}
          {note.url && <> <a href={note.url} target="_blank" rel="noopener noreferrer">Open {platform}</a></>}
        </span>
      )}
    </span>
  );
}

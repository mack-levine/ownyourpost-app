'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '@/app/ui/icons';
import { postItYourself } from './actions';

const noun = (files: { name: string }[]) => {
  const v = files.filter((f) => f.name.startsWith('video')).length;
  const p = files.length - v;
  return [p ? (p === 1 ? 'the photo' : `${p} photos`) : '', v ? (v === 1 ? 'the video' : `${v} videos`) : ''].filter(Boolean).join(' and ');
};

/**
 * One press: copies the words, makes this account's post the owner's turn (so Own Your Post won't also post
 * it), opens the platform with the words filled in where it can, and saves the photos and videos. The owner
 * presses Post there, then marks it posted here.
 *
 * A platform's share link carries words only, never files. So on a phone that can share files, a post with
 * photos or a video goes through the phone's share sheet instead, which hands the app the words and the files
 * together.
 */
export function PostItYourself({ workspaceId, postId, targetId, caption, platform, label = 'Post it yourself', small, secondary, hasMedia }: {
  workspaceId: string; postId: string; targetId: string; caption: string; platform: string; label?: string; small?: boolean; secondary?: boolean; hasMedia?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean; url?: string } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [ready, setReady] = useState<{ files: File[]; text: string; url: string } | null>(null);

  // Only touch phones: a computer's share sheet rarely lists the platform's app.
  useEffect(() => {
    if (!hasMedia || !window.matchMedia('(pointer: coarse)').matches) return;
    try { setSheet(!!navigator.canShare?.({ files: [new File([''], 'video.mp4', { type: 'video/mp4' })] })); } catch { setSheet(false); }
  }, [hasMedia]);

  async function copy(text: string) {
    return (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))).then(() => true, () => false);
  }

  function save(files: { url: string; name: string }[]) {
    for (const f of files) {
      const a = document.createElement('a');
      a.href = f.url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  }

  // Phone path, press one: hand it off and fetch the files. Fetching takes longer than a browser lets a press
  // count, so the share sheet opens on press two.
  async function prepare() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    const copied = copy(caption);
    try {
      const r = await postItYourself(workspaceId, postId, targetId);
      if (!r.ok || !r.url) { setNote({ text: r.message ?? 'That did not work. Nothing was opened.', bad: true }); return; }
      const text = r.text ?? caption;
      if (text !== caption) await copy(text); else await copied;
      const files = await Promise.all((r.files ?? []).map(async (f) => {
        const res = await fetch(f.url);
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        return new File([blob], f.name, { type: blob.type });
      })).catch(() => null);
      // Never share a post with a file missing: the owner would publish it incomplete.
      if (r.missing || !files?.length || !navigator.canShare?.({ files, text })) {
        save(r.files ?? []);
        const n = r.files?.length ?? 0;
        const lost = r.missing ? ` ${r.missing === 1 ? 'One file' : `${r.missing} files`} couldn’t be fetched just now: press the button again, or use Save on the post.` : '';
        setNote({ text: `Words copied.${n ? ` Saving ${noun(r.files!)}: add ${n === 1 ? 'it' : 'them'} to the post in ${platform}.` : ''}${lost} Press Post there, then mark it as posted here.`, bad: !!r.missing, url: r.url });
        return;
      }
      // No refresh here: it would swap this button for the "your turn" one and drop the fetched files.
      setReady({ files, text, url: r.url });
    } catch {
      setNote({ text: 'That did not work. Nothing was opened. Refresh and try again.', bad: true });
    } finally {
      setBusy(false);
    }
  }

  async function share() {
    if (!ready) return;
    try {
      await navigator.share({ files: ready.files, text: ready.text });
      setNote({ text: `If ${platform} left the words out, paste them: they are copied. Press Post there, then mark it as posted here.` });
      setReady(null);
      router.refresh(); // now it is safe: shows "Mark as posted" for an account that was automatic
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return; // closed the sheet: the button stays for another try
      setNote({ text: `The share sheet didn’t open. The words are copied: open ${platform} and add the files from the post.`, bad: true, url: ready.url });
    }
  }

  async function go() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    // Both started inside the press, while the browser still counts it as one: copying, and the new tab,
    // which is pointed at the platform only once nothing else can post it.
    const copied = copy(caption);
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
      save(r.files ?? []);
      const n = r.files?.length ?? 0;
      // The post may have been edited since this page loaded: copy the words the hand-off accepted.
      const ok = r.text === undefined || r.text === caption ? await copied : await copy(r.text);
      const words = r.filled ? `${platform} opened with the words filled in.` : ok ? `Words copied. Paste them into ${platform}.` : `Copy the words from the post, then paste them into ${platform}.`;
      // A share link can't carry files, so they land in Downloads for the owner to drag in.
      const media = n ? ` Saving ${noun(r.files!)} to your downloads: drag ${n === 1 ? 'it' : 'them'} into the ${platform} post.` : '';
      const lost = r.missing ? ` ${r.missing === 1 ? 'One file' : `${r.missing} files`} couldn’t be saved just now: press the button again, or use Save on the post.` : '';
      setNote({ text: `${words}${media}${lost} Press Post there, then mark it as posted here.`, bad: !!r.missing, url: tab ? undefined : r.url });
      router.refresh();
    } catch {
      tab?.close();
      setNote({ text: 'That did not work. Nothing was opened. Refresh and try again.', bad: true });
    } finally {
      setBusy(false);
    }
  }

  const cls = [secondary ? 'secondary' : '', small ? 'sm' : ''].join(' ').trim() || undefined;
  return (
    <span className="stack" style={{ gap: 6 }}>
      {ready ? (
        <button type="button" className={cls} onClick={share}>
          <Icon name="external" size={small ? 15 : 18} /> Share to {platform}
        </button>
      ) : (
        <button type="button" className={cls} onClick={sheet ? prepare : go} disabled={busy} aria-busy={busy}>
          <Icon name="external" size={small ? 15 : 18} /> {busy ? (sheet ? 'Getting the files…' : 'Opening…') : label}
        </button>
      )}
      {ready && <span className="muted" role="status">Ready. Press Share to {platform}, then pick {platform} in the list. The words are copied too.</span>}
      {note && (
        <span className={note.bad ? 'notice warn small' : 'muted'} role="status">
          {note.text}
          {note.url && <> <a href={note.url} target="_blank" rel="noopener noreferrer">Open {platform}</a></>}
        </span>
      )}
    </span>
  );
}

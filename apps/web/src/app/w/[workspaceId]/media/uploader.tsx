'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Icon } from '@/app/ui/icons';
import { MEDIA_ACCEPT, prepareMedia, uploadMedia } from '@/lib/upload-client';

/** Add photos and videos to the library by dropping them here or choosing them from this device. */
export function Uploader({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'bad'; text: string }>({ kind: 'idle', text: '' });
  const [over, setOver] = useState(false);
  const busy = status.kind === 'busy';

  async function upload(all: File[]) {
    const files = all.filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/') || /\.(heic|heif)$/i.test(f.name));
    if (!files.length) return setStatus({ kind: 'bad', text: 'Those are not photos or videos.' });
    let saved = 0;
    try {
      for (const [i, file] of files.entries()) {
        const count = files.length > 1 ? ` (${i + 1} of ${files.length})` : '';
        setStatus({ kind: 'busy', text: `Uploading ${file.name}${count}…` });
        await uploadMedia(workspaceId, await prepareMedia(file), (p) => setStatus({ kind: 'busy', text: `Uploading ${file.name}${count}: ${p}%` }));
        saved++;
      }
      setStatus({ kind: 'ok', text: saved === 1 ? 'Saved.' : `${saved} saved.` });
    } catch (e) {
      setStatus({ kind: 'bad', text: (saved ? `${saved} saved, then: ` : '') + (e as Error).message });
    }
    router.refresh();
  }

  return (
    <section className="card" aria-label="Upload photos and videos">
      <div
        className={`dropzone${over ? ' over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!busy) setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) void upload([...e.dataTransfer.files]); }}
      >
        <Icon name="upload" size={24} />
        <strong style={{ color: 'var(--ink)' }}>Drop photos or videos here</strong>
        <label className="button secondary sm" style={{ flexDirection: 'row' }}>
          Choose from this device
          <input
            type="file" multiple accept={MEDIA_ACCEPT} disabled={busy}
            onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; if (files.length) void upload(files); e.currentTarget.value = ''; }}
          />
        </label>
        <span className="small">Photos are resized to 2048 pixels and their location data is removed. Videos up to 50 MB are kept as they are, for posting by hand.</span>
      </div>
      <div role="status" aria-live="polite">
        {status.kind !== 'idle' && <p className={`notice ${status.kind === 'bad' ? 'bad' : status.kind === 'ok' ? 'ok' : 'info'}`}>{status.text}</p>}
      </div>
    </section>
  );
}

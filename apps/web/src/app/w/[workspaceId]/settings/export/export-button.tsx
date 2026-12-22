'use client';

// Builds the export in the browser: asks the server for each file (and each page of a long one), fetches each photo
// and video from its one-hour link, and zips it all (stored, not compressed) with lib/zip.ts.
import { useState } from 'react';
import { sheetFile } from '@/lib/export-parts';
import { ZipWriter } from '@/lib/zip';

interface Business { id: string; name: string }

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'business';
const mb = (n: number) => `${Math.round(n / 100_000) / 10} MB`;

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store' });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? 'The export could not be read. Try again.');
  return body as T;
}

async function getText(url: string): Promise<string> {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('The export could not be read. Try again.');
  return r.text();
}

export function ExportButton({ current, others }: { current: Business; others: Business[] }) {
  const [all, setAll] = useState(false);
  const [media, setMedia] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  let missed = 0;

  async function addBusiness(zip: ZipWriter, b: Business, folder: string) {
    const base = `/w/${b.id}/settings/export/data`;
    const { files } = await getJson<{ files: { i: number; file: string }[] }>(`${base}?part=list`);
    const missing: string[] = [];
    for (const f of files) {
      setStatus(`${b.name}: ${f.file}`);
      const rows: unknown[] = [];
      for (let c: string | null = '0:0'; c !== null; ) {
        const r: { rows: unknown[]; next: string | null; missing?: boolean } = await getJson(`${base}?part=${f.i}&c=${encodeURIComponent(c)}`);
        rows.push(...r.rows);
        if (r.missing) missing.push(f.file);
        c = r.next;
      }
      await zip.add(`${folder}${f.file}`, JSON.stringify(rows, null, 2));
    }
    setStatus(`${b.name}: results/posts_sent.csv`);
    const sheet: string[] = [];
    for (let from: string | null = '0'; from; ) {
      const csv: Response = await fetch(`${base}?part=csv&from=${from}`, { cache: 'no-store' });
      if (!csv.ok) throw new Error('The posts spreadsheet could not be read. Try again.');
      sheet.push(await csv.text());
      from = csv.headers.get('x-export-next') || null;
    }
    await zip.add(`${folder}results/posts_sent.csv`, sheetFile(sheet));
    await zip.add(`${folder}README.txt`, await getText(`${base}?part=readme&missing=${encodeURIComponent(missing.join(','))}`));
    if (!media) return;
    const { media: list, failed: unsigned } = await getJson<{ media: { path: string; url: string; bytes: number | null }[]; failed: string[] }>(`${base}?part=media`);
    const failed: string[] = [...unsigned];
    for (const [i, m] of list.entries()) {
      setStatus(`${b.name}: photos and videos, ${i + 1} of ${list.length} (${mb(zip.bytes)} so far)`);
      try {
        const r = await fetch(m.url);
        if (!r.ok) throw new Error(String(r.status));
        await zip.add(`${folder}${m.path}`, await r.blob());
      } catch {
        failed.push(m.path);
      }
    }
    missed += failed.length;
    if (failed.length) await zip.add(`${folder}media/NOT_INCLUDED.txt`, `These files could not be downloaded this time. Export again to try them again.\r\n${failed.join('\r\n')}\r\n`);
  }

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const zip = new ZipWriter();
      missed = 0;
      const list = all ? [current, ...others] : [current];
      for (const b of list) await addBusiness(zip, b, list.length > 1 ? `${slug(b.name)}-${b.id.slice(0, 8)}/` : '');
      setStatus('Finishing the file');
      const blob = zip.finish();
      const name = `own-your-post-${list.length > 1 ? 'all-businesses' : slug(current.name)}-${new Date().toISOString().slice(0, 10)}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus(`Done: ${name} (${mb(blob.size)}). Check your downloads.${missed ? ` ${missed} photo or video file${missed === 1 ? '' : 's'} could not be included; media/NOT_INCLUDED.txt in the file lists them.` : ''}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The export stopped. Try again.');
      setStatus(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {others.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={all} disabled={busy} onChange={(e) => setAll(e.target.checked)} />
          All {others.length + 1} businesses I own or run, each in its own folder
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={media} disabled={busy} onChange={(e) => setMedia(e.target.checked)} />
        Include the photo and video files (bigger, slower)
      </label>
      <div className="row"><button type="button" onClick={run} disabled={busy}>{busy ? 'Exporting…' : 'Download everything'}</button></div>
      {status && <p className="muted" role="status">{status}</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}
    </div>
  );
}

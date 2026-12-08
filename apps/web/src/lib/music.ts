// Music an owner can mix into a video. Searched on Openverse (docs/platforms/music-and-audio.md) and kept to
// licenses that allow business use and changes without binding the owner's own video: CC0 and CC BY.
// Only Freesound's file host is used, because it is the one that lets a browser read the file to mix it.

export type MusicLicense = 'cc0' | 'by';

export interface MusicTrack {
  id: string;
  title: string;
  creator: string;
  license: MusicLicense;
  licenseVersion: string;
  licenseUrl: string;
  /** The track's own page, for the credit and for the owner to check. */
  pageUrl: string;
  /** A direct audio file the browser can fetch and decode. */
  audioUrl: string;
  durationMs: number;
}

export const OPENVERSE_AUDIO = 'https://api.openverse.org/v1/audio/';
/** The only host whose files the browser may read across sites (checked 2026-12-04). */
export const AUDIO_HOSTS = new Set(['cdn.freesound.org']);
/** Shorter clips are mostly sound effects, not music. */
export const MIN_TRACK_MS = 10_000;
export const MAX_QUERY = 80;
export const PAGE_SIZE = 20;

/** The Openverse search address for a few words, or null when there is nothing to search for. */
export function searchUrl(query: string): URL | null {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
  if (!q) return null;
  const url = new URL(OPENVERSE_AUDIO);
  url.searchParams.set('q', q);
  url.searchParams.set('license', 'cc0,by');
  url.searchParams.set('source', 'freesound');
  url.searchParams.set('page_size', String(PAGE_SIZE));
  url.searchParams.set('format', 'json');
  return url;
}

const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function httpsUrl(v: unknown, hosts?: Set<string>): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:') return null;
    if (hosts && !hosts.has(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** One Openverse result as a track we can use, or null when its license, file or length rules it out. */
export function toTrack(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const license = r.license;
  if (license !== 'cc0' && license !== 'by') return null;
  const id = text(r.id, 64);
  const audioUrl = httpsUrl(r.url, AUDIO_HOSTS);
  const licenseUrl = httpsUrl(r.license_url);
  const pageUrl = httpsUrl(r.foreign_landing_url);
  const durationMs = typeof r.duration === 'number' && Number.isFinite(r.duration) ? Math.round(r.duration) : 0;
  if (!id || !audioUrl || !licenseUrl || !pageUrl || durationMs < MIN_TRACK_MS) return null;
  return {
    id, audioUrl, licenseUrl, pageUrl, durationMs, license,
    title: text(r.title) || 'Untitled',
    creator: text(r.creator, 120) || 'Unknown',
    licenseVersion: text(r.license_version, 10) || (license === 'cc0' ? '1.0' : '4.0'),
  };
}

export function toTracks(body: unknown): MusicTrack[] {
  const results = body && typeof body === 'object' ? (body as { results?: unknown }).results : null;
  if (!Array.isArray(results)) return [];
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const raw of results) {
    const t = toTrack(raw);
    if (t && !seen.has(t.id)) { seen.add(t.id); out.push(t); }
  }
  return out;
}

/**
 * The line CC BY asks for, added to the end of the caption: title, creator, where it came from, the license
 * and its address, and that it was changed (it is cut, mixed and faded). CC0 asks for none.
 */
export function creditLine(t: Pick<MusicTrack, 'license' | 'licenseVersion' | 'title' | 'creator' | 'pageUrl' | 'licenseUrl'>): string | null {
  if (t.license !== 'by') return null;
  return `Music: "${t.title}" by ${t.creator} (${t.pageUrl}), edited, CC BY ${t.licenseVersion} ${t.licenseUrl}`;
}

/** Adds the credit to a caption, or puts it back after the owner swaps tracks. Other wording is left alone. */
export function withCredit(caption: string, oldCredit: string | null, newCredit: string | null): string {
  let out = caption;
  if (oldCredit && out.includes(oldCredit)) out = out.replace(oldCredit, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  if (newCredit && !out.includes(newCredit)) out = out.trim() ? `${out.trimEnd()}\n\n${newCredit}` : newCredit;
  return out;
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

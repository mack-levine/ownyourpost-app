import { randomUUID } from 'node:crypto';
import type { MediaKind } from './specs';
import { originalKey, sanitizeFilename } from './storage';

export { sanitizeFilename };

export const MIME_ALLOWLIST: Readonly<Record<string, { kind: MediaKind; exts: string[] }>> = {
  'image/jpeg': { kind: 'image', exts: ['jpg', 'jpeg'] },
  'image/png': { kind: 'image', exts: ['png'] },
  'image/webp': { kind: 'image', exts: ['webp'] },
  'image/heic': { kind: 'image', exts: ['heic', 'heif'] },
  'image/heif': { kind: 'image', exts: ['heic', 'heif'] },
  'image/gif': { kind: 'image', exts: ['gif'] },
  'video/mp4': { kind: 'video', exts: ['mp4', 'm4v'] },
  'video/quicktime': { kind: 'video', exts: ['mov', 'qt'] },
  'video/webm': { kind: 'video', exts: ['webm'] },
};

const MiB = 1024 * 1024;

export interface UploadLimits {
  maxVideoBytes: number;
  maxImageBytes: number;
  /** Files below this go up in one PUT; at or above it, multipart. */
  multipartThreshold: number;
  minPartSize: number;
  maxParts: number;
}

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  maxVideoBytes: 4 * 1024 * MiB,
  maxImageBytes: 50 * MiB,
  multipartThreshold: 64 * MiB,
  minPartSize: 8 * MiB,
  maxParts: 10_000,
};

export interface UploadRequest { workspaceId: string; filename: string; mime: string; bytes: number; assetId?: string }

export type UploadPlan = {
  assetId: string;
  key: string;
  filename: string;
  mime: string;
  kind: MediaKind;
  bytes: number;
} & ({ method: 'single' } | { method: 'multipart'; partSize: number; partCount: number });

export type UploadErrorCode = 'mime_not_allowed' | 'extension_mismatch' | 'too_large' | 'empty' | 'type_mismatch';
export type UploadResult = { ok: true; plan: UploadPlan } | { ok: false; error: { code: UploadErrorCode; message: string } };

const fail = (code: UploadErrorCode, message: string): UploadResult => ({ ok: false, error: { code, message } });

export function planUpload(req: UploadRequest, limits: Partial<UploadLimits> = {}): UploadResult {
  const l = { ...DEFAULT_UPLOAD_LIMITS, ...limits };
  const mime = req.mime.toLowerCase().split(';')[0]?.trim() ?? '';
  const allowed = MIME_ALLOWLIST[mime];
  if (!allowed) return fail('mime_not_allowed', `${req.mime} is not an accepted file type`);
  if (!Number.isSafeInteger(req.bytes) || req.bytes <= 0) return fail('empty', 'file is empty');
  const max = allowed.kind === 'video' ? l.maxVideoBytes : l.maxImageBytes;
  if (req.bytes > max) return fail('too_large', `${allowed.kind} files can be up to ${Math.floor(max / MiB)} MB`);
  let filename = sanitizeFilename(req.filename);
  const dot = filename.lastIndexOf('.');
  if (dot === -1) filename = `${filename}.${allowed.exts[0]}`;
  else if (!allowed.exts.includes(filename.slice(dot + 1))) return fail('extension_mismatch', `.${filename.slice(dot + 1)} does not match ${mime}`);
  const assetId = req.assetId ?? randomUUID();
  const base = { assetId, key: originalKey(req.workspaceId, assetId, filename), filename, mime, kind: allowed.kind, bytes: req.bytes };
  if (req.bytes < l.multipartThreshold) return { ok: true, plan: { ...base, method: 'single' } };
  // Smallest whole-MiB part size >= minPartSize that keeps the count within maxParts.
  const partSize = Math.max(l.minPartSize, Math.ceil(req.bytes / l.maxParts / MiB) * MiB);
  return { ok: true, plan: { ...base, method: 'multipart', partSize, partCount: Math.ceil(req.bytes / partSize) } };
}

// ---------- Magic bytes ----------

const ascii = (b: Uint8Array, start: number, len: number) =>
  b.length >= start + len ? String.fromCharCode(...b.subarray(start, start + len)) : '';
const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
const MP4_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'dash', 'mmp4', 'MSNV', 'XAVC', 'f4v ']);
const QT_ATOMS = new Set(['moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

/**
 * Identifies an accepted file type from its first bytes (64 or more is plenty). Returns null for anything else.
 * No dependency; covers the MIME_ALLOWLIST formats.
 */
export function sniffFileType(b: Uint8Array): string | null {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp';
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) {
    // EBML: WebM declares DocType "webm"; plain Matroska is not accepted.
    return ascii(b, 0, Math.min(b.length, 64)).includes('webm') ? 'video/webm' : null;
  }
  if (ascii(b, 4, 4) === 'ftyp') {
    const size = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0);
    const major = ascii(b, 8, 4);
    const compat: string[] = [];
    for (let o = 16; o + 4 <= Math.min(size, b.length); o += 4) compat.push(ascii(b, o, 4));
    const brands = [major, ...compat];
    if (brands.includes('avif') || brands.includes('avis')) return null;
    if (major === 'qt  ') return 'video/quicktime';
    if (HEIF_BRANDS.has(major)) return 'image/heic';
    if (brands.some((x) => MP4_BRANDS.has(x))) return 'video/mp4';
    if (brands.some((x) => HEIF_BRANDS.has(x))) return 'image/heic';
    if (brands.includes('qt  ')) return 'video/quicktime';
    return null;
  }
  // Older QuickTime files have no ftyp and start with another top-level atom.
  if (QT_ATOMS.has(ascii(b, 4, 4))) return 'video/quicktime';
  return null;
}

const family = (m: string) =>
  m === 'video/quicktime' ? 'video/mp4' : m === 'image/heif' ? 'image/heic' : m;

/**
 * Rejects a file whose content does not match its declared type (for example a PNG renamed to .jpg).
 * MP4 and MOV share a container, so either declared type accepts the other.
 */
export function checkFileType(declaredMime: string, firstBytes: Uint8Array): { ok: true; sniffed: string } | { ok: false; error: { code: 'type_mismatch'; message: string } } {
  const sniffed = sniffFileType(firstBytes);
  const declared = declaredMime.toLowerCase().split(';')[0]?.trim() ?? '';
  if (sniffed && family(sniffed) === family(declared)) return { ok: true, sniffed };
  return { ok: false, error: { code: 'type_mismatch', message: `file content is ${sniffed ?? 'not an accepted type'}, not ${declared}` } };
}

// ---------- Scanning ----------

// Virus scanning is out of scope for M2. The hook exists so a scanner can be plugged in later;
// the default reports 'not_scanned' and lets the file through.
export type ScanStatus = 'not_scanned' | 'clean' | 'infected' | 'error';

export interface ScanHook {
  scan(input: { key: string; mime: string; bytes: number }): Promise<{ status: ScanStatus; detail?: string }>;
}

export const notScanned: ScanHook = { scan: async () => ({ status: 'not_scanned' }) };

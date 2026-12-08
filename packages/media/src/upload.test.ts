import { describe, expect, it } from 'vitest';
import { checkFileType, notScanned, planUpload, sanitizeFilename, sniffFileType } from './upload';

const MiB = 1024 * 1024;
const ws = 'ws_1';
const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const ftyp = (major: string, ...compat: string[]) => {
  const size = 16 + 4 * compat.length;
  return bytes([0, 0, 0, size], 'ftyp', major, [0, 0, 0, 0], compat.join(''), [0, 0, 0, 8], 'mdat');
};

const SAMPLES: Record<string, Uint8Array> = {
  'image/jpeg': bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], 'JFIF'),
  'image/png': bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 'IHDR'),
  'image/gif': bytes('GIF89a', [1, 0, 1, 0]),
  'image/webp': bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '),
  'image/heic': ftyp('heic', 'mif1', 'heic'),
  'video/mp4': ftyp('isom', 'isom', 'iso2', 'avc1', 'mp41'),
  'video/quicktime': ftyp('qt  ', 'qt  '),
  'video/webm': bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0x42, 0x82, 0x84], 'webm'),
};

describe('planUpload', () => {
  it('uses a single PUT under 64 MB', () => {
    const r = planUpload({ workspaceId: ws, filename: 'Clip.MP4', mime: 'video/mp4', bytes: 10 * MiB });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.plan).toMatchObject({ method: 'single', filename: 'Clip.mp4', kind: 'video' });
    expect(r.plan.key).toBe(`ws/${ws}/originals/${r.plan.assetId}/Clip.mp4`);
  });

  it('uses multipart at and above the threshold, with 8 MB+ parts and at most 10,000 parts', () => {
    const r = planUpload({ workspaceId: ws, filename: 'big.mov', mime: 'video/quicktime', bytes: 64 * MiB, assetId: 'a1' });
    expect(r.ok && r.plan).toMatchObject({ method: 'multipart', partSize: 8 * MiB, partCount: 8, key: 'ws/ws_1/originals/a1/big.mov' });
    const huge = planUpload({ workspaceId: ws, filename: 'huge.mp4', mime: 'video/mp4', bytes: 200 * 1024 * MiB }, { maxVideoBytes: 1024 * 1024 * MiB });
    if (!huge.ok || huge.plan.method !== 'multipart') throw new Error('expected multipart');
    expect(huge.plan.partSize).toBeGreaterThanOrEqual(8 * MiB);
    expect(huge.plan.partCount).toBeLessThanOrEqual(10_000);
    expect(huge.plan.partSize * huge.plan.partCount).toBeGreaterThanOrEqual(200 * 1024 * MiB);
  });

  it('rejects bad mime, oversize, empty and mismatched extensions', () => {
    const code = (r: ReturnType<typeof planUpload>) => (r.ok ? 'ok' : r.error.code);
    expect(code(planUpload({ workspaceId: ws, filename: 'a.exe', mime: 'application/x-msdownload', bytes: 10 }))).toBe('mime_not_allowed');
    expect(code(planUpload({ workspaceId: ws, filename: 'a.svg', mime: 'image/svg+xml', bytes: 10 }))).toBe('mime_not_allowed');
    expect(code(planUpload({ workspaceId: ws, filename: 'a.jpg', mime: 'image/jpeg', bytes: 51 * MiB }))).toBe('too_large');
    expect(code(planUpload({ workspaceId: ws, filename: 'a.mp4', mime: 'video/mp4', bytes: 4 * 1024 * MiB + 1 }))).toBe('too_large');
    expect(code(planUpload({ workspaceId: ws, filename: 'a.jpg', mime: 'image/jpeg', bytes: 0 }))).toBe('empty');
    expect(code(planUpload({ workspaceId: ws, filename: 'a.png', mime: 'image/jpeg', bytes: 10 }))).toBe('extension_mismatch');
    expect(code(planUpload({ workspaceId: ws, filename: 'a.jpg', mime: 'image/jpeg', bytes: 50 * MiB }, { maxImageBytes: 60 * MiB }))).toBe('ok');
  });

  it('adds a missing extension', () => {
    const r = planUpload({ workspaceId: ws, filename: 'IMG_0001', mime: 'image/heic', bytes: 100 });
    expect(r.ok && r.plan.filename).toBe('IMG_0001.heic');
  });
});

describe('sanitizeFilename', () => {
  it('strips paths and unsafe characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\me\\Café día #1 (final).JPG')).toBe('Cafe-dia-1-final.jpg');
    expect(sanitizeFilename('.hidden')).toBe('hidden');
    expect(sanitizeFilename('???.mp4')).toBe('file.mp4');
    expect(sanitizeFilename(`${'a'.repeat(300)}.mov`)).toHaveLength(100);
  });
});

describe('sniffFileType', () => {
  it.each(Object.entries(SAMPLES))('detects %s', (mime, b) => {
    expect(sniffFileType(b)).toBe(mime);
  });

  it('detects legacy QuickTime without ftyp and rejects unknown content', () => {
    expect(sniffFileType(bytes([0, 0, 0, 8], 'wide', [0, 0, 0, 8], 'mdat'))).toBe('video/quicktime');
    expect(sniffFileType(bytes('MZ', [0x90, 0, 3, 0, 0, 0, 4, 0]))).toBeNull();
    expect(sniffFileType(bytes('%PDF-1.7'))).toBeNull();
    expect(sniffFileType(ftyp('avif', 'avif', 'mif1'))).toBeNull();
    expect(sniffFileType(ftyp('M4A ', 'M4A '))).toBeNull();
    expect(sniffFileType(bytes([0x1a, 0x45, 0xdf, 0xa3], 'matroska'))).toBeNull();
    expect(sniffFileType(new Uint8Array())).toBeNull();
  });

  it('rejects a renamed file', () => {
    const r = checkFileType('image/jpeg', SAMPLES['image/png']!);
    expect(!r.ok && r.error.code).toBe('type_mismatch');
    expect(checkFileType('video/mp4', bytes('MZ', [0x90, 0])).ok).toBe(false);
    expect(checkFileType('video/mp4', SAMPLES['video/quicktime']!).ok).toBe(true);
    expect(checkFileType('image/jpeg', SAMPLES['image/jpeg']!).ok).toBe(true);
  });
});

it('scan hook defaults to not_scanned', async () => {
  expect(await notScanned.scan({ key: 'k', mime: 'image/jpeg', bytes: 1 })).toEqual({ status: 'not_scanned' });
});

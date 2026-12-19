import { describe, expect, it } from 'vitest';
import { crc32, ZipWriter } from './zip';

// A minimal reader that walks the central directory, as unzip tools do, and checks every file against its checksum.
async function read(zip: Blob): Promise<Map<string, Uint8Array>> {
  const b = new Uint8Array(await zip.arrayBuffer());
  const v = new DataView(b.buffer);
  const endAt = b.length - 22;
  expect(v.getUint32(endAt, true)).toBe(0x06054b50);
  const count = v.getUint16(endAt + 10, true);
  let p = v.getUint32(endAt + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 24, true);
    const n = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + n));
    const local = v.getUint32(p + 42, true);
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(v.getUint16(local + 8, true)).toBe(0);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = b.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, data);
    p += 46 + n;
  }
  return out;
}

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const all = new TextEncoder().encode('hello world');
    expect(crc32(all.subarray(5), crc32(all.subarray(0, 5)))).toBe(crc32(all));
  });
});

describe('ZipWriter', () => {
  it('writes files a reader can open, with UTF-8 names and folders', async () => {
    const z = new ZipWriter(new Date(2026, 11, 19, 10, 30, 0));
    await z.add('README.txt', 'Own Your Post export ✓');
    await z.add('/posts/posts.json', '[{"id":1}]');
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) % 256);
    await z.add('media/clip ü.mp4', new Blob([bytes]));
    await z.add('empty.txt', '');
    const files = await read(z.finish());
    expect([...files.keys()]).toEqual(['README.txt', 'posts/posts.json', 'media/clip ü.mp4', 'empty.txt']);
    expect(new TextDecoder().decode(files.get('README.txt'))).toBe('Own Your Post export ✓');
    expect(files.get('media/clip ü.mp4')).toEqual(bytes);
    expect(files.get('empty.txt')!.length).toBe(0);
  });

  it('refuses a name too long for the format', async () => {
    await expect(new ZipWriter().add('a'.repeat(65_536), 'x')).rejects.toThrow(/too long/);
    await expect(new ZipWriter().add('', 'x')).rejects.toThrow(/too long/);
  });
});

// A small ZIP writer for "Export everything": files are stored as they are (no compression; photos and videos are
// already compressed), so a big export never has to sit in memory as one piece. Safe in the browser.
// Format: PKWARE APPNOTE 6.3.x, sections 4.3.7 (local header), 4.3.12 (central directory), 4.3.16 (end record).

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE), continued from `crc` when a file is read in pieces. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

/** The most a plain ZIP can hold, in bytes and files, without the ZIP64 extension this writer leaves out. */
export const ZIP_MAX_BYTES = 0xffff_fffe;
export const ZIP_MAX_FILES = 0xfffe;

interface Entry { name: Uint8Array; crc: number; size: number; offset: number; time: number; date: number }

function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Collects files and gives back the ZIP as Blob parts. Names are UTF-8 (flag bit 11). */
export class ZipWriter {
  private readonly parts: BlobPart[] = [];
  private readonly entries: Entry[] = [];
  private offset = 0;
  private readonly when: { time: number; date: number };

  constructor(now = new Date()) { this.when = dosTime(now); }

  get bytes(): number { return this.offset; }

  /** Adds one file. `data` is read once, in pieces, to work out its checksum. */
  async add(path: string, data: Blob | Uint8Array | string): Promise<void> {
    const name = new TextEncoder().encode(path.replace(/^\/+/, ''));
    const blob = typeof data === 'string' ? new Blob([data]) : data instanceof Blob ? data : new Blob([data as BlobPart]);
    if (!name.length || name.length > 0xffff) throw new Error(`A file name in the export is too long: ${path.slice(0, 80)}…`);
    if (this.entries.length >= ZIP_MAX_FILES) throw new Error('Too many files for one export.');
    if (this.offset + 30 + name.length + blob.size + 46 + name.length + 22 > ZIP_MAX_BYTES) throw new Error('The export is over 4 GB. Export one business at a time, or leave out photos and videos.');
    let crc = 0;
    const CHUNK = 8 * 1024 * 1024;
    for (let at = 0; at < blob.size; at += CHUNK) crc = crc32(new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer()), crc);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);                 // version needed: 2.0
    head.setUint16(6, 0x0800, true);             // UTF-8 names
    head.setUint16(8, 0, true);                  // stored
    head.setUint16(10, this.when.time, true);
    head.setUint16(12, this.when.date, true);
    head.setUint32(14, crc, true);
    head.setUint32(18, blob.size, true);
    head.setUint32(22, blob.size, true);
    head.setUint16(26, name.length, true);
    head.setUint16(28, 0, true);
    this.entries.push({ name, crc, size: blob.size, offset: this.offset, ...this.when });
    this.parts.push(head.buffer, name as BlobPart, blob);
    this.offset += 30 + name.length + blob.size;
  }

  /** The finished ZIP. */
  finish(): Blob {
    const start = this.offset;
    let size = 0;
    const dir: BlobPart[] = [];
    for (const e of this.entries) {
      const h = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x02014b50, true);
      h.setUint16(4, 20, true);                  // made by: 2.0
      h.setUint16(6, 20, true);
      h.setUint16(8, 0x0800, true);
      h.setUint16(10, 0, true);
      h.setUint16(12, e.time, true);
      h.setUint16(14, e.date, true);
      h.setUint32(16, e.crc, true);
      h.setUint32(20, e.size, true);
      h.setUint32(24, e.size, true);
      h.setUint16(28, e.name.length, true);
      // extra, comment, disk, internal attributes, external attributes: all zero
      h.setUint32(42, e.offset, true);
      dir.push(h.buffer, e.name as BlobPart);
      size += 46 + e.name.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.entries.length, true);
    end.setUint16(10, this.entries.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, start, true);
    return new Blob([...this.parts, ...dir, end.buffer], { type: 'application/zip' });
  }
}

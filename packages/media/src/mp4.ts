import { open } from 'node:fs/promises';

export interface Atom {
  type: string;
  offset: number;
  size: number;
}

/** Reads the top-level ISO BMFF boxes of a file without loading it. */
export async function topLevelAtoms(path: string): Promise<Atom[]> {
  const fh = await open(path, 'r');
  try {
    const { size: fileSize } = await fh.stat();
    const atoms: Atom[] = [];
    const hdr = Buffer.alloc(16);
    let off = 0;
    while (off + 8 <= fileSize) {
      await fh.read(hdr, 0, 16, off);
      let size = hdr.readUInt32BE(0);
      const type = hdr.toString('latin1', 4, 8);
      if (size === 1) size = Number(hdr.readBigUInt64BE(8));
      else if (size === 0) size = fileSize - off;
      if (size < 8) break;
      atoms.push({ type, offset: off, size });
      off += size;
    }
    return atoms;
  } finally {
    await fh.close();
  }
}

/** True when moov precedes mdat, so playback can start before the whole file downloads. */
export async function isFaststart(path: string): Promise<boolean> {
  const types = (await topLevelAtoms(path)).map((a) => a.type);
  const moov = types.indexOf('moov');
  const mdat = types.indexOf('mdat');
  return moov !== -1 && mdat !== -1 && moov < mdat;
}

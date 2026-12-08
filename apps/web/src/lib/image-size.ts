// Width and height of a PNG or JPEG, read from the file's own header. Returns null for anything else
// or a file too damaged to say.

export interface ImageInfo { mime: 'image/png' | 'image/jpeg'; width: number; height: number }

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Start-of-frame markers carry the size; C4 (huffman table), C8 (reserved) and CC (arithmetic table) do not.
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function imageInfo(b: Uint8Array): ImageInfo | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && PNG_SIGNATURE.every((v, i) => b[i] === v)) {
    // The first chunk must be IHDR: length (4), "IHDR" (4), width (4), height (4).
    if (String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!) !== 'IHDR') return null;
    const width = dv.getUint32(16);
    const height = dv.getUint32(20);
    // The PNG spec caps each side at 2^31 - 1; anything larger is a damaged or hostile file.
    const fits = (n: number) => n > 0 && n <= 0x7fffffff;
    return fits(width) && fits(height) ? { mime: 'image/png', width, height } : null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xff) { i++; continue; } // fill byte
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // no length
      if (marker === 0xd9 || marker === 0xda) return null; // end of image or start of scan before any frame
      const len = dv.getUint16(i + 2);
      if (len < 2) return null;
      if (SOF.has(marker)) {
        if (i + 9 > b.length) return null;
        const height = dv.getUint16(i + 5);
        const width = dv.getUint16(i + 7);
        return width > 0 && height > 0 ? { mime: 'image/jpeg', width, height } : null;
      }
      i += 2 + len;
    }
  }
  return null;
}

import { describe, expect, it } from 'vitest';
import { imageInfo } from './image-size';

function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return b;
}

function jpeg(width: number, height: number, sof = 0xc0): Uint8Array {
  // SOI, an APP0 segment of 16 bytes, then a frame header.
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)];
  const frame = [0xff, sof, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03];
  return new Uint8Array([0xff, 0xd8, ...app0, 0xff, 0xff, ...frame, 0xff, 0xd9]);
}

describe('imageInfo', () => {
  it('reads a PNG header', () => {
    expect(imageInfo(png(1080, 1350))).toEqual({ mime: 'image/png', width: 1080, height: 1350 });
  });

  it('reads baseline and progressive JPEG frames, past other segments and fill bytes', () => {
    expect(imageInfo(jpeg(2048, 1536))).toEqual({ mime: 'image/jpeg', width: 2048, height: 1536 });
    expect(imageInfo(jpeg(640, 480, 0xc2))).toEqual({ mime: 'image/jpeg', width: 640, height: 480 });
  });

  it('refuses what it cannot read', () => {
    expect(imageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeNull(); // GIF
    expect(imageInfo(png(0, 10))).toBeNull();
    expect(imageInfo(png(0x80000000, 10))).toBeNull(); // past the PNG spec's 2^31 - 1, and the database's integer
    expect(imageInfo(png(10, 0xffffffff))).toBeNull();
    expect(imageInfo(png(0x7fffffff, 1))).toEqual({ mime: 'image/png', width: 0x7fffffff, height: 1 });
    expect(imageInfo(jpeg(10, 10).subarray(0, 25))).toBeNull(); // cut off before the frame
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });
});

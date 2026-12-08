import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import jpeg from 'jpeg-js';
import { ASPECT_SIZE, type Aspect } from './types.ts';

function fontFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.SLIDESHOW_FONT,
    join(here, '../fonts/Inter-Bold.ttf'),
    join(here, '../../fonts/Inter-Bold.ttf'),
    '/usr/share/fonts/truetype/macos/Inter-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Slideshow Studio could not find Inter Bold to draw the slides.');
  return found;
}

/** Renders a slide SVG to a JPEG. The same SVG is the preview's layout source. */
export function svgToJpeg(svg: string, aspect: Aspect, quality = 86): Uint8Array {
  const { width } = ASPECT_SIZE[aspect];
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { fontFiles: [fontFile()], loadSystemFonts: false, defaultFontFamily: 'Inter' },
  });
  const rendered = resvg.render();
  const encoded = jpeg.encode({ data: rendered.pixels, width: rendered.width, height: rendered.height }, quality);
  return encoded.data;
}

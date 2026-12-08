// Makes the extension's toolbar and store icons from the app's own icon. Run from the repo root:
//   node apps/extension/scripts/make-icons.mjs
// sharp comes with Next.js in node_modules; nothing else needs it.
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const svg = await readFile(new URL('../../web/src/app/icon.svg', import.meta.url));
const out = new URL('../icons/', import.meta.url);
await mkdir(out, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await sharp(svg, { density: 72 * (size / 64) * 4 }).resize(size, size).png().toFile(fileURLToPath(new URL(`icon-${size}.png`, out)));
  console.log(`icon-${size}.png`);
}

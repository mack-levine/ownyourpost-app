// Draws public/og.png, the 1200x630 picture X, LinkedIn, Threads and others show when someone shares ownyourpost.io.
// It is a fixed file, so crawlers get it fast and it never depends on the database or a sign-in.
// Run from apps/web after changing the words or colours:
//   node scripts/share-image.mjs path/to/Geist-Black.ttf path/to/Geist-Medium.ttf
// The fonts come from the "geist" npm package (dist/fonts/geist-sans/), SIL Open Font License (public/fonts/LICENSE-geist.txt).
import { readFileSync, writeFileSync } from 'node:fs';
import { ImageResponse } from 'next/dist/compiled/@vercel/og/index.node.js';

const [bold, medium] = process.argv.slice(2);
if (!bold || !medium) throw new Error('Pass the Black and Medium Geist .ttf paths.');

// Same colours as marketing.css.
const INK = '#14161a', INK_2 = '#4a505c', LINE = '#e2dfd7', CANVAS = '#fbfaf7', ACCENT = '#2f52f5';
const h = (type, style, ...children) => ({ type, props: { style, children: children.length === 1 ? children[0] : children } });

// The stamp-and-check mark (ui/icons.tsx Mark, app/icon.svg).
const mark = {
  type: 'svg',
  props: {
    width: 64, height: 64, viewBox: '0 0 64 64', style: { border: `2px solid ${INK}`, borderRadius: 16 },
    children: [
      { type: 'rect', props: { width: 64, height: 64, rx: 14, fill: ACCENT } },
      { type: 'rect', props: { x: 13, y: 13, width: 38, height: 38, rx: 4, fill: 'none', stroke: '#fff', strokeWidth: 4, strokeDasharray: '1 6.6', strokeLinecap: 'round' } },
      { type: 'path', props: { d: 'M22 33l7 7 14-15', fill: 'none', stroke: '#fff', strokeWidth: 5, strokeLinecap: 'round', strokeLinejoin: 'round' } },
    ],
  },
};

const page = h('div', { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', background: CANVAS, padding: '64px 80px', fontFamily: 'Geist', color: INK },
  h('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
    h('div', { display: 'flex', alignItems: 'center', gap: 20, fontSize: 38, fontWeight: 800, letterSpacing: '-0.02em' }, mark, 'Own Your Post'),
    h('div', { display: 'flex', fontSize: 30, fontWeight: 500, color: INK_2 }, 'ownyourpost.io'),
  ),
  h('div', { display: 'flex', flexDirection: 'column', gap: 14, fontSize: 92, fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1.05 },
    h('div', { display: 'flex' }, 'Write it once.'),
    h('div', { display: 'flex' }, h('span', { background: ACCENT, color: '#fff', padding: '0 18px 6px', borderRadius: 18 }, 'Post it everywhere.')),
  ),
  h('div', { display: 'flex', borderTop: `2px solid ${LINE}`, paddingTop: 28, fontSize: 30, fontWeight: 500, color: INK_2 },
    'Instagram, Threads, YouTube, X and Bluesky post by themselves.'),
);

const res = new ImageResponse(page, {
  width: 1200, height: 630,
  fonts: [
    { name: 'Geist', data: readFileSync(bold), weight: 800, style: 'normal' },
    { name: 'Geist', data: readFileSync(medium), weight: 500, style: 'normal' },
  ],
});
writeFileSync(new URL('../public/og.png', import.meta.url), Buffer.from(await res.arrayBuffer()));
console.log('Wrote public/og.png');

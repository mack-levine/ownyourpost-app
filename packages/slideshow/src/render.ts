import { ASPECT_SIZE, type Aspect, type TextStyle } from './types.ts';

export interface RenderSlide {
  text: string;
  style: TextStyle;
  color: string;
  align: 'left' | 'center';
  y: number;
  darken: number;
  plateFrom: string;
  plateTo: string;
  /** https or data: image. Omitted draws the color plate. */
  imageHref?: string;
  credit?: string;
}

export interface LaidOut {
  fontSize: number;
  lines: string[];
  y: number;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** Wraps on spaces. A single overlong word is broken so it cannot run off the slide. */
export function wrapLines(text: string, maxChars: number): string[] {
  const width = Math.max(8, maxChars);
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  const pushWord = (word: string) => {
    if (word.length <= width) {
      cur = word;
      return;
    }
    for (let i = 0; i < word.length; i += width) lines.push(word.slice(i, i + width));
    cur = lines.pop() ?? '';
  };
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (next.length <= width) cur = next;
    else {
      if (cur) lines.push(cur);
      pushWord(word);
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

/** Type size and line breaks for a 1080-wide slide. The editor uses the same numbers. */
export function layoutText(text: string, y: number): LaidOut {
  let fontSize = 78;
  let lines: string[] = [];
  while (fontSize >= 42) {
    const maxChars = Math.floor(900 / (fontSize * 0.52));
    lines = wrapLines(text, maxChars);
    if (lines.length <= 5 && lines.every((l) => l.length <= maxChars)) break;
    fontSize -= 4;
  }
  return { fontSize, lines, y: Math.min(78, Math.max(8, y)) };
}

function strokeFor(style: TextStyle, fontSize: number): string {
  if (style === 'plain') return '';
  if (style === 'shadow') return ` filter="url(#sh)"`;
  const w = Math.max(8, Math.round(fontSize * 0.075));
  return ` stroke="#141414" stroke-width="${w}" paint-order="stroke fill" stroke-linejoin="round"`;
}

export function slideSvg(slide: RenderSlide, aspect: Aspect): string {
  const { width, height } = ASPECT_SIZE[aspect];
  const laid = layoutText(slide.text, slide.y);
  const anchor = slide.align === 'center' ? 'middle' : 'start';
  const x = slide.align === 'center' ? width / 2 : Math.round(width * 0.08);
  const lineH = Math.round(laid.fontSize * 1.12);
  const top = Math.round((laid.y / 100) * height);
  const firstBase = Math.min(height - 48, top + laid.fontSize);
  const color = /^#[0-9a-fA-F]{6}$/.test(slide.color) ? slide.color : '#ffffff';
  const from = /^#[0-9a-fA-F]{6}$/.test(slide.plateFrom) ? slide.plateFrom : '#1c1c1e';
  const to = /^#[0-9a-fA-F]{6}$/.test(slide.plateTo) ? slide.plateTo : '#d8d6d0';
  const dark = Math.min(70, Math.max(0, slide.darken)) / 100;
  const tspans = laid.lines.map((line, i) =>
    `<tspan x="${x}" dy="${i === 0 ? 0 : lineH}">${esc(line)}</tspan>`).join('');
  const shadow = slide.style === 'shadow'
    ? `<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="${Math.round(laid.fontSize * 0.06)}" stdDeviation="${Math.round(laid.fontSize * 0.04)}" flood-color="#000" flood-opacity="0.85"/></filter>`
    : '';
  const image = slide.imageHref
    ? `<image href="${esc(slide.imageHref)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect width="${width}" height="${height}" fill="url(#g)"/>`;
  const credit = slide.credit
    ? `<text x="${Math.round(width * 0.06)}" y="${height - 36}" fill="#fff" fill-opacity="0.85" font-family="Inter" font-size="22" font-weight="700">${esc(slide.credit.slice(0, 80))}</text>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${from}"/>
      <stop offset="1" stop-color="${to}"/>
    </linearGradient>
    ${shadow}
  </defs>
  ${image}
  <rect width="${width}" height="${height}" fill="#000" opacity="${dark.toFixed(2)}"/>
  <text x="${x}" y="${firstBase}" text-anchor="${anchor}" fill="${color}" font-family="Inter" font-weight="700" font-size="${laid.fontSize}"${strokeFor(slide.style, laid.fontSize)}>${tspans}</text>
  ${credit}
</svg>`;
}

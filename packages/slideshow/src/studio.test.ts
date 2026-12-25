import { describe, expect, it } from 'vitest';
import { BANNED_PHRASES, findBanned, scrubText } from './banned.ts';
import { blankCount, hasBlank } from './blanks.ts';
import { writeLocal, writeSlideshow } from './copy.ts';
import { FORMAT_LIBRARY, formatById, formatProblems } from './format-catalog.ts';
import { composeSlideshow, pictureAllowed } from './pipeline.ts';
import { svgToJpeg } from './raster.ts';
import { formatFromReference } from './reference.ts';
import { layoutText, slideSvg } from './render.ts';
import type { BrandBrief, TextProvider } from './types.ts';
import { assertPublicProductUrl, importProductUrl, parseProductHtml, UrlRefused } from './url-import.ts';
import { zipStore } from './zip.ts';

const zip: BrandBrief = {
  productName: "Pine Hill Pottery",
  productUrl: 'https://pinehill.example',
  description: 'A story letter from Pine Hill the talking postage stamp, mailed each month for a parent to read out loud.',
  voice: 'Warm, specific, short sentences.',
  audience: 'Parents of young kids',
  niche: 'parenting',
  imagePolicy: 'illustrated',
  imageKeywords: ['postage stamp', 'mailbox', 'letter'],
  plugMode: 'caption',
  showsChildren: false,
  extraBanned: [],
};

describe('banned phrases', () => {
  it('keeps a list at least as long as the one this is modeled on', () => {
    expect(BANNED_PHRASES.length).toBeGreaterThanOrEqual(45);
  });

  it('finds a phrase and leaves ordinary words alone', () => {
    expect(findBanned('This is a game changer for bedtime')).toContain('game changer');
    expect(findBanned('A letter, a stamp, a chair')).toEqual([]);
    expect(findBanned('The generation that writes back')).toEqual([]);
  });

  it('scrubs a phrase without eating the rest of the sentence', () => {
    const out = scrubText('Stop scrolling. The letter is on the table.');
    expect(out.toLowerCase()).not.toContain('stop scrolling');
    expect(out).toContain('letter');
  });
});

describe('format library', () => {
  it('covers the four brand niches and a general set', () => {
    for (const niche of ['parenting', 'bakery', 'fantasy', 'building', 'general']) {
      expect(FORMAT_LIBRARY.some((f) => f.niche === niche)).toBe(true);
    }
    expect(FORMAT_LIBRARY.length).toBeGreaterThanOrEqual(300);
    expect(new Set(FORMAT_LIBRARY.map((f) => f.id)).size).toBe(FORMAT_LIBRARY.length);
    expect(FORMAT_LIBRARY.flatMap((f) => formatProblems(f))).toEqual([]);
  });
});

describe('local writer', () => {
  it('writes a parenting slideshow without banned phrases or a child\'s face', async () => {
    const format = formatById('parenting-bedtime-list')!;
    const draft = await writeSlideshow(zip, format, '', null);
    expect(draft.writer).toBe('local');
    expect(draft.slides).toHaveLength(format.slides.length);
    const blob = [draft.hook, draft.caption, ...draft.slides.map((s) => s.text)].join('\n');
    expect(findBanned(blob)).toEqual([]);
    expect(blob.toLowerCase()).not.toMatch(/child's face|my \d+-year-old/);
    expect(draft.slides.every((s) => !s.text.includes("Pine Hill Pottery"))).toBe(true);
    expect(draft.caption).toContain("Pine Hill Pottery");
  });

  it('never states a fact the brief does not hold: every line is plain, the owner\'s words, or a blank', () => {
    const bare = { ...zip, productName: 'Test Bakery', description: '', audience: '', niche: 'bakery', plugMode: 'caption' as const };
    for (const format of FORMAT_LIBRARY) {
      const plain = new Set(format.slides.filter((s) => s.plain).map((s) => s.line));
      const draft = writeLocal(bare, format);
      for (const s of draft.slides) {
        expect(hasBlank(s.text) || plain.has(s.text), `${format.id}: ${s.text}`).toBe(true);
        expect(s.text.length, format.id).toBeLessThanOrEqual(110);
        if (hasBlank(s.text)) expect(s.text.endsWith(']'), s.text).toBe(true);
      }
      expect(hasBlank(draft.caption), format.id).toBe(true);
    }
    const how = writeLocal(bare, formatById('bakery-how')!);
    expect(how.slides.map((s) => s.text).join(' ')).not.toMatch(/Twelve to a box|rack by the window|A specific offer/);
    expect(how.hashtags).not.toContain('redbanknj');
  });

  it('uses the brief once and leaves later slots blank', () => {
    const format = { ...formatById('general-tips')!, slides: ['a', 'b', 'c'].map((g) => ({ role: 'point' as const, guidance: `Say ${g}.`, line: '{detail}' })) };
    const texts = writeLocal({ ...zip, description: 'Rye, mixed before sunrise.' }, format).slides.map((s) => s.text);
    const kept = writeLocal({ ...zip, plugMode: 'caption', description: `Free delivery, but ${'only '.repeat(20)}within two miles.` }, formatById('general-tips')!);
    expect(kept.slides.every((s) => !/Free delivery/.test(s.text))).toBe(true);
    expect(kept.caption).toContain('within two miles');
    const upTo = writeLocal({ ...zip, plugMode: 'caption', description: 'Save up to 40%.', extraBanned: ['up to'] }, formatById('general-tips')!);
    expect([upTo.caption, ...upTo.slides.map((s) => s.text)].join(' ')).not.toContain('40%');
    const adults = writeLocal({ ...zip, plugMode: 'caption', description: 'Admission is free. Only for adults accompanying a toddler.' }, formatById('general-tips')!);
    expect(adults.slides.every((s) => !/Admission/.test(s.text))).toBe(true);
    const mini = writeLocal({ ...zip, productName: 'Mini', plugMode: 'caption', description: 'Our Mini cookies are gluten-free.' }, formatById('general-tips')!);
    expect(mini.slides.every((s) => !/gluten-free/.test(s.text))).toBe(true);
    expect(texts).toEqual(['Rye, mixed before sunrise', '[Fill in: Say b]', '[Fill in: Say c]']);
    const words = (t: string[]) => t.map((text) => ({ text, hasPicture: false }));
    expect(blankCount(words(texts), 'fine')).toBe(2);
    expect(blankCount([{ text: ' \u200B', hasPicture: false }, { text: '', hasPicture: true }], 'fine')).toBe(1);
    expect(blankCount(words(['done']), 'x [fill in: y] and [Fill in: z]')).toBe(2);
    expect(hasBlank('[Fill instructions]')).toBe(false);
    const banned = writeLocal({ ...zip, description: '', extraBanned: ['fill in', 'room', 'one sentence'] }, formatById('bakery-how')!);
    expect(banned.slides.filter((s) => hasBlank(s.text))).toHaveLength(4);
    expect(hasBlank(banned.caption)).toBe(true);
    expect(scrubText('Order by [Fill in: deadline].', ['fill in'])).toBe('Order by [Fill in: deadline].');
    const gone = writeLocal({ ...zip, productName: 'Letter Club', description: 'Unlock!', audience: 'Unlock', plugMode: 'both', extraBanned: ['unlock'] }, formatById('parenting-tips')!);
    expect(hasBlank(gone.slides.at(-1)!.text)).toBe(true);
    expect(hasBlank(gone.caption)).toBe(true);
    const who = writeLocal({ ...zip, audience: 'Unlock', plugMode: 'caption', extraBanned: ['unlock'] }, formatById('general-list')!);
    expect(who.slides.some((s) => /^Who it is for:?$/.test(s.text))).toBe(false);
    const acme = writeLocal({ ...zip, productName: 'Acme', description: 'Acme!', audience: 'Acme', plugMode: 'caption' }, formatById('general-list')!);
    expect(acme.slides.every((s) => hasBlank(s.text) || /[a-z]/i.test(s.text.replace(/^Who it is for:/, '')))).toBe(true);
    const long = writeLocal({ ...zip, productName: 'N'.repeat(90), description: '', plugMode: 'end_slide' }, formatById('parenting-tips')!);
    expect(long.slides.every((s) => s.text.length <= 110)).toBe(true);
  });

  it('names the product on the last slide when the plug is an end slide', () => {
    const draft = writeLocal({ ...zip, plugMode: 'end_slide' }, formatById('parenting-letter-story')!);
    expect(draft.slides.at(-1)?.text).toContain("Pine Hill Pottery");
    expect(draft.slides[0]?.text.includes("Pine Hill Pottery")).toBe(false);
  });

  it('falls back when the model reply is not the shape we asked for', async () => {
    const text: TextProvider = { id: 'fake', complete: async () => 'not json' };
    const draft = await writeSlideshow(zip, formatById('parenting-tips')!, 'make it about Sundays', text);
    expect(draft.writer).toBe('local');
    expect(draft.notes[0]).toMatch(/not usable/);
    const failed = await writeSlideshow(zip, formatById('parenting-tips')!, '', { id: 't', complete: async () => { throw new Error('credit balance is too low'); } });
    expect(failed.writer).toBe('local');
    expect(failed.notes[0]).toMatch(/credit balance is too low/);
  });

  it('tells the model the banned list and asks once for a reworded line', async () => {
    const format = formatById('general-tips')!;
    const brand = { ...zip, niche: 'general', plugMode: 'none' as const, productName: '' };
    const reply = (first: string) => JSON.stringify({
      hook: first, caption: 'Bring a pencil.', hashtags: ['notes'],
      slides: format.slides.map((s, i) => ({ role: s.role, text: i ? `Pencil number ${i}.` : first })),
    });
    const run = async (...replies: (string | Error)[]) => {
      const asked: { system: string; user: string }[] = [];
      const complete: TextProvider['complete'] = async (req) => {
        asked.push(req);
        const next = replies[asked.length - 1]!;
        if (next instanceof Error) throw next;
        return next;
      };
      return { asked, draft: await writeSlideshow(brand, format, '', { id: 'fake', complete }) };
    };
    const flagged = reply('A robust handle for mittens.');

    const fixed = await run(flagged, reply('A sturdy handle for mittens.'));
    for (const p of BANNED_PHRASES) expect(fixed.asked[0]!.system).toContain(p);
    expect(fixed.asked[1]!.user).toContain('It used these phrases: robust.');
    expect(fixed.draft.slides[0]!.text).toBe('A sturdy handle for mittens.');
    expect(fixed.draft.slides.some((s) => hasBlank(s.text))).toBe(false);

    // Two lines share a phrase and only one gets fixed: the fix is kept.
    const both = JSON.parse(flagged) as { slides: { text: string }[] };
    both.slides[1]!.text = 'A robust lid.';
    const half = await run(JSON.stringify(both), JSON.stringify({ ...both, hook: 'Sturdy.', slides: both.slides.map((s, i) => (i ? s : { ...s, text: 'Sturdy.' })) }));
    expect(half.draft.slides[0]!.text).toBe('Sturdy.');
    expect(half.draft.slides.filter((s) => hasBlank(s.text))).toHaveLength(1);

    expect((await run(reply('A sturdy handle for mittens.'))).asked).toHaveLength(1);
    for (const second of [flagged, 'not json', new Error('busy')]) {
      const kept = await run(flagged, second);
      expect(kept.asked).toHaveLength(2);
      expect(kept.draft.writer).toBe('model');
      expect(kept.draft.slides.map((s) => hasBlank(s.text)).filter(Boolean)).toHaveLength(1);
      expect(kept.draft.slides[1]!.text).toBe('Pencil number 1.');
    }
  });

  it('keeps a clean model reply and blanks a line with a banned phrase', async () => {
    const format = formatById('general-tips')!;
    const slides = format.slides.map((s) => ({ role: s.role, text: 'A pencil on the counter.' }));
    slides[0] = { role: 'hook', text: 'This is a game changer.' };
    const text: TextProvider = {
      id: 'fake',
      complete: async () => JSON.stringify({ hook: 'A pencil on the counter.', caption: 'Bring a pencil.', hashtags: ['notes'], slides }),
    };
    const draft = await writeSlideshow({ ...zip, niche: 'general', plugMode: 'none', productName: '' }, format, '', text);
    expect(draft.writer).toBe('model');
    expect(findBanned(draft.slides.map((s) => s.text).join('\n'))).toEqual([]);
    expect(hasBlank(draft.slides[0]!.text)).toBe(true);
    const decaf = writeLocal({ ...zip, productName: 'Decaf Cold Brew', description: 'Under 5 mg of caffeine per serving.', plugMode: 'both', extraBanned: ['decaf'] }, formatById('general-mistakes')!);
    expect([decaf.caption, decaf.slides.at(-1)!.text].join(' ')).not.toContain('Cold Brew');
  });
});

describe('picture rules', () => {
  it('lets a real-photos brand use stock and uploads, not a generated picture', () => {
    expect(pictureAllowed('real_photos', 'unsplash')).toBe(true);
    expect(pictureAllowed('real_photos', 'upload')).toBe(true);
    expect(pictureAllowed('real_photos', 'generated')).toBe(false);
  });

  it('keeps stock photos off an illustrated brand', () => {
    expect(pictureAllowed('illustrated', 'pexels')).toBe(false);
    expect(pictureAllowed('illustrated', 'generated')).toBe(true);
    expect(pictureAllowed('generated_ok', 'unsplash')).toBe(true);
  });
});

describe('pictures follow the brand rule', () => {
  it('does not generate a picture for a real-photos brand', async () => {
    let generated = 0;
    const draft = await composeSlideshow({
      brand: { ...zip, imagePolicy: 'real_photos' },
      format: formatById('bakery-how')!,
      images: { id: 'fake', generate: async () => { generated++; return { bytes: new Uint8Array([1]), mime: 'image/jpeg' }; } },
    });
    expect(generated).toBe(0);
    expect(draft.slides.every((s) => s.image?.kind !== 'bytes')).toBe(true);
  });

  it('does not use stock photos for an illustrated brand', async () => {
    let searched = 0;
    await composeSlideshow({
      brand: zip,
      format: formatById('parenting-myth')!,
      stock: { id: 'unsplash', search: async () => { searched++; return []; } },
    });
    expect(searched).toBe(0);
  });
});

describe('product URL import', () => {
  it('reads the name, description and image from a page', () => {
    const html = `<html><head>
      <title>Ignored</title>
      <meta property="og:title" content="Corner Cookie Co">
      <meta name="description" content="A cottage bakery in Maple Falls.">
      <meta property="og:image" content="https://cdn.example/box.jpg">
    </head></html>`;
    const page = parseProductHtml(html, 'https://cornercookie.example/');
    expect(page.name).toBe("Corner Cookie Co");
    expect(page.description).toContain('Maple Falls');
    expect(page.imageUrls).toEqual(['https://cdn.example/box.jpg']);
  });

  it('refuses social sites and private addresses', () => {
    expect(() => assertPublicProductUrl('https://www.tiktok.com/@someone/video/1')).toThrow(UrlRefused);
    expect(() => assertPublicProductUrl('https://www.pinterest.com/pin/1')).toThrow(UrlRefused);
    expect(() => assertPublicProductUrl('http://127.0.0.1/admin')).toThrow(UrlRefused);
    expect(() => assertPublicProductUrl('http://169.254.169.254/')).toThrow(UrlRefused);
    expect(assertPublicProductUrl('https://cornercookie.example/menu').hostname).toBe('cornercookie.example');
  });

  it('does not follow a redirect onto a social site', async () => {
    const fetchImpl = async () => ({
      status: 302,
      headers: { get: () => 'https://www.instagram.com/p/abc' },
      text: async () => '',
    });
    await expect(importProductUrl('https://cornercookie.example', fetchImpl)).rejects.toThrow(/does not fetch/);
  });
});

describe('reference formats', () => {
  it('turns a numbered caption into a list without fetching anything', () => {
    const format = formatFromReference({
      caption: '1. The phone stays in the kitchen\n2. Read the letter once\n3. Leave a pencil',
      note: 'A bedtime slideshow I want to remake',
      imageCount: 3,
    }, 'ref-1');
    expect(format.kind).toBe('listicle');
    expect(format.slides.length).toBe(3);
    expect(format.slides[0]?.role).toBe('hook');
  });
});

describe('slide render', () => {
  it('lays out the same way the editor will, and escapes text', () => {
    const laid = layoutText('Read the letter once, then hand it over.', 62);
    expect(laid.lines.length).toBeGreaterThan(0);
    expect(laid.fontSize).toBeGreaterThanOrEqual(42);
    const svg = slideSvg({
      text: 'A <stamp> & a chair', style: 'outline', color: '#ffffff', align: 'center', y: 20, darken: 30,
      plateFrom: '#1d3a5f', plateTo: '#e7b15a',
    }, '9:16');
    expect(svg).toContain('viewBox="0 0 1080 1920"');
    expect(svg).toContain('&lt;stamp&gt;');
    expect(svg).toContain('paint-order="stroke fill"');
    const four = slideSvg({
      text: 'Pickup is in Maple Falls.', style: 'shadow', color: '#fff', align: 'left', y: 70, darken: 10,
      plateFrom: '#6b2d1a', plateTo: '#f2c14e', credit: 'Photo: Ada / Unsplash',
    }, '4:5');
    expect(four).toContain('viewBox="0 0 1080 1350"');
    expect(four).toContain('Photo: Ada / Unsplash');
  });

  it('writes a JPEG the same size as the upload', () => {
    const svg = slideSvg({
      text: 'Five bedtime rituals that stay on paper', style: 'outline', color: '#ffffff', align: 'center', y: 18, darken: 28,
      plateFrom: '#1d3a5f', plateTo: '#e7b15a',
    }, '9:16');
    const jpg = svgToJpeg(svg, '9:16', 80);
    expect(jpg[0]).toBe(0xff);
    expect(jpg[1]).toBe(0xd8);
    expect(jpg.length).toBeGreaterThan(10_000);
  });
});

describe('zip', () => {
  it('stores a file a normal unzip can see', () => {
    const zipBytes = zipStore([{ name: 'slide-1.jpg', data: new Uint8Array([0xff, 0xd8, 0xff]) }]);
    expect(String.fromCharCode(...zipBytes.slice(0, 2))).toBe('PK');
    expect(Buffer.from(zipBytes).includes(Buffer.from('slide-1.jpg'))).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { mcpAdvertise, STUDIO_TOOLS } from './mcp.ts';
import { normalizeApifyItem } from './apify.ts';
import { openAiImages } from './providers.ts';
import { redrawSlides, formatFromFoundPost } from './remake.ts';
import { mineDemand, rankPosts, type ResearchPost } from './research.ts';
import { researchQueryBody } from './tiktok-research.ts';
import type { BrandBrief } from './types.ts';

const brand = (policy: BrandBrief['imagePolicy']): BrandBrief => ({
  productName: 'Pine Hill', productUrl: '', description: 'A paper letter.', voice: '', audience: '', niche: 'parenting',
  imagePolicy: policy, imageKeywords: [], plugMode: 'caption', showsChildren: false, extraBanned: [],
});

const post = (over: Partial<ResearchPost>): ResearchPost => ({
  id: '1', source: 'tiktok', url: 'https://example.test/1', author: 'a', caption: 'c', slideCount: 4,
  views: 1000, likes: 10, comments: 2, saves: 5, postedAt: '2026-11-28T00:00:00.000Z',
  thumbnailUrl: null, imageUrls: [], topComments: [], ...over,
});

describe('research ranking and demand', () => {
  it('ranks a fresh post above an older one with the same counts', () => {
    const now = Date.parse('2026-11-29T00:00:00.000Z');
    const ranked = rankPosts([
      post({ id: 'old', postedAt: '2026-11-01T00:00:00.000Z', views: 10_000 }),
      post({ id: 'new', postedAt: '2026-11-28T12:00:00.000Z', views: 10_000 }),
    ], now);
    expect(ranked[0]?.id).toBe('new');
    expect(ranked[0]!.velocity).toBeGreaterThan(ranked[1]!.velocity);
  });

  it('counts a repeated ask', () => {
    const signals = mineDemand([
      { text: 'Any recipes for the weekend version?' },
      { text: 'How do you make the recipes without a mixer?' },
      { text: 'Recipes please, the simple ones' },
      { text: 'Love this' },
    ]);
    const recipes = signals.find((s) => s.theme === 'recipes');
    expect(recipes?.count).toBe(3);
    expect(signals.find((s) => s.theme === 'love')).toBeUndefined();
  });
});

describe('Apify rows', () => {
  it('reads a slideshow row without assuming one actor forever', () => {
    const parsed = normalizeApifyItem({
      id: '99',
      text: 'Five quiet nights',
      webVideoUrl: 'https://www.tiktok.com/@zip/photo/99',
      playCount: 1000,
      diggCount: 50,
      commentCount: 3,
      collectCount: 20,
      createTimeISO: '2026-11-20T00:00:00.000Z',
      isSlideshow: true,
      authorMeta: { name: 'zip' },
      slideshowImageLinks: [{ tiktokLink: 'https://cdn.example/1.jpg' }],
      comments: [{ text: 'where do you buy the paper?', diggCount: 2 }, { text: 'where do you buy the paper' }],
    }, 'tiktok');
    expect(parsed).toMatchObject({ author: 'zip', views: 1000, likes: 50, saves: 20, slideCount: 1 });
    expect(parsed?.topComments).toHaveLength(2);
  });
});

describe('TikTok Research API body', () => {
  it('sends a 30-day keyword query', () => {
    const body = researchQueryBody({ niche: 'bakery', keywords: ['cookies'], hashtags: ['#redbank'], accounts: [], limit: 10 }, new Date('2026-11-29T00:00:00.000Z'));
    expect(body.start_date).toBe('20261030');
    expect(body.end_date).toBe('20261129');
    expect(body.max_count).toBe(10);
    expect(JSON.stringify(body.query)).toContain('cookies');
  });
});

describe('agent tools', () => {
  it('lists research, generate, edit, export, and schedule', () => {
    const names = STUDIO_TOOLS.map((t) => t.name);
    for (const name of ['studio_research', 'studio_generate', 'studio_edit', 'studio_export', 'studio_schedule']) {
      expect(names).toContain(name);
    }
    const listed = mcpAdvertise({ method: 'tools/list', id: 1 });
    expect(listed.handled).toBe(true);
  });
});

describe('redraw', () => {
  it('does not call the picture editor for a real-photos brand', async () => {
    let calls = 0;
    const images = { id: 'x', generate: async () => ({ bytes: new Uint8Array(), mime: 'image/png' }), edit: async () => { calls++; return { bytes: new Uint8Array([1]), mime: 'image/png' }; } };
    const draft = { formatId: 'f', formatName: 'F', title: 't', hook: 'h', caption: 'c', hashtags: [], writer: 'local' as const, notes: [], slides: [
      { role: 'hook', text: 'Hello', style: 'outline' as const, color: '#fff', align: 'center' as const, y: 20, darken: 10, plateFrom: '#111', plateTo: '#222' },
    ] };
    const out = await redrawSlides(draft, [{ bytes: new Uint8Array([9]), mime: 'image/jpeg' }], brand('real_photos'), images, '9:16');
    expect(calls).toBe(0);
    expect(out.slides[0]?.image).toBeUndefined();
  });

  it('asks the edit endpoint for an illustrated brand', async () => {
    const http = async (url: string) => {
      expect(String(url)).toContain('/v1/images/edits');
      return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from([1, 2, 3]).toString('base64') }] }));
    };
    const images = openAiImages({ apiKey: 'test', fetch: http as typeof fetch });
    const made = await images.edit!(new Uint8Array([1, 2]), 'image/png', 'Flat illustration of a stamp.', '9:16');
    expect(made.bytes.length).toBeGreaterThan(0);
    const format = formatFromFoundPost({ caption: '1. One\n2. Two\n3. Three\n4. Four', author: 'zip', slideCount: 4 });
    expect(format.slides).toHaveLength(4);
    expect(format.slides[0]?.role).toBe('hook');
  });
});

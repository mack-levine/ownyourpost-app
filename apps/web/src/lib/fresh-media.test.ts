import { describe, expect, it, vi } from 'vitest';
import type { Connector, Rendition, TargetInput } from '@sentstamp/connectors';
import { signingMedia, withLinks } from './fresh-media';

const r = (assetId: string): Rendition => ({ assetId, specKey: 'original', url: '', mime: 'image/jpeg', width: 10, height: 10, bytes: 5 });
const target = (media: Rendition[]): TargetInput => ({
  targetId: 't', accountId: 'a', postType: 'feed_image', caption: 'hi', overrides: {}, media, disclosure: {}, scheduledAt: '2026-11-11T15:00:00Z',
});

describe('withLinks', () => {
  it('signs each photo once and keeps the order', async () => {
    const sign = vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, `https://s/${id}`])));
    const out = await withLinks([r('b'), r('a'), r('b')], sign);
    expect(out?.map((m) => m.url)).toEqual(['https://s/b', 'https://s/a', 'https://s/b']);
    expect(sign).toHaveBeenCalledWith(['b', 'a']);
  });

  it('says so when a photo is gone, and does not sign anything for a post with no photos', async () => {
    expect(await withLinks([r('a'), r('gone')], async () => new Map([['a', 'https://s/a']]))).toBeNull();
    const sign = vi.fn();
    expect(await withLinks([], sign)).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('signingMedia', () => {
  class Fake {
    seen: TargetInput[] = [];
    label = 'fake';
    async publish(_c: unknown, t: TargetInput) { this.seen.push(t); return { ok: true as const, platformPostId: this.label, state: 'published' as const }; }
    capabilities() { return { platform: this.label }; }
  }

  it('posts with fresh links and passes everything else through to the connector', async () => {
    const fake = new Fake();
    const conn = signingMedia(fake as unknown as Connector, async (ids) => new Map(ids.map((id) => [id, `https://s/${id}`])));
    const res = await conn.publish({ accountId: 'a', accessToken: async () => '' }, target([r('a')]), 'k');
    expect(res).toEqual({ ok: true, platformPostId: 'fake', state: 'published' });
    expect(fake.seen[0]!.media[0]!.url).toBe('https://s/a');
    expect((conn.capabilities() as unknown as { platform: string }).platform).toBe('fake');
  });

  it('asks for a retry, with nothing posted, when storage cannot answer', async () => {
    const fake = new Fake();
    const conn = signingMedia(fake as unknown as Connector, async () => { throw new Error('storage down'); });
    const res = await conn.publish({ accountId: 'a', accessToken: async () => '' }, target([r('a')]), 'k');
    expect(res).toMatchObject({ ok: false, error: { class: 'retryable', code: 'media.unreachable', mayHavePublished: false } });
    expect(fake.seen).toEqual([]);
  });

  it('posts nothing when a photo cannot be signed', async () => {
    const fake = new Fake();
    const conn = signingMedia(fake as unknown as Connector, async () => new Map());
    const res = await conn.publish({ accountId: 'a', accessToken: async () => '' }, target([r('a')]), 'k');
    expect(res).toMatchObject({ ok: false, error: { code: 'media.missing', mayHavePublished: false } });
    expect(fake.seen).toEqual([]);
  });
});

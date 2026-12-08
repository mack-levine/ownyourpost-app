import { describe, expect, it } from 'vitest';
import { TikTokConnector } from './connector';
import { TikTokAuthError, tiktokAuthorizeUrl, tiktokSignIn } from './oauth';
import { classifyTikTok, photoInitBody, utf16Slice } from './photo';

const img = (url: string) => ({ assetId: 'a', specKey: 'original', url, mime: 'image/jpeg', width: 1080, height: 1920, bytes: 200_000 });

describe('TikTok photo init body', () => {
  it('sends a direct post with the required fields and no synthetic label unless asked', () => {
    const body = photoInitBody({
      mode: 'DIRECT_POST', imageUrls: ['https://media.example/1.jpg', 'https://media.example/2.jpg'],
      coverIndex: 0, title: 'Five rituals', description: 'A letter on the table.', privacyLevel: 'SELF_ONLY',
    });
    expect(body.media_type).toBe('PHOTO');
    expect(body.post_mode).toBe('DIRECT_POST');
    expect(body.is_aigc).toBeUndefined();
    const info = body.post_info as Record<string, unknown>;
    expect(info.privacy_level).toBe('SELF_ONLY');
    expect(info.disable_comment).toBe(true);
    expect(info.auto_add_music).toBe(false);
    expect(info.brand_content_toggle).toBe(false);
    expect(info.brand_organic_toggle).toBe(false);
    expect(body.source_info).toMatchObject({ source: 'PULL_FROM_URL', photo_cover_index: 0 });
  });

  it('inbox drafts carry the words and not a privacy choice', () => {
    const body = photoInitBody({
      mode: 'MEDIA_UPLOAD', imageUrls: ['https://media.example/1.jpg'], coverIndex: 0,
      title: 'Five rituals', description: 'A letter.', privacyLevel: 'PUBLIC_TO_EVERYONE',
    });
    const info = body.post_info as Record<string, unknown>;
    expect(info.privacy_level).toBeUndefined();
    expect(info.title).toBe('Five rituals');
    expect(info.description).toBe('A letter.');
  });

  it('sets the synthetic label only when the owner asked', () => {
    const body = photoInitBody({ mode: 'MEDIA_UPLOAD', imageUrls: ['https://media.example/1.jpg'], coverIndex: 0, labelSynthetic: true });
    expect(body.is_aigc).toBe(true);
  });

  it('cuts a title at 90 UTF-16 units', () => {
    expect(utf16Slice('a'.repeat(100), 90)).toHaveLength(90);
    expect(utf16Slice(`😊${'b'.repeat(90)}`, 90).length).toBeLessThanOrEqual(90);
  });
});

describe('TikTok errors', () => {
  it('tells the owner what an unaudited app and an unverified photo address mean', () => {
    const unaudited = classifyTikTok(403, 'unaudited_client_can_only_post_to_private_accounts');
    expect(unaudited.class).toBe('user_fixable');
    expect(unaudited.ownerAction).toMatch(/inbox|download/i);
    const url = classifyTikTok(403, 'url_ownership_unverified');
    expect(url.ownerAction).toMatch(/domain|download/i);
    expect(classifyTikTok(500, 'internal_error').mayHavePublished).toBe(true);
  });
});

describe('TikTok connector safety', () => {
  const target = {
    caption: 'A letter.', postType: 'carousel', media: [img('https://media.example/1.jpg')],
    overrides: { consentGiven: true, tiktokPostMode: 'MEDIA_UPLOAD' }, disclosure: {},
  } as unknown as Parameters<TikTokConnector['publish']>[1];
  const creds = { accountId: 'acct', accessToken: async () => 'x' };

  it('cannot search for a post, so the engine hands uncertain publishes to a person', () => {
    expect(new TikTokConnector({ sessions: async () => ({ openId: 'o', accessToken: 'a' }) }).canFindExisting).toBe(false);
  });

  it('an expired sign-in asks for reconnecting and says nothing was posted', async () => {
    const c = new TikTokConnector({
      sessions: async () => { throw new TikTokAuthError('access_token_invalid', 'The saved TikTok sign-in has run out.'); },
      fetch: async () => { throw new Error('should not be called'); },
    });
    const r = await c.publish(creds, target);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('tiktok.access_token_invalid');
      expect(r.error.mayHavePublished).toBe(false);
      expect(r.error.affectsAccount).toBe(true);
    }
  });

  it('a slideshow waiting in the TikTok inbox is not reported as published', async () => {
    const c = new TikTokConnector({
      sessions: async () => ({ openId: 'o', accessToken: 'a' }),
      fetch: async () => new Response(JSON.stringify({ data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } }), { status: 200 }),
    });
    const st = await c.getStatus(creds, 'pub_1');
    expect(st.state).toBe('processing');
    expect(st.error?.code).toBe('tiktok.in_inbox');
  });
});

describe('TikTok unclear answers', () => {
  const target = {
    caption: 'A letter.', postType: 'carousel', media: [img('https://media.example/1.jpg')],
    overrides: { consentGiven: true, tiktokPostMode: 'MEDIA_UPLOAD' }, disclosure: {},
  } as unknown as Parameters<TikTokConnector['publish']>[1];
  const creds = { accountId: 'acct', accessToken: async () => 'x' };

  it('a success answer with no publish id may have posted, so a person checks', async () => {
    const c = new TikTokConnector({ sessions: async () => ({ openId: 'o', accessToken: 'a' }), fetch: async () => new Response('not json', { status: 200 }) });
    const r = await c.publish(creds, target);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: 'tiktok.unclear_answer', mayHavePublished: true });
  });

  it('a sign-in problem while checking an accepted post keeps checking it', async () => {
    const c = new TikTokConnector({
      sessions: async () => { throw new TikTokAuthError('access_token_invalid', 'The saved TikTok sign-in has run out.'); },
      fetch: async () => { throw new Error('should not be called'); },
    });
    expect((await c.getStatus(creds, 'pub_1')).state).toBe('processing');
  });

  it('a refused status question keeps checking the same post instead of failing it', async () => {
    const c = new TikTokConnector({
      sessions: async () => ({ openId: 'o', accessToken: 'a' }),
      fetch: async () => new Response(JSON.stringify({ error: { code: 'access_token_invalid', message: 'expired' } }), { status: 401 }),
    });
    const st = await c.getStatus(creds, 'pub_1');
    expect(st.state).toBe('processing');
    expect(st.error?.affectsAccount).toBe(true);
  });

  it('a busy TikTok during token renewal is not treated as a dead sign-in', async () => {
    const c = new TikTokConnector({
      sessions: async () => { throw new TikTokAuthError('http_503', 'TikTok did not return a token.'); },
      fetch: async () => { throw new Error('should not be called'); },
    });
    const r = await c.publish(creds, target);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ class: 'retryable', mayHavePublished: false });
  });
});

describe('TikTok sign-in URL', () => {
  it('asks for photo posting and a user id, and keeps the secret off the URL', () => {
    const url = tiktokAuthorizeUrl('ck_test', 'https://app.example/api/connect/tiktok/callback', 'state.1');
    expect(url).toContain('client_key=ck_test');
    expect(url).toContain('video.publish');
    expect(url).toContain('video.upload');
    expect(url).not.toContain('secret');
  });

  it('reads a token response', async () => {
    const http = async (input: string) => {
      if (input.includes('/oauth/token')) {
        return new Response(JSON.stringify({
          access_token: 'act', refresh_token: 'rft', open_id: 'oid', expires_in: 3600, refresh_expires_in: 86400, scope: 'video.upload',
        }));
      }
      return new Response(JSON.stringify({ data: { user: { open_id: 'oid', username: 'zip', display_name: 'Pine Hill' } }, error: { code: 'ok' } }));
    };
    const tokens = await tiktokSignIn({ clientKey: 'ck', clientSecret: 'cs', redirectUri: 'https://app.example/cb', code: 'abc', fetch: http, now: () => 1_000 });
    expect(tokens).toMatchObject({ openId: 'oid', username: 'zip', accessToken: 'act' });
    expect(tokens.expiresAt).toBe(1_000 + 3_600_000);
  });
});

describe('TikTok connector', () => {
  it('sends an inbox draft and keeps it unpublished until the person posts it in TikTok', async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const http = async (input: string, init?: RequestInit) => {
      calls.push({ url: input, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (input.endsWith('/content/init/')) {
        return new Response(JSON.stringify({ data: { publish_id: 'p_pub_url~1' }, error: { code: 'ok', message: '' } }));
      }
      return new Response(JSON.stringify({ data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } }));
    };
    const c = new TikTokConnector({ sessions: async () => ({ openId: 'oid', accessToken: 'act' }), fetch: http });
    const result = await c.publish(
      { accountId: 'acc', accessToken: async () => { throw new Error('unused'); } },
      {
        targetId: 't', accountId: 'acc', postType: 'carousel', caption: 'A letter on the table.',
        overrides: { consentGiven: true, tiktokPostMode: 'MEDIA_UPLOAD' },
        media: [img('https://media.example/1.jpg'), img('https://media.example/2.jpg')],
        disclosure: {}, scheduledAt: new Date().toISOString(),
      },
    );
    expect(result).toMatchObject({ ok: true, platformPostId: 'p_pub_url~1', state: 'processing' });
    const init = calls.find((x) => x.url.endsWith('/content/init/'))!.body as { post_mode: string; is_aigc?: boolean };
    expect(init.post_mode).toBe('MEDIA_UPLOAD');
    expect(init.is_aigc).toBeUndefined();
    const status = await c.getStatus({ accountId: 'acc', accessToken: async () => { throw new Error('unused'); } }, 'p_pub_url~1');
    expect(status).toMatchObject({ state: 'processing', error: { code: 'tiktok.in_inbox' } });
  });

  it('refuses to post without the owner\'s consent', async () => {
    const c = new TikTokConnector({ sessions: async () => ({ openId: 'o', accessToken: 'a' }), fetch: async () => { throw new Error('should not be called'); } });
    const result = await c.publish(
      { accountId: 'acc', accessToken: async () => '' },
      { targetId: 't', accountId: 'acc', postType: 'carousel', caption: 'Hi', overrides: {}, media: [img('https://media.example/1.jpg')], disclosure: {}, scheduledAt: new Date().toISOString() },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('tiktok.consent');
  });
});

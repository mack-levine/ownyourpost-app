import 'server-only';
import { randomUUID } from 'node:crypto';
import {
  BlueskyConnector, DiscordConnector, FacebookPageConnector, InstagramConnector, LinkedInConnector, MastodonConnector, PinterestConnector, PLATFORM_LABELS, SlackConnector,
  TelegramConnector, ThreadsConnector, TikTokConnector, XConnector, YouTubeConnector, type Connector, type Platform,
} from '@sentstamp/connectors';
import { InlineQueue, PgStore, PublishEngine, pgFollowUpStore, runFollowUps, supabaseRpc } from '@sentstamp/engine';
import { blueskySessions, type SecretStore } from '@/lib/bluesky-sessions';
import { facebookSessions } from '@/lib/facebook-sessions';
import { discordSessions, mastodonSessions, slackSessions, telegramSessions } from '@/lib/free-sessions';
import { signingMedia, type SignMedia } from '@/lib/fresh-media';
import { instagramSessions } from '@/lib/instagram-sessions';
import { linkedinSessions } from '@/lib/linkedin-sessions';
import { pinterestSessions } from '@/lib/pinterest-sessions';
import { platformApp } from '@/lib/platform-apps';
import { MEDIA_BUCKET, uploadSecret } from '@/lib/media-server';
import { publicFetch } from '@/lib/public-fetch';
import { mediaPublicBase, publicMediaUrl } from '@/lib/public-media';
import { threadsSessions } from '@/lib/threads-sessions';
import { tiktokSessions } from '@/lib/tiktok-sessions';
import { youtubeSessions } from '@/lib/youtube-sessions';
import { xApp, xSpend } from '@/lib/x-connect';
import { xSessions } from '@/lib/x-sessions';
import { adminClient } from '@/lib/supabase/admin';
import { tokenKey } from '@/lib/token-box';

// The publishing engine that actually posts, for one run of /api/publish. Unlike lib/engine.ts (owner
// actions only), this one has real connectors and a queue that holds jobs for the length of the run.
// Bluesky, Threads, Instagram, Facebook Pages, Mastodon, Telegram, Discord, Slack, Pinterest, X, LinkedIn, YouTube and TikTok photo posts are what Own Your Post sends itself. TikTok still needs a
// verified media domain and, for public posts, an audit. Everything else is hand-posted.
export function publisher() {
  const db = adminClient();
  const connector = liveConnectors(db);
  const store = new PgStore(supabaseRpc(db));
  const queue = new InlineQueue();
  const connectorFor = (platform: Platform): Connector => {
    const c = connector(platform);
    if (!c) throw new Error(`Own Your Post does not post to ${PLATFORM_LABELS[platform]} itself yet.`);
    return c;
  };
  const engine = new PublishEngine({
    store, queue,
    connector: connectorFor,
    // The connectors sign in through their session providers; no bare access token is handed around.
    credentials: (account) => ({ accountId: account.id, accessToken: async () => { throw new Error('not used'); } }),
    // Alerts are pushed by /api/notify, which the same every-minute wake calls.
    notifier: { send: async () => false },
    rng: Math.random,
    newToken: randomUUID,
    hooks: { onError: (e, where) => console.error(`publish ${where}:`, e instanceof Error ? e.message : 'error') },
  });
  // Follow-up replies (migration 0072): sent after the posts, with the same connectors and posting limits.
  const followUps = (stopAt?: number) => runFollowUps({
    store: pgFollowUpStore(supabaseRpc(db), store),
    connector: (platform) => connectorFor(platform),
    credentials: (account) => ({ accountId: account.id, accessToken: async () => { throw new Error('not used'); } }),
    limits: (conn, accountId) => engine.cfg.limits(conn.capabilities(), accountId),
    onError: (e, targetId) => console.error(`follow-up ${targetId}:`, e instanceof Error ? e.message : 'error'),
  }, { stopAt });
  return { engine, queue, store, followUps };
}

/** The saved, sealed sign-ins, read and renewed through the service role. */
export function accountSecrets(db: ReturnType<typeof adminClient>): SecretStore {
  return {
    load: async (accountId) => {
      const { data, error } = await db.rpc('engine_account_secret', { p_account_id: accountId });
      if (error) throw new Error(`engine_account_secret: ${error.code}`);
      return (data ?? null) as { ciphertext: string; version: number } | null;
    },
    save: async (accountId, ciphertext, expectVersion) => {
      const { data, error } = await db.rpc('engine_save_account_secret', {
        p_account_id: accountId, p_ciphertext: ciphertext, p_expect_version: expectVersion,
      });
      if (error) throw new Error(`engine_save_account_secret: ${error.code}`);
      return data === true;
    },
  };
}

/**
 * The connectors Own Your Post publishes with, signed in through the saved, sealed tokens. Also used by /api/results
 * to read post numbers, which only reads. Null for a platform Own Your Post does not post to itself.
 */
export function liveConnectors(db: ReturnType<typeof adminClient>): (platform: Platform) => Connector | null {
  const secrets = accountSecrets(db);
  const log = (msg: string) => console.warn(msg);
  // Photos and videos are signed for an hour: Meta's platforms fetch them while it prepares the post, which can take a while.
  const sign: SignMedia = async (assetIds) => {
    const out = new Map<string, string>();
    const { data, error } = await db.from('media_assets').select('id, r2_key').in('id', assetIds);
    if (error) throw new Error(`media_assets: ${error.code}`);
    const keyToId = new Map((data ?? []).map((a) => [a.r2_key as string, a.id as string]));
    if (!keyToId.size) return out;
    const signed = await db.storage.from(MEDIA_BUCKET).createSignedUrls([...keyToId.keys()], 3600);
    // The whole call failing is storage being unreachable (signingMedia retries); one missing item is a gone photo.
    if (signed.error) throw new Error(`storage: ${signed.error.message}`);
    for (const s of signed.data ?? []) {
      const id = s.path ? keyToId.get(s.path) : undefined;
      if (id && s.signedUrl) out.set(id, s.signedUrl);
    }
    return out;
  };
  // TikTok only accepts a pull URL on a prefix the app has verified. Photos are served from this app
  // at the media origin in brand.ts. The others keep the storage host.
  const signTikTok: SignMedia = async (assetIds) => {
    const base = mediaPublicBase();
    let secret = '';
    try { secret = uploadSecret(); } catch { /* no valid key: use the storage host */ }
    if (!base || !secret) return sign(assetIds);
    const out = new Map<string, string>();
    const { data, error } = await db.from('media_assets').select('id, r2_key').in('id', assetIds);
    if (error) throw new Error(`media_assets: ${error.code}`);
    const now = Date.now();
    for (const row of data ?? []) out.set(row.id as string, publicMediaUrl(base, row.r2_key as string, secret, now));
    return out;
  };
  const bluesky = signingMedia(new BlueskyConnector({ sessions: blueskySessions(secrets, tokenKey(), { log }) }), sign);
  const threads = signingMedia(new ThreadsConnector({ sessions: threadsSessions(secrets, tokenKey(), { log }) }), sign);
  const instagram = signingMedia(new InstagramConnector({ sessions: instagramSessions(secrets, tokenKey(), { log }) }), sign);
  const facebook = signingMedia(new FacebookPageConnector({ sessions: facebookSessions(secrets, tokenKey()) }), sign);
  const tiktok = signingMedia(new TikTokConnector({ sessions: tiktokSessions(secrets, tokenKey(), { log }) }), signTikTok);
  // A Mastodon server is one the owner named, so it is reached only at public addresses; Own Your Post's own
  // storage is read with the ordinary fetch.
  const mastodon = signingMedia(new MastodonConnector({ sessions: mastodonSessions(secrets, tokenKey()), fetch: publicFetch, mediaFetch: fetch }), sign);
  // Telegram's and Discord's addresses carry their secret, so they also go through publicFetch, which the
  // framework does not trace; Slack's token is in a header but is sent the same way for one rule.
  const telegram = signingMedia(new TelegramConnector({ sessions: telegramSessions(secrets, tokenKey()), fetch: publicFetch, mediaFetch: fetch }), sign);
  const discord = signingMedia(new DiscordConnector({ sessions: discordSessions(secrets, tokenKey()), fetch: publicFetch, mediaFetch: fetch }), sign);
  // Pinterest fetches a photo from its signed address itself; a video is read here and uploaded.
  const pinterest = signingMedia(new PinterestConnector({ sessions: pinterestSessions(secrets, tokenKey(), () => platformApp('pinterest'), { log }) }), sign);
  const slack = signingMedia(new SlackConnector({ sessions: slackSessions(secrets, tokenKey()), fetch: publicFetch, mediaFetch: fetch }), sign);
  // Every YouTube upload is one a person approved (migration 0050); the video streams from storage to Google.
  const youtube = signingMedia(new YouTubeConnector({ sessions: youtubeSessions(secrets, tokenKey(), () => platformApp('youtube'), { log }) }), sign);
  // X charges per post: every publish is counted first, and stopped if this month's optional cap (engine_config x_monthly_post_cap) is reached.
  const x = signingMedia(new XConnector({ sessions: xSessions(secrets, tokenKey(), xApp, { log }), spend: xSpend(db) }), sign);
  // A member's own LinkedIn profile. The 60-day sign-in is not renewable; an expired one asks the owner to connect again.
  const linkedin = signingMedia(new LinkedInConnector({ sessions: linkedinSessions(secrets, tokenKey(), { log }) }), sign);

  return (platform) => {
    if (platform === 'bluesky') return bluesky;
    if (platform === 'threads') return threads;
    if (platform === 'instagram') return instagram;
    if (platform === 'facebook_page') return facebook;
    if (platform === 'tiktok') return tiktok;
    if (platform === 'mastodon') return mastodon;
    if (platform === 'telegram') return telegram;
    if (platform === 'discord') return discord;
    if (platform === 'slack') return slack;
    if (platform === 'youtube') return youtube;
    if (platform === 'pinterest') return pinterest;
    if (platform === 'x') return x;
    if (platform === 'linkedin') return linkedin;
    return null;
  };
}

// Linking accounts: the order platforms are shown in, what linking means on each, and where a link
// action returns to. Plain data and functions, shared by the Link accounts screen, each business's
// Accounts page and the actions behind them.
import { PLATFORM_LABELS } from './platforms';

export type PlatformKey = keyof typeof PLATFORM_LABELS;

/** The order the platform tiles are shown in. Every platform in PLATFORM_LABELS appears once. */
export const PLATFORM_ORDER: PlatformKey[] = [
  'instagram', 'facebook_page', 'threads', 'tiktok', 'youtube', 'x', 'bluesky', 'linkedin', 'pinterest', 'google_business',
  'mastodon', 'telegram', 'discord', 'slack', 'substack', 'reddit',
];

/** Platforms Own Your Post can post to by itself today. On every other one the owner posts and is reminded. */
export const POSTS_ITSELF = new Set<string>(['bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack', 'youtube', 'pinterest', 'x', 'linkedin']);

/** Platforms connected by pasting what the owner made there: a bot token, a webhook address, an app token. */
export const PASTE_PLATFORMS = new Set<string>(['telegram', 'discord', 'slack']);

/** Platforms connected by approving Own Your Post on Meta's own screens. */
export const META_PLATFORMS = new Set<string>(['threads', 'instagram', 'facebook_page']);

/** Platforms where one tap opens the app with the words already filled in. */
export const OPENS_FILLED_IN = new Set<string>(['x', 'bluesky', 'threads', 'mastodon', 'telegram', 'pinterest']);

/** What a tile says under the platform's name. Everywhere else one tap copies the words and opens the app. */
export function whatLinkingDoes(platform: string): string {
  if (POSTS_ITSELF.has(platform)) return 'Can post by itself';
  if (OPENS_FILLED_IN.has(platform)) return 'You post; one tap opens it filled in';
  return 'You post; one tap copies the words and opens it';
}

/** The example shown in the handle box. */
export function handleExample(platform: string): string {
  switch (platform) {
    case 'bluesky': return 'name.bsky.social';
    case 'facebook_page': return 'yourpage';
    case 'linkedin': return 'your-name';
    case 'google_business': return 'your-business';
    case 'mastodon': return 'name@mastodon.social';
    case 'telegram': return '@yourchannel';
    case 'discord': return 'channel-name';
    case 'slack': return 'channel-name';
    case 'substack': return '@yourname';
    case 'reddit': return 'your_username';
    default: return '@yourhandle';
  }
}

/** Notices that mean the link itself did not happen, so the tile's form is shown open again. */
export const LINK_FAILED = new Set([
  'failed', 'bad_handle', 'exists', 'platform_blocked', 'owner_only', 'not_app_password',
  'telegram_bad_token', 'discord_bad_webhook', 'slack_bad_token', 'slack_bad_channel',
]);

/**
 * Where a link action returns to, with its notice. `back` comes from a hidden form field, so it is
 * treated as a word, never as an address: 'link' means the Link accounts screen, anything else the
 * business's own Accounts page.
 */
export function linkReturn(back: unknown, workspaceId: string, notice: string, opts: { platform?: string; why?: string } = {}): string {
  const q = new URLSearchParams({ notice });
  if (opts.why) q.set('why', opts.why);
  if (opts.platform && opts.platform in PLATFORM_LABELS) q.set('p', opts.platform);
  if (back === 'link') {
    q.set('w', workspaceId);
    return `/link?${q.toString()}#b-${workspaceId}`;
  }
  return `/w/${workspaceId}/accounts?${q.toString()}`;
}

import type { Platform, PlatformCapabilities, PostType, PostTypeCapability } from '../types';
import { bluesky } from './bluesky';
import { discord } from './discord';
import { facebook_page } from './facebook_page';
import { google_business } from './google_business';
import { instagram } from './instagram';
import { linkedin } from './linkedin';
import { mastodon } from './mastodon';
import { pinterest } from './pinterest';
import { reddit } from './reddit';
import { slack } from './slack';
import { substack } from './substack';
import { telegram } from './telegram';
import { threads } from './threads';
import { tiktok } from './tiktok';
import { x } from './x';
import { youtube } from './youtube';

export { bluesky, discord, facebook_page, google_business, instagram, linkedin, mastodon, pinterest, reddit, slack, substack, telegram, threads, tiktok, x, youtube };

export const CAPABILITIES: Readonly<Record<Platform, PlatformCapabilities>> = {
  instagram, facebook_page, threads, tiktok, youtube, pinterest, linkedin, x, bluesky, google_business,
  mastodon, telegram, discord, slack, substack, reddit,
};

export const PLATFORMS = Object.keys(CAPABILITIES) as Platform[];

export const PLATFORM_LABELS: Readonly<Record<Platform, string>> = {
  instagram: 'Instagram',
  facebook_page: 'Facebook',
  threads: 'Threads',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  pinterest: 'Pinterest',
  linkedin: 'LinkedIn',
  x: 'X',
  bluesky: 'Bluesky',
  google_business: 'Google Business Profile',
  mastodon: 'Mastodon',
  telegram: 'Telegram',
  discord: 'Discord',
  slack: 'Slack',
  substack: 'Substack',
  reddit: 'Reddit',
};

export function getCapabilities(platform: Platform): PlatformCapabilities {
  const caps = CAPABILITIES[platform];
  if (!caps) throw new Error(`No capabilities for platform ${String(platform)}`);
  return caps;
}

export function postTypeCapability(caps: PlatformCapabilities, type: PostType): PostTypeCapability | undefined {
  return caps.postTypes.find((p) => p.type === type);
}

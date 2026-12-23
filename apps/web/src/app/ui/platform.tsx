import { PLATFORM_LABELS } from '@/lib/platforms';

const SHORT: Record<string, string> = {
  instagram: 'IG', facebook_page: 'f', threads: '@', tiktok: 'TT', youtube: 'YT', pinterest: 'P', linkedin: 'in', x: 'X', bluesky: 'Bs', google_business: 'G',
  mastodon: 'M', telegram: 'Tg', discord: 'Dc', slack: 'Sl', substack: 'S', reddit: 'r/',
};

/** The one or two letters that stand for a platform. Decoration only: always show or read out its name too. */
export const platformShort = (platform: string) => SHORT[platform] ?? '?';

export const platformLabel = (platform: string) => PLATFORM_LABELS[platform as keyof typeof PLATFORM_LABELS] ?? platform;

/**
 * Bluesky handles are full addresses and read as typed; a Mastodon handle (name@server) and a private
 * Telegram channel's number get one @ in front or none; a Reddit user reads u/name; everywhere else a handle reads with an @.
 */
export const handleText = (platform: string, handle: string) =>
  platform === 'reddit' ? `u/${handle}` : platform === 'bluesky' || (platform === 'telegram' && handle.startsWith('-')) ? handle : platform === 'discord' || platform === 'slack' ? `#${handle}` : `@${handle}`;

/** A platform's two-letter mark in its own color. The name is read out; the letters are decoration. */
export function Pf({ platform, large }: { platform: string; large?: boolean }) {
  return (
    <span className={`pf pf-${platform}${large ? ' lg' : ''}`} title={platformLabel(platform)}>
      <span aria-hidden="true">{platformShort(platform)}</span>
      <span className="sr">{platformLabel(platform)}</span>
    </span>
  );
}

export { businessColor, colorForPlace } from '@/lib/business-color';

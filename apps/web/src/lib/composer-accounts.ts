import { captionRule, THREAD_PLATFORMS, type Platform } from '@sentstamp/connectors';
import { PLATFORM_LABELS } from '@/lib/platforms';
import type { ComposerAccount } from '@/app/w/[workspaceId]/posts/new/composer';

/** The account columns the composer reads. */
export const COMPOSER_ACCOUNT_COLUMNS = 'id, platform, handle, publish_mode, caption_max, caption_max_detected, crosspost_default';

/** Platforms where Own Your Post can post a thread by itself. Threads needs a permission it does not ask for yet. */
export const AUTO_THREADS = new Set(['bluesky', 'mastodon', 'x']);

/** An account as the composer shows it: its label, its own caption limit, who posts to it and whether a thread can go there. */
export function composerAccount(a: {
  id: string; platform: string; handle: string; publish_mode?: string | null; caption_max?: number | null; caption_max_detected?: number | null;
  crosspost_default?: boolean | null;
}): ComposerAccount {
  const rule = captionRule(a.platform, 'text', { captionMax: a.caption_max, captionMaxDetected: a.caption_max_detected });
  const auto = !!a.publish_mode && a.publish_mode !== 'assisted';
  return {
    id: a.id, platform: a.platform, handle: a.handle, label: `${PLATFORM_LABELS[a.platform as Platform]} @${a.handle}`,
    max: rule?.max ?? null, unit: rule?.unit ?? null, ...(rule?.maxBytes !== undefined ? { maxBytes: rule.maxBytes } : {}),
    auto, threads: THREAD_PLATFORMS.has(a.platform) && (!auto || AUTO_THREADS.has(a.platform)),
    onForNew: !!a.crosspost_default,
  };
}

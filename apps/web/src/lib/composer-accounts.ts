import { getCapabilities, type Platform } from '@sentstamp/connectors';
import { PLATFORM_LABELS } from '@/lib/platforms';
import type { ComposerAccount } from '@/app/w/[workspaceId]/posts/new/composer';

/** An account as the composer shows it: its label, its platform's caption limit and who posts to it. */
export function composerAccount(a: { id: string; platform: string; handle: string; publish_mode?: string | null }): ComposerAccount {
  const caption = getCapabilities(a.platform as Platform).postTypes.find((p) => p.type === 'text')?.caption ?? null;
  return {
    id: a.id, platform: a.platform, handle: a.handle, label: `${PLATFORM_LABELS[a.platform as Platform]} @${a.handle}`,
    max: caption?.max ?? null, weighted: caption?.unit === 'x_weighted', auto: !!a.publish_mode && a.publish_mode !== 'assisted',
  };
}

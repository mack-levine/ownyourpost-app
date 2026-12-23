'use server';

import { requireWorkspaceAction } from '@/lib/auth';
import type { Reworded } from '@/lib/match-wording';
import { rewordLines } from '@/lib/reword-lines';
import { studioProviders } from '@/lib/studio-keys';

/** The lines of a post that break without their link, reworded, for the person to read before anything is saved. */
export async function rewordWithoutLinks(workspaceId: string, main: string): Promise<Reworded | null> {
  await requireWorkspaceAction(workspaceId, 'post.draft');
  if (typeof main !== 'string' || main.length > 10_000) return null;
  const { text } = await studioProviders(workspaceId);
  return rewordLines(main, text);
}

import type { Reworded } from '@/lib/match-wording';
import { rewordWithoutLinks } from './reword-action';

/** Asks for the rewording from the browser. Null when it failed or no answer came: a lost connection never locks the Save button. */
export const askReworded = (workspaceId: string, main: string): Promise<Reworded | null> => Promise.race([
  rewordWithoutLinks(workspaceId, main).catch(() => null),
  new Promise<null>((resolve) => { setTimeout(resolve, 30_000, null); }),
]);

// "Match the others" on the post page: what to save so that some accounts say the post's main words again.
// Pure; the action in posts/[postId]/actions.ts reads the post and saves the plan with revise_post_with_threads.
import { accountMax, getCapabilities, threadParts, validateTarget, type Platform, type PostType, type Rendition } from '@sentstamp/connectors';
import { handlesFor, resolveParts, resolveTags, type TaggedPerson } from '@sentstamp/connectors/tags';
import { hasBlank } from '@sentstamp/slideshow';
import { resolveSplit, splitRule } from './auto-split';
import { composerAccount } from './composer-accounts';
import { brokenLines, leavesLinksOut, wordingOf, type Reworded } from './match-wording';

export interface MatchAccount {
  id: string; platform: string; handle: string; publish_mode?: string | null; caption_max?: number | null; caption_max_detected?: number | null;
}
export interface MatchTarget {
  id: string; account_id: string; status: string; post_type: string | null; scheduled_in_app?: string | null;
  overrides: Record<string, unknown> | null; social_accounts: MatchAccount | null;
}
export interface MatchPost { base_caption: string; scheduled_at: string | null; post_targets: MatchTarget[] }

const own = (t: MatchTarget) => (typeof t.overrides?.caption === 'string' && t.overrides.caption ? t.overrides.caption : null);

/** How one account on a saved post compares with the main words. */
export function targetWording(t: Pick<MatchTarget, 'overrides' | 'social_accounts'>, main: string, people: TaggedPerson[], reworded?: Reworded) {
  const a = t.social_accounts;
  if (!a) return { state: 'same' as const, match: null };
  const words = own(t as MatchTarget) ?? main;
  return wordingOf(a.platform, main, own(t as MatchTarget), threadParts(t.overrides), splitRule(composerAccount(a), words, handlesFor(people, a.platform)), reworded);
}

export type MatchPlan =
  | { ok: true; targets: Record<string, unknown>[]; parts: Record<string, string[]>; matched: number }
  | { ok: false; why: 'nothing' | 'no_fit' | 'blank' | 'broken' };

/** The full list revise_post_with_threads takes: the asked accounts with the main words, every other one as it is. */
export function planMatch(post: MatchPost, targetIds: Set<string>, media: Rendition[], people: TaggedPerson[], reworded?: Reworded): MatchPlan {
  const targets: Record<string, unknown>[] = [];
  const parts: Record<string, string[]> = {};
  let matched = 0;
  for (const t of post.post_targets.filter((x) => x.status !== 'cancelled')) {
    const a = t.social_accounts;
    if (!a) return { ok: false, why: 'nothing' };
    const o = t.overrides ?? {};
    const had = threadParts(o);
    let caption = own(t);
    let thread = had;
    const w = targetIds.has(t.id) ? targetWording(t, post.base_caption, people, reworded) : null;
    if (w?.state === 'own' && w.match !== null) {
      if (leavesLinksOut(a.platform) && brokenLines(post.base_caption, reworded).length) return { ok: false, why: 'broken' };
      if (post.scheduled_at && hasBlank(w.match)) return { ok: false, why: 'blank' };
      const handles = handlesFor(people, a.platform);
      const c = composerAccount(a);
      caption = w.match === post.base_caption ? null : w.match;
      thread = resolveSplit(w.match, splitRule(c, w.match, handles), c.threads).parts;
      // The platform's own rules, on the new words: anything these words break that the old ones didn't.
      const check = (text: string, p: string[] | null) => {
        const max = accountMax({ captionMax: a.caption_max, captionMaxDetected: a.caption_max_detected });
        return validateTarget(getCapabilities(a.platform as Platform), {
          targetId: t.id, accountId: a.id, postType: (t.post_type ?? 'text') as PostType, caption: resolveTags(text, a.platform, handles),
          overrides: { ...o, parts: p ? resolveParts(p, a.platform, handles) : undefined, ...(max ? { captionMax: max } : {}) },
          media, disclosure: {}, scheduledAt: post.scheduled_at ?? new Date().toISOString(),
        }).filter((r) => r.severity === 'error').map((r) => r.code);
      };
      const before = new Set(check(own(t) ?? post.base_caption, had));
      if (check(w.match, thread).some((code) => code.startsWith('caption.') || !before.has(code))) return { ok: false, why: 'no_fit' };
      matched++;
    }
    // Left out, trialReel stays as it is (migration 0070).
    targets.push({
      accountId: t.account_id, postType: t.post_type ?? 'text', ...(caption ? { caption } : {}),
      ...(o.boardId ? { boardId: o.boardId, title: o.title ?? '', link: o.link ?? '' } : {}),
    });
    if (thread) parts[t.account_id] = thread;
  }
  return matched ? { ok: true, targets, parts, matched } : { ok: false, why: 'nothing' };
}

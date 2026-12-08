import 'server-only';
import { queryCreatorInfo } from '@sentstamp/connectors';
import { adminClient } from '@/lib/supabase/admin';
import { hasTokenKey, tokenKey } from '@/lib/token-box';
import { tiktokSessions } from '@/lib/tiktok-sessions';
import type { CreatorState } from '@/lib/tiktok-creator-state';

export type { CreatorState };

function secrets() {
  const db = adminClient();
  return {
    load: async (accountId: string) => {
      const { data, error } = await db.rpc('engine_account_secret', { p_account_id: accountId });
      if (error) throw new Error('secret');
      return (data ?? null) as { ciphertext: string; version: number } | null;
    },
    // A renewed sign-in must be kept, or the publisher is left holding the old one TikTok just replaced.
    save: async (accountId: string, ciphertext: string, expectVersion: number) => {
      const { data, error } = await db.rpc('engine_save_account_secret', {
        p_account_id: accountId, p_ciphertext: ciphertext, p_expect_version: expectVersion,
      });
      if (error) throw new Error('secret');
      return data === true;
    },
  };
}

/** Fresh creator settings for one connected TikTok account. Called on each render of the post form. */
export async function loadTikTokCreator(accountId: string): Promise<CreatorState> {
  if (!hasTokenKey()) return { ok: false, message: 'TikTok sign-in is not ready on this site.' };
  try {
    const session = await tiktokSessions(secrets(), tokenKey())(accountId);
    const info = await queryCreatorInfo(fetch, session.accessToken);
    if (!info.nickname && !info.username) return { ok: false, message: 'TikTok did not name this account. Connect it again.' };
    if (!info.privacyOptions.length) return { ok: false, message: 'TikTok did not offer privacy choices. Try again in a minute.' };
    return { ok: true, ...info, sample: false };
  } catch {
    return { ok: false, message: 'TikTok did not return this account’s settings. Connect it again, then reopen this page.' };
  }
}

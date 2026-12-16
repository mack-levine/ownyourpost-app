import { describe, expect, it } from 'vitest';
import { seal } from '../token-box';
import { replyTokens } from './native-tokens';

const key = Buffer.alloc(32, 3);
const tokens = (userId: string, accessToken: string) => JSON.stringify({ via: 'unified', userId, username: 'u', accessToken, obtainedAt: 1 });

describe('replyTokens', () => {
  const rows = new Map<string, string>([
    ['acct-broken', 'not sealed'],
    ['acct-other', seal(key, tokens('999', 'wrong-account'), 'acct-other')],
    ['acct-good', seal(key, tokens('1001', 'right-token'), 'acct-good')],
  ]);
  const store = { load: async (id: string) => (rows.has(id) ? { ciphertext: rows.get(id)!, version: 1 } : null), save: async () => false };

  it('skips missing, unreadable and other-account sign-ins and uses the one for this account', async () => {
    const t = replyTokens(async () => ['acct-missing', 'acct-broken', 'acct-other', 'acct-good'], store, key);
    expect(await t('1001')).toBe('right-token');
  });
  it('refuses when no saved sign-in matches', async () => {
    const t = replyTokens(async () => ['acct-other'], store, key);
    await expect(t('1001')).rejects.toThrow(/Connect it again/);
  });
});

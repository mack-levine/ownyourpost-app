import { describe, expect, it } from 'vitest';
import { startingAccounts } from './starting-accounts';

const acct = (id: string, onForNew = false) => ({ id, onForNew });

describe('startingAccounts', () => {
  it('starts a new post with the accounts marked on, and nothing else', () => {
    expect(startingAccounts([acct('a', true), acct('b'), acct('c', true)], undefined, false)).toEqual(['a', 'c']);
    expect(startingAccounts([acct('a'), acct('b')], undefined, false)).toEqual([]);
    // A new post from a library photo has no accounts of its own yet.
    expect(startingAccounts([acct('a'), acct('b', true)], [], false)).toEqual(['b']);
  });

  it('keeps a saved or copied post’s own accounts over the marks', () => {
    expect(startingAccounts([acct('a', true), acct('b')], ['b'], false)).toEqual(['b']);
    expect(startingAccounts([acct('a', true), acct('b')], ['b'], true)).toEqual(['b']);
  });

  it('never applies the marks to an edit', () => {
    expect(startingAccounts([acct('a', true), acct('b', true)], [], true)).toEqual([]);
  });

  it('ticks the only account a business has, marked or not', () => {
    expect(startingAccounts([acct('a')], undefined, false)).toEqual(['a']);
    expect(startingAccounts([acct('a')], [], true)).toEqual(['a']);
  });
});

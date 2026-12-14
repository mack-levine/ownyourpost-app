import { describe, expect, it } from 'vitest';
import { startingAccounts } from './starting-accounts';

const acct = (id: string, onForNew = false) => ({ id, onForNew });

describe('startingAccounts', () => {
  it('starts a post with no accounts of its own with the accounts marked on, and nothing else', () => {
    expect(startingAccounts([acct('a', true), acct('b'), acct('c', true)], undefined)).toEqual(['a', 'c']);
    expect(startingAccounts([acct('a'), acct('b')], undefined)).toEqual([]);
  });

  it('keeps a saved or copied post’s own accounts over the marks', () => {
    expect(startingAccounts([acct('a', true), acct('b')], ['b'])).toEqual(['b']);
  });

  it('never applies the marks to an edit or a copy whose accounts are all gone', () => {
    expect(startingAccounts([acct('a', true), acct('b', true)], [])).toEqual([]);
  });

  it('ticks the only account a business has, marked or not', () => {
    expect(startingAccounts([acct('a')], undefined)).toEqual(['a']);
    expect(startingAccounts([acct('a')], [])).toEqual(['a']);
  });
});

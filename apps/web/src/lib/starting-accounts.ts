/**
 * The accounts a post starts with ticked. A saved or copied post keeps its own accounts (`saved`), even when
 * none of them are left. A business with one account starts with it. Only a post that starts with no accounts
 * of its own (`saved` undefined: a blank post, or one from a library photo) takes the accounts marked
 * "On for new posts".
 */
export function startingAccounts(accounts: { id: string; onForNew: boolean }[], saved: string[] | undefined): string[] {
  if (saved?.length) return saved;
  if (accounts.length === 1) return [accounts[0]!.id];
  return saved ? [] : accounts.filter((a) => a.onForNew).map((a) => a.id);
}

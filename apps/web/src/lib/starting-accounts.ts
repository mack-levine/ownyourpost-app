/**
 * The accounts a post starts with ticked. A saved or copied post keeps its own accounts. A business with one
 * account starts with it. Otherwise a new post starts with the accounts marked "On for new posts"; an edit
 * of a saved post never picks up those marks.
 */
export function startingAccounts(
  accounts: { id: string; onForNew: boolean }[], saved: string[] | undefined, editing: boolean,
): string[] {
  if (saved?.length) return saved;
  if (accounts.length === 1) return [accounts[0]!.id];
  return editing ? [] : accounts.filter((a) => a.onForNew).map((a) => a.id);
}

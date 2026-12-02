// The underfilled rule of stacks (R-26, ADR-0016), apart from core/stacks.ts so the organize
// actions can settle the stacks they leave without importing the stack actions. The client whose
// action leaves a stack with fewer than two live members soft-deletes the stack row and clears the
// last member's stack_id; every client also hides such a stack on read (StackIndex.shown).
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';

/** An item that counts as a member: in the library, not in Trash, not purged. */
export const liveItem = (row: Row): boolean =>
  row.deleted_at == null && row.purged_at == null && row.type != null;

/** Runs inside the caller's transaction: settles each stack the action may have left underfilled. */
export async function settleStacks(account: Account, stackIds: Iterable<string>): Promise<void> {
  const ids = new Set([...stackIds].filter(Boolean));
  if (!ids.size) return;
  const items = await account.store.rows('items');
  for (const id of ids) {
    const members = items.filter((i) => i.stack_id === id && liveItem(i));
    if (members.length >= 2) continue;
    const row = await account.store.row('stacks', id);
    if (row && row.deleted_at == null) await account.delete('stacks', id);
    for (const m of members)
      await account.write('items', m.id, { stack_id: null, stack_key: null });
  }
}

/** The stacks the items belong to now (read before the action changes them). */
export async function stacksOf(account: Account, itemIds: Iterable<string>): Promise<string[]> {
  const out = new Set<string>();
  for (const id of itemIds) {
    const stackId = (await account.store.row('items', id))?.stack_id;
    if (typeof stackId === 'string') out.add(stackId);
  }
  return [...out];
}

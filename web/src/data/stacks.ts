// Stacks for the views (WP-10.24, ADR-0016): the stack actions over the account's engine and one
// stack's row and live members from the library read (data/library.ts reads `stacks` with the
// other library entities, one `equals` query each).
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { useMemo } from 'react';
import { Stacker, type StackIndex } from '@/core/stacks';

/** The stack actions of the account: one engine transaction each. */
export function useStacker(account: Account): Stacker {
  return useMemo(() => new Stacker(account), [account]);
}

export interface StackView {
  stack: Row;
  /** Live members in stack order, the cover first. */
  members: Row[];
  /** The stack shows as one tile (two or more live members, not deleted). */
  shown: boolean;
}

/** One stack as the sheet shows it; null while its row is not in this browser. */
export function stackView(index: StackIndex, stackId: string | null): StackView | null {
  if (!stackId) return null;
  const stack = index.get(stackId);
  if (!stack) return null;
  return { stack, members: index.members(stackId), shown: index.shown(stackId) };
}

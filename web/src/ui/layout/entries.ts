// What a library layout shows (contract C13 of WP-10.24): an item, or a stack of items shown as
// one tile (core/stacks.ts collapseStacks).
import type { Row } from '@saver/extension/sync/merge';
import type { Entry } from '@/core/stacks';
import { t } from '@/messages/t';
import { excerpt, host } from '@/ui/library/format';
import { personTitle } from '../../core/text';

export type { Entry };
export type StackEntry = Extract<Entry, { kind: 'stack' }>;

export const itemEntries = (items: readonly Row[]): Entry[] =>
  items.map((item) => ({ kind: 'item', item }));

export const entryId = (e: Entry): string => (e.kind === 'item' ? e.item.id : e.stack.id);

/** The item that stands for an entry: itself, or a stack's top member. */
export const entryItem = (e: Entry): Row => (e.kind === 'item' ? e.item : e.members[0]);

/** An item's name as a list or a name line shows it. */
export function itemName(item: Row): string {
  return (
    personTitle(item.title) ||
    personTitle(item.source_title) ||
    excerpt(item.body_md, 80) ||
    host(item) ||
    t(`type.${item.type as string}`)
  );
}

/**
 * A layout that draws a stack as one tile (StackCard): the placed ones. List and Film have no
 * stack row, so the screen leaves stacks open there and every member shows one by one (R-25).
 */
export const collapsesStacks = (layout: string): boolean => layout !== 'list' && layout !== 'film';

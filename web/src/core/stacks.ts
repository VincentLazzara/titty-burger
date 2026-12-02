// Stacks (WP-10.24, R-25, R-26, ADR-0016): a small pile of two or more items shown as one tile.
// Membership is two item fields, `stack_id` and `stack_key` (a fractional index from sortKey.ts);
// the `stacks` row holds the name, the origin and the cover. A stack shows as one entry only while
// two or more of its live members are in view and no search or filter is active; an underfilled
// or deleted stack is hidden on read and its members show one by one. Each action below is one
// transaction of the account database, so another device sees it whole after its next pull.
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { uuidV5 } from '@saver/extension/sync/tags';
import { Organizer } from './organize';
import { between, compareKeys, sequence, spread } from './sortKey';
import { liveItem, settleStacks, stacksOf } from './stack_settle';

export { liveItem, settleStacks } from './stack_settle';

/** uuidv5(NS_STACK, `<stack_id>`): the collection a stack is promoted to (uuid-namespaces.json). */
export const NS_STACK = 'ac393155-b97f-4f25-9e7f-7f99915d59a3';
/** The server's limit on `stack_key` (0028_stacks.sql). A longer key renumbers the stack. */
export const MAX_STACK_KEY_LENGTH = 64;
/** The server's limit on a stack's name. */
export const MAX_STACK_NAME_LENGTH = 200;

/** One thing a library layout draws: an item, or a stack of its members in view. */
export type Entry = { kind: 'item'; item: Row } | { kind: 'stack'; stack: Row; members: Row[] };

/** Members in stack order: stack_key bytewise (keyless last), ties by id. */
export function byStackKey(a: Row, b: Row): number {
  const x = (a.stack_key as string | null | undefined) ?? null;
  const y = (b.stack_key as string | null | undefined) ?? null;
  if (x !== y) {
    if (x === null) return 1;
    if (y === null) return -1;
    const c = compareKeys(x, y);
    if (c) return c;
  }
  return compareKeys(a.id, b.id);
}

/** The stacks of one library read and their live members. */
export class StackIndex {
  readonly byId = new Map<string, Row>();
  private readonly members_ = new Map<string, Row[]>();

  constructor(stacks: readonly Row[], items: readonly Row[]) {
    for (const s of stacks) this.byId.set(s.id, s);
    for (const item of items) {
      const id = item.stack_id as string | null | undefined;
      if (!id || !liveItem(item)) continue;
      let list = this.members_.get(id);
      if (!list) this.members_.set(id, (list = []));
      list.push(item);
    }
    for (const list of this.members_.values()) list.sort(byStackKey);
  }

  get(id: string): Row | null {
    return this.byId.get(id) ?? null;
  }

  /** Live members in stack order (the cover first when it is one). */
  members(id: string): Row[] {
    return withCoverFirst(this.byId.get(id), this.members_.get(id) ?? []);
  }

  /** The stack exists, is not deleted and has two or more live members (R-26). */
  shown(id: string | null | undefined): boolean {
    if (!id) return false;
    const row = this.byId.get(id);
    return Boolean(row && row.deleted_at == null && (this.members_.get(id)?.length ?? 0) >= 2);
  }

  /** The shown stack an item belongs to, or null. */
  stackOf(item: Row): Row | null {
    const id = item.stack_id as string | null | undefined;
    return id && this.shown(id) ? this.byId.get(id)! : null;
  }

  /** Every shown stack. */
  all(): Row[] {
    return [...this.byId.values()].filter((s) => this.shown(s.id));
  }
}

function withCoverFirst(stack: Row | undefined, members: Row[]): Row[] {
  const cover = stack?.cover_item_id as string | null | undefined;
  const at = cover ? members.findIndex((m) => m.id === cover) : -1;
  if (at <= 0) return [...members];
  return [members[at], ...members.slice(0, at), ...members.slice(at + 1)];
}

/** The order a stack shows (the sheet, the tile, the overlay): stack order, the cover first. */
export function shownOrder(stack: Row | undefined, members: readonly Row[]): string[] {
  return withCoverFirst(stack, [...members].sort(byStackKey)).map((m) => m.id);
}

/**
 * What a move wrote, so Undo can put it back: each re-keyed member's key before and after, and the
 * cover before and after when it changed. Undo writes back only what still holds what the move
 * wrote, so a newer change (another device's) stays.
 */
export interface StackMoveUndo {
  keys: Record<string, { was: string | null; now: string }>;
  cover?: { was: string | null; now: string };
}

/**
 * What taking members out of their stack wrote, so Undo can put them back (round 2, 2026-11-29:
 * a member dragged out of the sheet). `taken` holds each member's key before; `dissolved` is set
 * when the stack went because fewer than two were left (R-26), with what makes it again.
 */
export interface StackTakeUndo {
  stackId: string;
  taken: { id: string; key: string | null }[];
  /**
   * The stack's own fields: its stored name (not the handle a post stack shows), and a post
   * stack's origin and link, so the stack made again shows its handle as before (round 2 review).
   */
  dissolved: {
    name: string | null;
    origin: 'manual' | 'post';
    sourceUrl: string | null;
    cover: string | null;
    order: string[];
  } | null;
}

/** What a stack made again keeps of the one that went (StackTakeUndo.dissolved, Stacker.create). */
export function stackOrigin(stack: Row | null | undefined): {
  origin: 'manual' | 'post';
  sourceUrl: string | null;
} {
  return stack?.origin === 'post' && typeof stack.source_url === 'string'
    ? { origin: 'post', sourceUrl: stack.source_url }
    : { origin: 'manual', sourceUrl: null };
}

/** The writes of one move: new keys, and the member now on top when that changed. */
export interface StackMovePlan {
  keys: Record<string, string>;
  cover?: string;
}

/**
 * Moves `itemId` before `before` (last when null) in the order the stack SHOWS, the cover first
 * (AU-2). The caller names a neighbour, never an index: the sheet's order and the stack_key order
 * differ by the cover, so an index from one applied to the other moved the wrong member. The
 * first member is the one on top: while the cover stays first, only the moved member gets a key,
 * placed among the others; a move that puts another member first (or the cover lower) makes that
 * member the cover, and keys the rest to the order shown. Without a cover, stack order alone is
 * the order shown. Null when nothing changes (or a member named is not in the stack).
 */
export function planMove(
  stack: Row | undefined,
  members: readonly Row[],
  itemId: string,
  before: string | null,
): StackMovePlan | null {
  const sorted = [...members].sort(byStackKey);
  const shown = shownOrder(stack, sorted);
  if (!shown.includes(itemId) || before === itemId) return null;
  const rest = shown.filter((id) => id !== itemId);
  const at = before === null ? rest.length : rest.indexOf(before);
  if (at < 0) return null;
  const next = [...rest.slice(0, at), itemId, ...rest.slice(at)];
  if (next.join() === shown.join()) return null;
  const keyOf = new Map(sorted.map((m) => [m.id, (m.stack_key as string | null) ?? null]));
  const coverId = stack?.cover_item_id as string | null | undefined;
  const cover = coverId && keyOf.has(coverId) ? coverId : null;
  if (!cover) return { keys: placeInOrder(next, [itemId], keyOf) ?? renumber(next, keyOf) };
  // Behind the one on top, the order shown is the stack order: the move is made there.
  const behind = next.slice(1);
  if (next[0] === cover) {
    return { keys: placeInOrder(behind, [itemId], keyOf) ?? renumber(behind, keyOf) };
  }
  // Another member is first: it goes on top, and the old cover takes its place behind it.
  const moving = [itemId, cover].filter((id) => id !== next[0]);
  return {
    keys: placeInOrder(behind, moving, keyOf) ?? renumber(behind, keyOf),
    cover: next[0],
  };
}

/** Fresh keys for `order`, only for the members whose key changes. */
function renumber(
  order: readonly string[],
  keyOf: ReadonlyMap<string, string | null>,
): Record<string, string> {
  const keys = spread(order.length);
  const out: Record<string, string> = {};
  order.forEach((id, i) => {
    if (keyOf.get(id) !== keys[i]) out[id] = keys[i];
  });
  return out;
}

/**
 * Keys for `moving` so that every member sorts in `order` by stack_key; the others keep theirs and
 * are already in `order`'s relative order. Null when no key fits (a keyless neighbour before it,
 * equal keys, a key too long): the caller renumbers.
 */
function placeInOrder(
  order: readonly string[],
  moving: readonly string[],
  keyOf: ReadonlyMap<string, string | null>,
): Record<string, string> | null {
  const pending = new Set(moving);
  const keys: Record<string, string> = {};
  const now = (id: string) => (id in keys ? keys[id] : (keyOf.get(id) ?? null));
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    if (!pending.has(id)) continue;
    pending.delete(id);
    const lowerId = i > 0 ? order[i - 1] : null;
    const lower = lowerId === null ? null : now(lowerId);
    // A keyless member sorts after every keyed one (by id): nothing can be keyed after it.
    if (lowerId !== null && lower === null) return null;
    const upperId = order.slice(i + 1).find((x) => !pending.has(x)) ?? null;
    const upper = upperId === null ? null : now(upperId);
    const current = now(id);
    const fits = (k: string | null) =>
      k !== null && (lower === null || lower < k) && (upper === null || k < upper);
    if (fits(current)) {
      keys[id] = current!;
      continue;
    }
    if (lower !== null && upper !== null && lower >= upper) return null;
    const key = between(lower, upper);
    if (!fits(key) || key.length > MAX_STACK_KEY_LENGTH) return null;
    keys[id] = key;
  }
  for (const [id, key] of Object.entries(keys)) if (keyOf.get(id) === key) delete keys[id];
  return keys;
}

/**
 * The entries of a view (R-25): with `active` (no search, no filter), each shown stack with two or
 * more members among `items` (and in `inView`, when given) becomes one entry at its first member's
 * place; its members follow stack order. Otherwise every item is its own entry.
 */
export function collapseStacks(
  items: readonly Row[],
  index: StackIndex,
  options: { active: boolean; inView?: Set<string> },
): Entry[] {
  if (!options.active) return items.map((item) => ({ kind: 'item', item }));
  const inView = (item: Row) => !options.inView || options.inView.has(item.id);
  const visible = new Map<string, Row[]>();
  for (const item of items) {
    const id = item.stack_id as string | null | undefined;
    if (!id || !inView(item) || !liveItem(item) || !index.shown(id)) continue;
    let list = visible.get(id);
    if (!list) visible.set(id, (list = []));
    list.push(item);
  }
  const out: Entry[] = [];
  const placed = new Set<string>();
  for (const item of items) {
    const id = item.stack_id as string | null | undefined;
    const members = id ? visible.get(id) : undefined;
    if (!id || !members || members.length < 2 || !inView(item)) {
      out.push({ kind: 'item', item });
      continue;
    }
    if (placed.has(id)) continue;
    placed.add(id);
    out.push({
      kind: 'stack',
      stack: index.get(id)!,
      members: withCoverFirst(index.get(id)!, [...members].sort(byStackKey)),
    });
  }
  return out;
}

/** The items of the entries in order, each stack's members in place: the overlay's order. */
export function flattenEntries(entries: readonly Entry[]): Row[] {
  return entries.flatMap((e) => (e.kind === 'item' ? [e.item] : e.members));
}

/** "@handle" of a post stack, from its URL; null for other stacks and handle-less links. */
export function stackHandle(stack: Row): string | null {
  if (stack.origin !== 'post' || typeof stack.source_url !== 'string') return null;
  try {
    const path = new URL(stack.source_url).pathname;
    const m =
      /^\/@([A-Za-z0-9_.]+)\/post\//.exec(path) ??
      /^\/([A-Za-z0-9_.]+)\/(?:status|p|reel)\//.exec(path);
    return m ? `@${m[1].toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/** The name a stack shows: its own, else a post's handle, else null (the UI says "Stack of N"). */
export function stackName(stack: Row): string | null {
  const name = typeof stack.name === 'string' ? stack.name.trim() : '';
  return name || stackHandle(stack);
}

/** The collection a stack is promoted to: one id on every browser. */
export function promotedCollectionId(stackId: string): string {
  return uuidV5(NS_STACK, stackId.toLowerCase());
}

const trim = (s: string) => s.replace(/^\s+|\s+$/gu, '');

export class StackError extends Error {
  override name = 'StackError';
}

/** The stack actions, through the extension's engine like every other organize action. */
export class Stacker {
  constructor(readonly account: Account) {}

  private tx<T>(fn: () => Promise<T>): Promise<T> {
    return this.account.store.transaction(fn);
  }

  /** Live members of a stack in stack order, read inside the transaction. */
  private async membersNow(stackId: string): Promise<Row[]> {
    const items = await this.account.store.rows('items');
    return items.filter((i) => i.stack_id === stackId && liveItem(i)).sort(byStackKey);
  }

  private async liveItems(ids: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const id of new Set(ids)) {
      const row = await this.account.store.row('items', id);
      if (row && liveItem(row)) out.push(id);
    }
    return out;
  }

  /** Writes `order` as the stack's members with fresh keys, renumbering when keys grow long. */
  private async place(stackId: string, ids: string[], after: string | null): Promise<void> {
    let keys = sequence(after, ids.length);
    if (keys.length && keys[keys.length - 1].length > MAX_STACK_KEY_LENGTH) {
      const order = [...(await this.membersNow(stackId)).map((m) => m.id), ...ids];
      keys = spread(order.length);
      for (let i = 0; i < order.length; i++) {
        await this.account.write('items', order[i], { stack_id: stackId, stack_key: keys[i] });
      }
      return;
    }
    for (let i = 0; i < ids.length; i++) {
      await this.account.write('items', ids[i], { stack_id: stackId, stack_key: keys[i] });
    }
  }

  /**
   * A new manual stack of the items in this order (the card dropped on first, then the dragged
   * ones). Items leave the stacks they were in; those stacks settle. Returns the stack id. With
   * `origin` 'post' and its `sourceUrl`, it is a post stack made again by an Undo (the post's own
   * row, whose id is the post's, is deleted and can't be made live again: the server restores
   * items only), so it shows the post's handle as before.
   */
  create(
    itemIds: string[],
    options: {
      name?: string | null;
      id?: string;
      origin?: 'manual' | 'post';
      sourceUrl?: string | null;
    } = {},
  ): Promise<string> {
    const id = options.id ?? uuid7();
    return this.tx(async () => {
      const ids = await this.liveItems(itemIds);
      if (ids.length < 2) throw new StackError('a stack needs two items');
      const left = await stacksOf(this.account, ids);
      const name = options.name ? trim(options.name).slice(0, MAX_STACK_NAME_LENGTH) : '';
      const post = options.origin === 'post' && options.sourceUrl;
      await this.account.write('stacks', id, {
        origin: post ? 'post' : 'manual',
        name: name || null,
        ...(post ? { source_url: options.sourceUrl } : {}),
      });
      await this.place(id, ids, null);
      await settleStacks(
        this.account,
        left.filter((s) => s !== id),
      );
      return id;
    });
  }

  /** Adds the items at the end of the stack (R-26); they leave the stacks they were in. */
  add(stackId: string, itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      const current = await this.membersNow(stackId);
      const have = new Set(current.map((m) => m.id));
      const ids = (await this.liveItems(itemIds)).filter((i) => !have.has(i));
      if (!ids.length) return;
      const left = await stacksOf(this.account, ids);
      await this.place(stackId, ids, (current.at(-1)?.stack_key as string | undefined) ?? null);
      await settleStacks(
        this.account,
        left.filter((s) => s !== stackId),
      );
    });
  }

  /** "Remove from <stack>": the items stay in the library; a stack left with one member goes. */
  remove(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      const left = await stacksOf(this.account, itemIds);
      for (const id of new Set(itemIds)) {
        const row = await this.account.store.row('items', id);
        if (row?.stack_id)
          await this.account.write('items', id, { stack_id: null, stack_key: null });
      }
      await settleStacks(this.account, left);
    });
  }

  /**
   * Takes members out of `stackId` (a drag out of its sheet, "Remove from stack"): they stay in
   * the library, and a stack left with one member goes. Returns what `putBack` needs, or null when
   * none of them was in the stack.
   */
  takeOut(stackId: string, itemIds: string[]): Promise<StackTakeUndo | null> {
    return this.tx(async () => {
      const members = await this.membersNow(stackId);
      const want = new Set(itemIds);
      const taken = members
        .filter((m) => want.has(m.id))
        .map((m) => ({ id: m.id, key: (m.stack_key as string | null | undefined) ?? null }));
      if (!taken.length) return null;
      const stack = await this.account.store.row('stacks', stackId);
      const left = members.length - taken.length;
      const cover = (stack?.cover_item_id as string | null | undefined) ?? null;
      const dissolved =
        left < 2
          ? {
              name: (typeof stack?.name === 'string' && trim(stack.name)) || null,
              ...stackOrigin(stack),
              cover: cover && members.some((m) => m.id === cover) ? cover : null,
              order: members.map((m) => m.id),
            }
          : null;
      for (const { id } of taken) {
        await this.account.write('items', id, { stack_id: null, stack_key: null });
      }
      await settleStacks(this.account, [stackId]);
      return { stackId, taken, dissolved };
    });
  }

  /**
   * Undo of `takeOut`. Each member goes back with its key while it is still in no stack; one
   * stacked elsewhere since stays there. A stack that went is made again (a new row) from its
   * members that are free, in their order, with its name and cover. Returns the stack's id, or
   * null when nothing went back.
   */
  putBack(undo: StackTakeUndo): Promise<string | null> {
    return this.tx(async () => {
      const free = async (id: string) => {
        const row = await this.account.store.row('items', id);
        return row != null && liveItem(row) && row.stack_id == null;
      };
      if (undo.dissolved) {
        const ids: string[] = [];
        for (const id of undo.dissolved.order) if (await free(id)) ids.push(id);
        if (ids.length < 2) return null;
        const { name, origin, sourceUrl } = undo.dissolved;
        const id = await this.create(ids, { name, origin, sourceUrl });
        const cover = undo.dissolved.cover;
        if (cover && ids.includes(cover)) {
          await this.account.write('stacks', id, { cover_item_id: cover });
        }
        return id;
      }
      const stack = await this.account.store.row('stacks', undo.stackId);
      if (!stack || stack.deleted_at != null) return null;
      let back = 0;
      for (const { id, key } of undo.taken) {
        if (!(await free(id))) continue;
        await this.account.write('items', id, { stack_id: undo.stackId, stack_key: key });
        back++;
      }
      return back ? undo.stackId : null;
    });
  }

  /**
   * Moves a member before `before` (last when null) in the order the stack shows, the cover first
   * (planMove). Returns what Undo needs to put the stack back exactly, or null when nothing moved.
   */
  move(stackId: string, itemId: string, before: string | null): Promise<StackMoveUndo | null> {
    return this.tx(async () => {
      const stack = (await this.account.store.row('stacks', stackId)) ?? undefined;
      const members = await this.membersNow(stackId);
      const plan = planMove(stack, members, itemId, before);
      if (!plan) return null;
      const undo: StackMoveUndo = { keys: {} };
      for (const [id, key] of Object.entries(plan.keys)) {
        const was = (members.find((m) => m.id === id)?.stack_key as string | null) ?? null;
        undo.keys[id] = { was, now: key };
        await this.account.write('items', id, { stack_id: stackId, stack_key: key });
      }
      if (plan.cover !== undefined) {
        undo.cover = {
          was: (stack?.cover_item_id as string | null | undefined) ?? null,
          now: plan.cover,
        };
        await this.account.write('stacks', stackId, { cover_item_id: plan.cover });
      }
      return undo;
    });
  }

  /**
   * Undo of a move: each key and the cover go back only while they still hold what the move
   * wrote; a member re-keyed or a cover set since (here or on another device) keeps the newer one.
   */
  restore(stackId: string, undo: StackMoveUndo): Promise<void> {
    return this.tx(async () => {
      for (const [id, { was, now }] of Object.entries(undo.keys)) {
        const row = await this.account.store.row('items', id);
        if (row?.stack_id === stackId && liveItem(row) && row.stack_key === now) {
          await this.account.write('items', id, { stack_key: was });
        }
      }
      if (undo.cover) {
        const row = await this.account.store.row('stacks', stackId);
        if (row && ((row.cover_item_id as string | null | undefined) ?? null) === undo.cover.now) {
          await this.account.write('stacks', stackId, { cover_item_id: undo.cover.was });
        }
      }
    });
  }

  /** A blank name clears it (the tile then says "Stack of N"). */
  rename(stackId: string, name: string): Promise<void> {
    const clean = trim(name).slice(0, MAX_STACK_NAME_LENGTH);
    return this.tx(() => this.account.write('stacks', stackId, { name: clean || null }));
  }

  setCover(stackId: string, itemId: string | null): Promise<void> {
    return this.tx(() => this.account.write('stacks', stackId, { cover_item_id: itemId }));
  }

  /** Unstack: every member stays in the library, the stack row is deleted. */
  unstack(stackId: string): Promise<void> {
    return this.tx(async () => {
      for (const m of await this.membersNow(stackId)) {
        await this.account.write('items', m.id, { stack_id: null, stack_key: null });
      }
      const row = await this.account.store.row('stacks', stackId);
      if (row && row.deleted_at == null) await this.account.delete('stacks', stackId);
    });
  }

  /**
   * Promote to collection: a new collection (id from NS_STACK, so two browsers make one) holding
   * the members, then unstack. Returns the collection id.
   */
  promote(stackId: string, name: string): Promise<string> {
    const collectionId = promotedCollectionId(stackId);
    return this.tx(async () => {
      const members = (await this.membersNow(stackId)).map((m) => m.id);
      const organizer = new Organizer(this.account);
      const existing = await this.account.store.row('collections', collectionId);
      if (!existing || existing.deleted_at != null) {
        await organizer.createCollection(name, null, collectionId);
      }
      await organizer.setMembership(true, members, collectionId);
      await this.unstack(stackId);
      return collectionId;
    });
  }

  /** "Delete stack and items…": the members go to Trash with the stack. */
  deleteWithItems(stackId: string): Promise<void> {
    return this.tx(async () => {
      for (const m of await this.membersNow(stackId)) await this.account.delete('items', m.id);
      const row = await this.account.store.row('stacks', stackId);
      if (row && row.deleted_at == null) await this.account.delete('stacks', stackId);
    });
  }

  /** After items went to Trash or were purged outside these actions: settles their stacks. */
  settleAfterTrash(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      const ids = new Set<string>();
      for (const id of itemIds) {
        const row = await this.account.store.row('items', id);
        if (typeof row?.stack_id === 'string') ids.add(row.stack_id);
      }
      await settleStacks(this.account, ids);
    });
  }
}

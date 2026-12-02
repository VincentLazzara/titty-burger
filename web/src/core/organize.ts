// Organize actions of the web library, ported from SaverCore (`SyncEngine+Library`,
// `+Collections`, `+Tags`, `+Batch`, `+Pins`). Each action is one transaction of the account
// database, so its outbox ops push together, in order. Writes go through the extension's engine,
// so they are the changes every other client already reads. Cases: tools/fixtures/organize-cases.json.
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { tagNorm } from '@saver/extension/sync/tags';
import { buildHierarchy, type Hierarchy } from './hierarchy';
import { compareCreated, compareInstants } from './instant';
import { assignKeys, type KeySlot } from './page/editor';
import { placeId } from './page/ids';
import { validRule, type SmartRule } from './smart_rule';
import { between, compareKeys, sequence, spread } from './sortKey';
import { settleStacks, stacksOf } from './stack_settle';

export type OrganizeErrorCode =
  | 'empty_name'
  | 'empty_tag'
  | 'no_such_collection'
  | 'nesting_cycle'
  | 'nesting_too_deep'
  | 'same_collection'
  | 'invalid_rule';

export class OrganizeError extends Error {
  override name = 'OrganizeError';
  constructor(readonly code: OrganizeErrorCode) {
    super(code);
  }
}

/** The server's limit on `pin_key` (`0020_pins.sql`). A longer key renumbers the strip. */
export const MAX_PIN_KEY_LENGTH = 64;

const trim = (s: string) => s.replace(/^\s+|\s+$/gu, '');
const live = (row: Row) => row.deleted_at == null;

// added_at by the instant (core/instant.ts): its echo from the server is spelled another way.
function byAddedThenId(a: Row, b: Row): number {
  return compareInstants(a.added_at, b.added_at) || compareKeys(a.id, b.id);
}

export class Organizer {
  constructor(readonly account: Account) {}

  private get store() {
    return this.account.store;
  }

  private tx<T>(fn: () => Promise<T>): Promise<T> {
    return this.store.transaction(fn);
  }

  // -- items ------------------------------------------------------------------------------

  setFavorite(favorite: boolean, itemIds: string[]): Promise<void> {
    return this.writeItems(itemIds, { favorite });
  }

  setArchived(archived: boolean, itemIds: string[]): Promise<void> {
    return this.writeItems(itemIds, { archived });
  }

  /** items.read_at by item id: a time marks it read, null unread (WP-10.55, core/reading.ts). */
  setReadAt(values: Record<string, string | null>): Promise<void> {
    return this.tx(async () => {
      for (const [id, readAt] of Object.entries(values))
        await this.account.write('items', id, { read_at: readAt });
    });
  }

  /**
   * "Make readable" (DEC-10): the bookmark's reading_content row in its one client state,
   * `link_saved`; the server opens the archive job and moves the row on from there.
   */
  makeReadable(itemId: string): Promise<void> {
    return this.tx(() => this.account.write('reading_content', itemId, { state: 'link_saved' }));
  }

  /** The `delete` op: the items go to Trash on every device. A stack left underfilled goes (R-26). */
  moveToTrash(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      const stacks = await stacksOf(this.account, itemIds);
      for (const id of itemIds) await this.account.delete('items', id);
      await settleStacks(this.account, stacks);
    });
  }

  restoreFromTrash(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      for (const id of itemIds) await this.account.restore(id);
    });
  }

  /** "Delete now". A stack left underfilled goes (R-26). */
  purge(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      const stacks = await stacksOf(this.account, itemIds);
      for (const id of itemIds) await this.account.purge(id);
      await settleStacks(this.account, stacks);
    });
  }

  private writeItems(itemIds: string[], fields: Record<string, unknown>): Promise<void> {
    return this.tx(async () => {
      for (const id of itemIds) await this.account.write('items', id, fields);
    });
  }

  // -- membership -------------------------------------------------------------------------

  /** A new membership row; a new row runs the collection's tag rules (Swift `write`). */
  private async addMembership(itemId: string, collectionId: string): Promise<void> {
    await this.account.write('item_collections', uuid7(), {
      item_id: itemId,
      collection_id: collectionId,
    });
    await this.account.applyTagRules(itemId, { kind: 'added_to_collection', collectionId });
  }

  private async liveAdds(filter: { itemId?: string; collectionId?: string }): Promise<Row[]> {
    const rows = filter.itemId
      ? await this.store.rowsOfItem('item_collections', filter.itemId)
      : await this.store.rows('item_collections');
    return rows
      .filter(
        (r) =>
          live(r) && (filter.collectionId === undefined || r.collection_id === filter.collectionId),
      )
      .sort(byAddedThenId);
  }

  /** A removed member does not come back as a featured link (ADR-0018 §5). */
  private async clearFeatured(itemId: string, collectionId: string): Promise<void> {
    const id = placeId(collectionId, itemId);
    const place = await this.store.row('collection_places', id);
    if (place?.featured === true)
      await this.account.write('collection_places', id, { featured: null });
  }

  /** Adds the item to `add` and removes it from `remove` (observed-remove set). */
  updateCollections(itemId: string, add: string[], remove: string[]): Promise<void> {
    return this.tx(async () => {
      for (const collectionId of add) {
        if (!(await this.liveAdds({ itemId, collectionId })).length) {
          await this.addMembership(itemId, collectionId);
        }
      }
      for (const collectionId of remove) {
        for (const row of await this.liveAdds({ itemId, collectionId })) {
          await this.account.delete('item_collections', row.id);
        }
        await this.clearFeatured(itemId, collectionId);
      }
    });
  }

  /** Adds every item to the collection, or removes every live membership of the items in it. */
  setMembership(member: boolean, itemIds: string[], collectionId: string): Promise<void> {
    return this.tx(async () => {
      const adds = await this.liveAdds({ collectionId });
      if (member) {
        await this.liveCollection(collectionId);
        const current = new Set(adds.map((r) => r.item_id as string));
        const items = [...new Set(itemIds)].filter((id) => !current.has(id)).sort(compareKeys);
        for (const itemId of items) await this.addMembership(itemId, collectionId);
      } else {
        const items = new Set(itemIds);
        for (const row of adds) {
          if (items.has(row.item_id as string))
            await this.account.delete('item_collections', row.id);
        }
        for (const itemId of items) await this.clearFeatured(itemId, collectionId);
      }
    });
  }

  // -- collections ------------------------------------------------------------------------

  private async tree(): Promise<Hierarchy> {
    return buildHierarchy(await this.store.rows('collections'));
  }

  /** Refuses what the server refuses: a cycle, or a level past MAX_COLLECTION_DEPTH. */
  private async checkNest(id: string, parentId: string | null): Promise<void> {
    const why = (await this.tree()).nestError(id, parentId);
    if (why === 'cycle') throw new OrganizeError('nesting_cycle');
    if (why === 'too_deep') throw new OrganizeError('nesting_too_deep');
    if (why === 'missing') throw new OrganizeError('no_such_collection');
  }

  private async children(parentId: string | null): Promise<Row[]> {
    return (await this.tree()).children(parentId);
  }

  private async liveCollection(id: string): Promise<Row> {
    const row = await this.store.row('collections', id);
    if (!row || row.deleted_at != null || row.name == null) {
      throw new OrganizeError('no_such_collection');
    }
    return row;
  }

  /** A new collection after its last sibling, at any depth (ADR-0018). */
  createCollection(name: string, parentId: string | null = null, id = uuid7()): Promise<string> {
    const clean = trim(name);
    if (!clean) return Promise.reject(new OrganizeError('empty_name'));
    return this.tx(async () => {
      if (parentId !== null) {
        await this.liveCollection(parentId);
        if (!(await this.tree()).canHoldChild(parentId))
          throw new OrganizeError('nesting_too_deep');
      }
      const last = (await this.children(parentId)).at(-1)?.sort_key as string | undefined;
      await this.account.write('collections', id, {
        name: clean,
        parent_id: parentId,
        sort_key: between(last ?? null, null),
      });
      return id;
    });
  }

  renameCollection(id: string, name: string): Promise<void> {
    const clean = trim(name);
    if (!clean) return Promise.reject(new OrganizeError('empty_name'));
    return this.tx(() => this.account.write('collections', id, { name: clean }));
  }

  /**
   * A smart space's rule (WP-10.55, 0041), or null to make it an ordinary collection again. Only
   * the rule is written: the items added by hand stay, and matches never had rows to lose.
   */
  setCollectionRule(id: string, rule: SmartRule | null): Promise<void> {
    if (rule !== null && !validRule(rule)) return Promise.reject(new OrganizeError('invalid_rule'));
    return this.tx(async () => {
      await this.liveCollection(id);
      await this.account.write('collections', id, { rule });
    });
  }

  /**
   * Moves the collection among its siblings to `index` of the sibling list without it (siblings by
   * sort_key, then id: ADR-0018 §1; ids are uuid7, so a device's grow as it makes them). Equal keys
   * have no key between them (between(k, k) gave a key after both, so the collection landed past
   * them): as the page editor does for blocks (core/page/editor.ts plan), the later members of
   * each tie get new keys between their neighbours, in that order, and only they are written; only
   * when that cannot fit are the siblings renumbered. Returns the keys it replaced on the other
   * siblings, by id, so the move's Undo puts them back (placeCollection).
   */
  moveCollection(id: string, index: number): Promise<Record<string, string>> {
    return this.tx(async () => {
      const row = await this.store.row('collections', id);
      if (!row || row.name == null) throw new OrganizeError('no_such_collection');
      const others = (await this.children((row.parent_id as string | null) ?? null)).filter(
        (c) => c.id !== id,
      );
      const keyOf = (c: Row) => String(c.sort_key ?? '');
      const position = Math.min(Math.max(index, 0), others.length);
      const final = [...others.slice(0, position), row, ...others.slice(position)];
      const slots: KeySlot[] = final.map((c) => ({
        id: c.id,
        key: c.id === id ? null : keyOf(c) || null,
        moving: c.id === id,
      }));
      let keys = assignKeys(slots);
      if (!keys) {
        let lo: string | null = null;
        const untied = slots.map((slot) => {
          if (slot.moving || slot.key === null) return slot;
          if (lo !== null && slot.key <= lo) return { ...slot, moving: true };
          lo = slot.key;
          return slot;
        });
        keys = assignKeys(untied);
      }
      if (!keys) {
        const even = spread(final.length);
        keys = new Map(final.map((c, i) => [c.id, even[i]]));
      }
      const replaced: Record<string, string> = {};
      for (const c of final) {
        const key = keys.get(c.id);
        if (key === undefined || key === keyOf(c)) continue;
        if (c.id !== id) replaced[c.id] = keyOf(c);
        await this.account.write('collections', c.id, { sort_key: key });
      }
      return replaced;
    });
  }

  /** Gives the collection a parent (null: top level), after the parent's last subcollection. */
  setCollectionParent(id: string, parentId: string | null): Promise<void> {
    return this.tx(async () => {
      const collection = await this.liveCollection(id);
      if (((collection.parent_id as string | null) ?? null) === parentId) return;
      if (parentId !== null) {
        if (parentId === id) throw new OrganizeError('same_collection');
        await this.liveCollection(parentId);
        await this.checkNest(id, parentId);
      }
      const last = (await this.children(parentId)).at(-1)?.sort_key as string | undefined;
      await this.account.write('collections', id, {
        parent_id: parentId,
        sort_key: between(last ?? null, null),
      });
    });
  }

  /**
   * Puts the collection back where it was: its old parent and sort key (the Undo of a nest, an
   * un-nest or a move), and `siblings`, the keys a move re-keyed (moveCollection), on the ones
   * still here. Refused like any nest when the parent is now inside it.
   */
  placeCollection(
    id: string,
    parentId: string | null,
    sortKey: string,
    siblings: Record<string, string> = {},
  ): Promise<void> {
    return this.tx(async () => {
      await this.liveCollection(id);
      if (parentId !== null) {
        await this.liveCollection(parentId);
        await this.checkNest(id, parentId);
      }
      await this.account.write('collections', id, { parent_id: parentId, sort_key: sortKey });
      for (const [sibling, key] of Object.entries(siblings)) {
        const other = await this.store.row('collections', sibling);
        if (other && other.deleted_at == null && other.name != null)
          await this.account.write('collections', sibling, { sort_key: key });
      }
    });
  }

  /**
   * Merges `sourceId` into `targetId`: items of the source get a membership in the target, the
   * source's memberships and then the source are tombstoned, its subcollections move under the
   * target (or to the top level), and rules and the remembered destination follow.
   */
  mergeCollection(sourceId: string, targetId: string): Promise<void> {
    if (sourceId === targetId) return Promise.reject(new OrganizeError('same_collection'));
    return this.tx(async () => {
      const source = await this.liveCollection(sourceId);
      const target = await this.liveCollection(targetId);
      // A target inside the source takes the source's place first, so nothing nests in itself.
      const sourceParent = (source.parent_id as string | null) ?? null;
      let targetParent = (target.parent_id as string | null) ?? null;
      if ((await this.tree()).isAncestor(sourceId, targetId)) {
        await this.account.write('collections', targetId, {
          parent_id: sourceParent,
          sort_key: source.sort_key,
        });
        targetParent = sourceParent;
      }
      const members = new Set(
        (await this.liveAdds({ collectionId: targetId })).map((r) => r.item_id as string),
      );
      const added = new Set<string>();
      for (const add of await this.liveAdds({ collectionId: sourceId })) {
        const itemId = add.item_id as string;
        if (!members.has(itemId) && !added.has(itemId)) {
          added.add(itemId);
          await this.addMembership(itemId, targetId);
        }
        await this.account.delete('item_collections', add.id);
      }
      const moving = (await this.children(sourceId)).filter((c) => c.id !== targetId);
      // As SaverCore (organize-cases.json): under a top-level target, else to the top level.
      const newParent = targetParent === null ? targetId : null;
      const last = (await this.children(newParent)).at(-1)?.sort_key as string | undefined;
      const keys = sequence(last ?? null, moving.length);
      for (let i = 0; i < moving.length; i++) {
        await this.account.write('collections', moving[i].id, {
          parent_id: newParent,
          sort_key: keys[i],
        });
      }
      for (const rule of await this.store.rows('tag_rules')) {
        if (rule.match_kind === 'collection' && rule.match_value === sourceId && live(rule)) {
          await this.account.write('tag_rules', rule.id, { match_value: targetId });
        }
      }
      if ((await this.rememberedId()) === sourceId) {
        await this.account.write('user_settings', this.account.userId, {
          default_collection_id: targetId,
        });
      }
      await this.account.delete('collections', sourceId);
    });
  }

  /** Tombstones the memberships, moves subcollections to the top level, then the collection. */
  deleteCollection(id: string): Promise<void> {
    return this.tx(async () => {
      for (const add of await this.liveAdds({ collectionId: id })) {
        await this.account.delete('item_collections', add.id);
      }
      const children = await this.children(id);
      const last = (await this.children(null)).at(-1)?.sort_key as string | undefined;
      const keys = sequence(last ?? null, children.length);
      for (let i = 0; i < children.length; i++) {
        await this.account.write('collections', children[i].id, {
          parent_id: null,
          sort_key: keys[i],
        });
      }
      await this.account.delete('collections', id);
    });
  }

  private async rememberedId(): Promise<string | null> {
    const row = await this.store.row('user_settings', this.account.userId);
    if (!row || row.deleted_at != null) return null;
    return (row.default_collection_id as string | null | undefined) ?? null;
  }

  // -- tags -------------------------------------------------------------------------------

  /** Live rows with one of `norms`, by item, oldest first. */
  private async itemsTagged(norms: Set<string>): Promise<Map<string, Row[]>> {
    const out = new Map<string, Row[]>();
    if (!norms.size) return out;
    const rows = (await this.store.rows('item_tags'))
      .filter((r) => live(r) && norms.has(r.tag_norm as string))
      .sort(byAddedThenId);
    for (const row of rows) {
      const item = row.item_id as string;
      let list = out.get(item);
      if (!list) out.set(item, (list = []));
      list.push(row);
    }
    return out;
  }

  private async liveRules(): Promise<Row[]> {
    return (await this.store.rows('tag_rules'))
      .filter(live)
      .sort((a, b) => compareCreated(a, b) || compareKeys(a.id, b.id));
  }

  /**
   * Adds each tag in `add` to every item without a live row of it, then tombstones every live row
   * of each tag in `remove`, rule rows included.
   */
  updateTags(itemIds: string[], add: string[], remove: string[]): Promise<void> {
    const adds = uniqueTags(add);
    const removes = new Set(remove.map(tagNorm).filter((n) => n));
    return this.tx(async () => {
      for (const itemId of itemIds) {
        const rows = (await this.store.rowsOfItem('item_tags', itemId)).filter(live);
        const have = new Set(rows.map((r) => r.tag_norm as string));
        for (const { tag, norm } of adds) {
          if (!have.has(norm) && !removes.has(norm)) {
            await this.account.write('item_tags', uuid7(), {
              item_id: itemId,
              tag,
              source: 'user',
            });
          }
        }
        for (const norm of removes) {
          if (!have.has(norm)) continue;
          for (const row of rows.filter((r) => r.tag_norm === norm)) {
            await this.account.delete('item_tags', row.id);
          }
        }
      }
    });
  }

  /** Rename: each item gets a row with the new name, then its old rows go; rules follow. */
  renameTag(norm: string, name: string): Promise<void> {
    return this.retag([norm], name);
  }

  /** Merge: every item with one of `norms` gets `name` instead. */
  mergeTags(norms: string[], name: string): Promise<void> {
    return this.retag(norms, name);
  }

  /** Tombstones every live row of the name; with `deletingRules`, the rules that add it go too. */
  deleteTag(norm: string, deletingRules = false): Promise<void> {
    return this.tx(async () => {
      for (const rows of (await this.itemsTagged(new Set([norm]))).values()) {
        for (const row of rows) await this.account.delete('item_tags', row.id);
      }
      if (deletingRules) {
        for (const rule of await this.liveRules()) {
          if (tagNorm(rule.tag as string) === norm) await this.account.delete('tag_rules', rule.id);
        }
      }
    });
  }

  private retag(norms: string[], name: string): Promise<void> {
    const clean = trim(name);
    const target = tagNorm(clean);
    if (!target) return Promise.reject(new OrganizeError('empty_tag'));
    const sources = new Set(norms.filter((n) => n));
    return this.tx(async () => {
      const old = await this.itemsTagged(sources);
      const keeps = await this.itemsTagged(sources.has(target) ? new Set() : new Set([target]));
      for (const itemId of [...old.keys()].sort(compareKeys)) {
        // The add comes first, so a push that splits the batch never leaves the item untagged.
        if (!keeps.has(itemId)) {
          await this.account.write('item_tags', uuid7(), {
            item_id: itemId,
            tag: clean,
            source: 'user',
          });
        }
        for (const row of old.get(itemId)!) await this.account.delete('item_tags', row.id);
      }
      for (const rule of await this.liveRules()) {
        if (rule.tag !== clean && sources.has(tagNorm(rule.tag as string))) {
          await this.account.write('tag_rules', rule.id, { tag: clean });
        }
      }
    });
  }

  // -- notes ------------------------------------------------------------------------------

  /**
   * Save of a quick-note draft (SaverCore `saveNoteDraft`): the `note` item with the draft's id,
   * its first revision and the remembered collection, with the item's tag rules. No title is
   * made up. Saving the same draft again writes only a changed body, never a second item.
   * `collectionId` (WP-10.28's capture bar) files it where it was written instead: a collection,
   * or null for none. Returns true when the item was created.
   */
  saveNoteDraft(draftId: string, body: string, collectionId?: string | null): Promise<boolean> {
    return this.tx(async () => {
      if (await this.store.row('items', draftId)) {
        const item = await this.store.row('items', draftId);
        if (item?.body_md !== body) await this.account.editNote(draftId, body);
        return false;
      }
      await this.account.write('items', draftId, { type: 'note' });
      await this.account.editNote(draftId, body);
      await this.account.applyTagRules(draftId, { kind: 'item_created' });
      const target = collectionId !== undefined ? collectionId : await this.rememberedId();
      const collection = target ? await this.store.row('collections', target) : null;
      if (collection && collection.deleted_at == null)
        await this.addMembership(draftId, collection.id);
      return true;
    });
  }

  // -- pins -------------------------------------------------------------------------------

  private async pinnedNow(): Promise<{ id: string; key: string }[]> {
    return (await this.store.rows('items'))
      .filter((i) => i.pin_key != null && i.deleted_at == null && i.purged_at == null)
      .map((i) => ({ id: i.id, key: i.pin_key as string }))
      .sort((a, b) => compareKeys(a.key, b.key) || compareKeys(a.id, b.id));
  }

  /** The ids with a local item row that is not purged (and, with `liveOnly`, not in Trash). */
  private async existing(ids: string[], liveOnly: boolean): Promise<string[]> {
    const out: string[] = [];
    for (const id of ids) {
      const row = await this.store.row('items', id);
      if (!row || row.purged_at != null || row.type == null) continue;
      if (liveOnly && row.deleted_at != null) continue;
      out.push(id);
    }
    return out;
  }

  /** Pins the items after the last pin, in the order given; pinned items stay where they are. */
  pin(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      const pinned = await this.pinnedNow();
      const already = new Set(pinned.map((p) => p.id));
      const fresh = await this.existing(
        itemIds.filter((id) => !already.has(id)),
        true,
      );
      const keys = sequence(pinned.at(-1)?.key ?? null, fresh.length);
      if (keys.length && keys[keys.length - 1].length > MAX_PIN_KEY_LENGTH) {
        await this.renumber([...pinned.map((p) => p.id), ...fresh]);
        return;
      }
      for (let i = 0; i < fresh.length; i++) {
        await this.account.write('items', fresh[i], { pin_key: keys[i] });
      }
    });
  }

  unpin(itemIds: string[]): Promise<void> {
    return this.tx(async () => {
      for (const id of await this.existing(itemIds, false)) {
        await this.account.write('items', id, { pin_key: null });
      }
    });
  }

  /** Moves a pin to `index` of the strip without it; pins an unpinned item there. */
  movePin(id: string, index: number): Promise<void> {
    return this.tx(async () => {
      if (!(await this.existing([id], true)).length) return;
      const others = (await this.pinnedNow()).filter((p) => p.id !== id);
      const position = Math.min(Math.max(index, 0), others.length);
      const lower = position > 0 ? others[position - 1].key : null;
      const upper = position < others.length ? others[position].key : null;
      const key = between(lower, upper);
      if (key.length > MAX_PIN_KEY_LENGTH) {
        const order = others.map((p) => p.id);
        order.splice(position, 0, id);
        await this.renumber(order);
        return;
      }
      await this.account.write('items', id, { pin_key: key });
    });
  }

  /**
   * Moves a pin next to another, named by id (audit P8, as AU-2): a strip that shows only some
   * pins (a collection's) names the neighbour it dropped by, and the place is found here, in the
   * order the pins are kept, not as an index into the list the view filtered. A neighbour that is
   * no longer pinned moves nothing.
   */
  movePinBeside(id: string, place: { before: string } | { after: string }): Promise<void> {
    return this.tx(async () => {
      const others = (await this.pinnedNow()).filter((p) => p.id !== id);
      const anchor = 'before' in place ? place.before : place.after;
      const at = others.findIndex((p) => p.id === anchor);
      if (at < 0) return;
      await this.movePin(id, 'before' in place ? at : at + 1);
    });
  }

  private async renumber(order: string[]): Promise<void> {
    const current = new Map((await this.pinnedNow()).map((p) => [p.id, p.key]));
    const keys = spread(order.length);
    for (let i = 0; i < order.length; i++) {
      if (current.get(order[i]) !== keys[i]) {
        await this.account.write('items', order[i], { pin_key: keys[i] });
      }
    }
  }
}

/** Trimmed tags, one per `tag_norm` (the first spelling), without empty ones. */
export function uniqueTags(tags: string[]): { tag: string; norm: string }[] {
  const seen = new Set<string>();
  const out: { tag: string; norm: string }[] = [];
  for (const raw of tags) {
    const tag = trim(raw);
    const norm = tagNorm(tag);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push({ tag, norm });
  }
  return out;
}

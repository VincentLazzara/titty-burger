// vitest:organize (WP-10.2): tools/fixtures/organize-cases.json through the engine.
import { describe, expect, it } from 'vitest';
import type { Account } from '@saver/extension/sync/engine';
import { offlineAccount, seed } from '../test/account';
import {
  readFixture,
  Refs,
  serverRow,
  updating,
  writeFixture,
  type SeedRow,
} from '../test/fixtures';
import { Organizer, OrganizeError } from './organize';
import { LibraryIndex, type LibraryRows } from './scope';

type Action = Record<string, unknown> & { do: string };
interface Case {
  name: string;
  actions: Action[];
  error?: string | null;
  /** A case for one client only: SaverCore still nests one level (ADR-0018). */
  only?: 'web' | 'apple';
  state?: unknown;
}

const NAME = 'organize-cases.json';
const fixture = readFixture<{
  id_namespace: string;
  user: string;
  now: string;
  row_defaults: Record<string, unknown>;
  rows: SeedRow[];
  cases: Case[];
}>(NAME);

const refs = new Refs(fixture.id_namespace);
const ids = (list: unknown) => (list as string[]).map((r) => refs.id(r));
const opt = (ref: unknown) => (ref == null ? null : refs.id(ref as string));

async function perform(o: Organizer, a: Action): Promise<void> {
  switch (a.do) {
    case 'update_tags':
      return o.updateTags(ids(a.items), a.add as string[], a.remove as string[]);
    case 'rename_tag':
      return o.renameTag(a.norm as string, a.to as string);
    case 'merge_tags':
      return o.mergeTags(a.norms as string[], a.into as string);
    case 'delete_tag':
      return o.deleteTag(a.norm as string, a.deleting_rules as boolean);
    case 'create_collection':
      await o.createCollection(a.name as string, opt(a.parent), refs.id(a.ref as string));
      return;
    case 'rename_collection':
      return o.renameCollection(refs.id(a.ref as string), a.name as string);
    case 'move_collection':
      await o.moveCollection(refs.id(a.ref as string), a.index as number);
      return;
    case 'set_parent':
      return o.setCollectionParent(refs.id(a.ref as string), opt(a.parent));
    case 'merge_collection':
      return o.mergeCollection(refs.id(a.source as string), refs.id(a.target as string));
    case 'delete_collection':
      return o.deleteCollection(refs.id(a.ref as string));
    case 'set_membership':
      return o.setMembership(a.member as boolean, ids(a.items), refs.id(a.collection as string));
    case 'update_collections':
      return o.updateCollections(refs.id(a.item as string), ids(a.add), ids(a.remove));
    case 'pin':
      return o.pin(ids(a.items));
    case 'unpin':
      return o.unpin(ids(a.items));
    case 'move_pin':
      return o.movePin(refs.id(a.item as string), a.index as number);
    case 'set_favorite':
      return o.setFavorite(a.value as boolean, ids(a.items));
    case 'set_archived':
      return o.setArchived(a.value as boolean, ids(a.items));
    case 'trash':
      return o.moveToTrash(ids(a.items));
    case 'restore':
      return o.restoreFromTrash(ids(a.items));
    default:
      throw new Error(`unknown action ${a.do}`);
  }
}

/** The local state as names, refs and order. */
async function state(account: Account): Promise<unknown> {
  const s = account.store;
  const rows: LibraryRows = {
    items: await s.rows('items'),
    collections: await s.rows('collections'),
    item_collections: await s.rows('item_collections'),
    item_tags: await s.rows('item_tags'),
    reading_content: [],
  };
  const index = new LibraryIndex(rows);
  const items: Record<string, unknown> = {};
  for (const item of [...rows.items].sort((a, b) => refs.ref(a.id).localeCompare(refs.ref(b.id)))) {
    items[refs.ref(item.id)] = {
      deleted: item.deleted_at != null,
      favorite: Boolean(item.favorite),
      archived: Boolean(item.archived),
      // By name: rows added in the same millisecond have random ids, so their order is not fixed.
      tags: index
        .labels(item.id)
        .sort((a, b) => (a.norm < b.norm ? -1 : a.norm > b.norm ? 1 : 0))
        .map((l) => ({ name: l.display, rule: l.addedByRule })),
      collections: index.collections
        .filter((c) => index.memberships.get(item.id)?.has(c.id))
        .map((c) => refs.ref(c.id)),
    };
  }
  const settings = await s.row('user_settings', account.userId);
  return {
    collections: index.collections.map((c) => ({
      ref: refs.ref(c.id),
      name: c.name,
      parent: c.parent_id == null ? null : refs.ref(c.parent_id as string),
    })),
    items,
    pins: index.pinned().map((i) => refs.ref(i.id)),
    rules: Object.fromEntries(
      (await s.rows('tag_rules'))
        .map((r) => [
          refs.ref(r.id),
          {
            tag: r.tag,
            match_value:
              r.match_kind === 'collection' ? refs.ref(r.match_value as string) : r.match_value,
            deleted: r.deleted_at != null,
          },
        ])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ),
    default_collection: settings?.default_collection_id
      ? refs.ref(settings.default_collection_id as string)
      : null,
  };
}

async function run(c: Case): Promise<{ error: string | null; state: unknown }> {
  const { account } = await offlineAccount(refs.id(fixture.user), Date.parse(fixture.now));
  await seed(
    account,
    fixture.rows.map((r) => serverRow(refs, r, fixture.row_defaults)),
  );
  const before = await state(account);
  const o = new Organizer(account);
  let error: string | null = null;
  for (const action of c.actions) {
    try {
      await perform(o, action);
    } catch (e) {
      if (!(e instanceof OrganizeError)) throw e;
      error = e.code;
      expect(await state(account), 'a failed action changes nothing').toEqual(before);
    }
  }
  const result = { error, state: await state(account) };
  account.close();
  return result;
}

describe('organize-cases.json', () => {
  if (updating) {
    it('writes the expectations', async () => {
      for (const c of fixture.cases) if (c.only !== 'apple') Object.assign(c, await run(c));
      writeFixture(NAME, fixture);
    });
    return;
  }
  for (const c of fixture.cases.filter((c) => c.only !== 'apple')) {
    it(c.name, async () => {
      expect(await run(c)).toEqual({ error: c.error, state: c.state });
    });
  }
});

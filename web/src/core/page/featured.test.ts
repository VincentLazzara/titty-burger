// vitest:featured_links (WP-10.34, ADR-0018 §5): the show rule of a featured link and its writes.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../../test/account';
import { linkPlace, treeLibrary, type TreeSpec } from '../../test/tree';
import { PageEditor } from './editor';
import { featuredOn, pageMembers } from './featured';
import { placeId } from './ids';
import { buildPage } from './model';

// apt ─ bath ─ sink
//     └ bed
const base: TreeSpec = {
  collections: [
    ['apt', null],
    ['bath', 'apt'],
    ['sink', 'bath'],
    ['bed', 'apt'],
    ['office', null],
  ],
  items: [
    ['tap', ['sink']],
    ['lamp', ['bed']],
  ],
};

function shown(spec: TreeSpec, places: (refs: ReturnType<typeof treeLibrary>['refs']) => Row[]) {
  const t = treeLibrary(spec);
  const links = featuredOn(t.refs.id('apt'), t.h, t.index, { blocks: [], places: places(t.refs) });
  return { t, links, names: links.map((l) => t.index.byId.get(l.itemId)!.title) };
}

describe('featuredOn', () => {
  it('shows a featured place to a descendant item, tagged with its home', () => {
    const { t, links } = shown(base, (r) => [linkPlace(r, 'apt', 'tap')]);
    expect(links).toEqual([
      {
        itemId: t.refs.id('tap'),
        homeId: t.refs.id('sink'),
        placeId: placeId(t.refs.id('apt'), t.refs.id('tap')),
      },
    ]);
  });

  it('is dormant without featured, when the item leaves the subtree, or is trashed', () => {
    expect(shown(base, (r) => [linkPlace(r, 'apt', 'tap', { featured: null })]).names).toEqual([]);
    const away: TreeSpec = { ...base, items: [['tap', ['office']]] };
    expect(shown(away, (r) => [linkPlace(r, 'apt', 'tap')]).names).toEqual([]);
    const none: TreeSpec = { ...base, items: [['tap', []]] };
    expect(shown(none, (r) => [linkPlace(r, 'apt', 'tap')]).names).toEqual([]);
    const trashed: TreeSpec = {
      ...base,
      items: [['tap', ['sink'], { deleted_at: '2026-11-08T00:00:00Z' }]],
    };
    expect(shown(trashed, (r) => [linkPlace(r, 'apt', 'tap')]).names).toEqual([]);
  });

  it('is dormant when the child moves out of the subtree, and back when it returns', () => {
    const moved: TreeSpec = {
      ...base,
      collections: [
        ['apt', null],
        ['bath', 'office'],
        ['sink', 'bath'],
        ['bed', 'apt'],
        ['office', null],
      ],
    };
    expect(shown(moved, (r) => [linkPlace(r, 'apt', 'tap')]).names).toEqual([]);
    expect(shown(base, (r) => [linkPlace(r, 'apt', 'tap')]).names).toEqual(['tap']);
  });

  it('retags when the item moves to another descendant', () => {
    const retag: TreeSpec = { ...base, items: [['tap', ['bed']]] };
    const { t, links } = shown(retag, (r) => [linkPlace(r, 'apt', 'tap')]);
    expect(links[0].homeId).toBe(t.refs.id('bed'));
  });

  it('a direct member shows once, as a member', () => {
    const own: TreeSpec = { ...base, items: [['tap', ['sink', 'apt']]] };
    const { t, links } = shown(own, (r) => [linkPlace(r, 'apt', 'tap')]);
    expect(links).toEqual([]);
    const members = pageMembers(t.refs.id('apt'), t.index, links);
    expect(members.map((m) => m.title)).toEqual(['tap']);
  });

  it('a link joins the page members and is placed like one', () => {
    const { t, links } = shown(base, (r) => [linkPlace(r, 'apt', 'tap', { sort_key: 'V' })]);
    const apt = t.refs.id('apt');
    const members = pageMembers(apt, t.index, links);
    const page = buildPage({
      collectionId: apt,
      blocks: [],
      places: [linkPlace(t.refs, 'apt', 'tap', { sort_key: 'V' })],
      members,
    });
    expect(page.rest.map((r) => r.title)).toEqual(['tap']);
    expect(page.keyOf.get(t.refs.id('tap'))).toBe('V');
  });
});

describe('featureItems and unfeatureItems', () => {
  const USER = '01920000-0000-7000-8000-00000000000f';

  async function setup() {
    const t = treeLibrary(base);
    const { account } = await offlineAccount(USER);
    await seed(account, [
      ...t.rows.collections.map((row) => ({
        entity: 'collections',
        row: { ...row, field_versions: {} },
      })),
      ...t.rows.items.map((row) => ({ entity: 'items', row: { ...row, field_versions: {} } })),
      ...t.rows.memberships.map((row) => ({
        entity: 'item_collections',
        row: { ...row, field_versions: {} },
      })),
    ]);
    const apt = t.refs.id('apt');
    const sink = t.refs.id('sink');
    const editor = new PageEditor(account, sink, () =>
      buildPage({ collectionId: sink, blocks: [], places: [], members: t.index.membersOf(sink) }),
    );
    const memberships = async () =>
      (await account.store.rows('item_collections')).filter((m) => m.deleted_at == null).length;
    return { t, account, apt, editor, memberships };
  }

  it('features from a child page onto an ancestor: a place, no membership, one undo step', async () => {
    const { t, account, apt, editor, memberships } = await setup();
    const before = await memberships();
    await editor.featureItems(apt, [t.refs.id('tap')]);
    const place = await account.store.row('collection_places', placeId(apt, t.refs.id('tap')));
    expect(place?.featured).toBe(true);
    expect(place?.collection_id).toBe(apt);
    expect(await memberships()).toBe(before);
    expect((await account.store.row('items', t.refs.id('tap')))?.deleted_at ?? null).toBeNull();
    await editor.undo();
    expect(
      (await account.store.row('collection_places', placeId(apt, t.refs.id('tap'))))?.featured ??
        null,
    ).toBeNull();
  });

  it('Remove from page clears featured and never touches memberships or Trash', async () => {
    const { t, account, apt, editor, memberships } = await setup();
    await editor.featureItems(apt, [t.refs.id('tap')]);
    const before = await memberships();
    await editor.unfeatureItems(apt, [t.refs.id('tap')]);
    expect(
      (await account.store.row('collection_places', placeId(apt, t.refs.id('tap'))))?.featured ??
        null,
    ).toBeNull();
    expect(await memberships()).toBe(before);
    expect((await account.store.row('items', t.refs.id('tap')))?.deleted_at ?? null).toBeNull();
    await editor.undo();
    expect(
      (await account.store.row('collection_places', placeId(apt, t.refs.id('tap'))))?.featured,
    ).toBe(true);
  });
});

describe('Remove from collection', () => {
  it('also clears featured, so the item does not come back as a link', async () => {
    const { Organizer } = await import('../organize');
    const t = treeLibrary({ ...base, items: [['tap', ['sink', 'apt']]] });
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(account, [
      ...t.rows.collections.map((row) => ({
        entity: 'collections',
        row: { ...row, field_versions: {} },
      })),
      ...t.rows.items.map((row) => ({ entity: 'items', row: { ...row, field_versions: {} } })),
      ...t.rows.memberships.map((row) => ({
        entity: 'item_collections',
        row: { ...row, field_versions: {} },
      })),
      {
        entity: 'collection_places',
        row: { ...linkPlace(t.refs, 'apt', 'tap'), field_versions: {} },
      },
    ]);
    const apt = t.refs.id('apt');
    await new Organizer(account).setMembership(false, [t.refs.id('tap')], apt);
    expect(
      (await account.store.row('collection_places', placeId(apt, t.refs.id('tap'))))?.featured ??
        null,
    ).toBeNull();
  });
});

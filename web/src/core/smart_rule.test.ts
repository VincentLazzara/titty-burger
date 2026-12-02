// vitest:smart_rule (WP-10.55, 0041; the user, 2026-11-13: "smart spaces (rule-based auto-sorting
// collections)"). validRule agrees with tools/fixtures/smart-rule-cases.json, the database's check
// and assistant-rule's. A rule means what assistant-rule/rule.ts's header says: kind falls back to
// the type for an article, video or product; a site matches its subdomains; collection reads real
// memberships only (never another smart space's matches); text reads the title, the saved title
// under an AI name, the description and the note; saved counts back N days; read is read_at. The
// library shows a smart space's matches beside its hand-added items, in its page, its count and
// its parent's count, and writes no membership row for them.
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it } from 'vitest';
import { readFixture } from '../test/fixtures';
import { offlineAccount } from '../test/account';
import { sidebarCounts } from '@/ui/library/counts';
import { collectionCover } from '@/ui/library/cover';
import { Organizer, OrganizeError } from './organize';
import { LibraryIndex, type LibraryRows } from './scope';
import {
  blankCondition,
  conditionEmpty,
  draftRule,
  hasWordStarting,
  MAX_ENTRIES,
  ruleKind,
  ruleMatches,
  ruleOf,
  ruleSite,
  ruleTag,
  ruleWordIndex,
  validRule,
  withEntry,
  type RuleContext,
  type SmartRule,
} from './smart_rule';

const fixture = readFixture<{ cases: { name: string; rule: unknown; valid: boolean }[] }>(
  'smart-rule-cases.json',
);

describe('validRule (smart-rule-cases.json)', () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(validRule(c.rule)).toBe(c.valid);
  });

  it('has the fixture’s every case', () => {
    expect(fixture.cases.length).toBeGreaterThan(80);
    expect(fixture.cases.some((c) => c.valid) && fixture.cases.some((c) => !c.valid)).toBe(true);
  });

  it('refuses text jsonb cannot store (rule_test.ts’s cases)', () => {
    const text = (has: string) => ({ v: 1, match: 'all', when: [{ field: 'text', has }] });
    expect(validRule(text('a\u0000b'))).toBe(false);
    expect(validRule(text('a\uD800b'))).toBe(false);
    expect(validRule(text('a\uDC00'))).toBe(false);
    expect(validRule(text('a😀'))).toBe(true);
  });
});

const NOW = Date.UTC(2026, 10, 13, 12);
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const item = (fields: Partial<Row> = {}): Row =>
  ({
    id: uuid7(),
    type: 'bookmark',
    title: null,
    created_at: iso(NOW - DAY),
    deleted_at: null,
    ...fields,
  }) as Row;

function ctx(
  tags: Record<string, string[]> = {},
  members: Record<string, string[]> = {},
): RuleContext {
  return {
    tags: (id) => new Set(tags[id] ?? []),
    memberships: (id) => (members[id] ? new Set(members[id]) : undefined),
    now: NOW,
    createdMs: (i) => Date.parse(i.created_at as string),
  };
}

const one = (c: SmartRule['when'][number], match: 'all' | 'any' = 'all'): SmartRule => ({
  v: 1,
  match,
  when: [c],
});

describe('ruleMatches (rule.ts header)', () => {
  it('kind: source_kind, else the type for an article, video or product', () => {
    const rule = one({ field: 'kind', in: ['article'] });
    expect(ruleMatches(rule, item({ source_kind: 'article' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ type: 'article' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ type: 'article', source_kind: 'recipe' }), ctx())).toBe(false);
    expect(ruleMatches(rule, item({ type: 'bookmark' }), ctx())).toBe(false);
    expect(ruleKind(item({ type: 'product' }))).toBe('product');
    expect(ruleKind(item({ type: 'video' }))).toBe('video');
    expect(ruleKind(item({ type: 'image' }))).toBe(null);
  });

  it('type: items.type is listed', () => {
    const rule = one({ field: 'type', in: ['image', 'snip'] });
    expect(ruleMatches(rule, item({ type: 'snip' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ type: 'note' }), ctx())).toBe(false);
  });

  it('tag: one of the item’s tag norms is listed', () => {
    const a = item();
    const rule = one({ field: 'tag', in: ['baking', 'bread'] });
    expect(ruleMatches(rule, a, ctx({ [a.id]: ['bread'] }))).toBe(true);
    expect(ruleMatches(rule, a, ctx({ [a.id]: ['cake'] }))).toBe(false);
  });

  it('site: the domain or any subdomain, never a lookalike', () => {
    const rule = one({ field: 'site', in: ['nytimes.com'] });
    expect(ruleMatches(rule, item({ source_domain: 'nytimes.com' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ source_domain: 'cooking.nytimes.com' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ source_domain: 'www.nytimes.com' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ source_domain: 'notnytimes.com' }), ctx())).toBe(false);
    expect(ruleMatches(rule, item({ source_domain: null }), ctx())).toBe(false);
  });

  it('text: words, case-insensitive, in the title, saved title, description or note', () => {
    const rule = one({ field: 'text', has: 'Sourdough starter' });
    expect(ruleMatches(rule, item({ title: 'My SOURDOUGH Starter notes' }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ source_description: 'A starter for sourdough' }), ctx())).toBe(
      true,
    );
    expect(ruleMatches(rule, item({ body_md: 'feed the sourdough starter' }), ctx())).toBe(true);
    expect(
      ruleMatches(
        rule,
        item({ title: 'Bread', ai_name: { original: 'sourdough starter guide' } }),
        ctx(),
      ),
    ).toBe(true);
    expect(ruleMatches(rule, item({ title: 'Sourdough loaf' }), ctx())).toBe(false);
    // Words, not letters inside words: "art" is not in "party".
    expect(ruleMatches(one({ field: 'text', has: 'art' }), item({ title: 'party' }), ctx())).toBe(
      false,
    );
    expect(
      ruleMatches(one({ field: 'text', has: 'café' }), item({ title: 'Cafe Lisboa' }), ctx()),
    ).toBe(true);
  });

  it('saved: created within the last N days', () => {
    const rule = one({ field: 'saved', days: 7 });
    expect(ruleMatches(rule, item({ created_at: iso(NOW - 6 * DAY) }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ created_at: iso(NOW - 7 * DAY) }), ctx())).toBe(true);
    expect(ruleMatches(rule, item({ created_at: iso(NOW - 8 * DAY) }), ctx())).toBe(false);
  });

  it('read: read_at set or not', () => {
    const read = item({ read_at: iso(NOW) });
    const unread = item({ read_at: null });
    expect(ruleMatches(one({ field: 'read', is: true }), read, ctx())).toBe(true);
    expect(ruleMatches(one({ field: 'read', is: true }), unread, ctx())).toBe(false);
    expect(ruleMatches(one({ field: 'read', is: false }), unread, ctx())).toBe(true);
  });

  it('collection: real memberships, ids compared ignoring case', () => {
    const a = item();
    const c = '0190f3a0-0000-7000-8000-00000000abcd';
    const rule = one({ field: 'collection', in: [c.toUpperCase()] });
    expect(ruleMatches(rule, a, ctx({}, { [a.id]: [c] }))).toBe(true);
    expect(ruleMatches(rule, a, ctx())).toBe(false);
  });

  it('not negates one condition; all and any', () => {
    const a = item({ type: 'article', read_at: null });
    const notArticle = one({ field: 'kind', in: ['article'], not: true });
    expect(ruleMatches(notArticle, a, ctx())).toBe(false);
    const both: SmartRule = {
      v: 1,
      match: 'all',
      when: [
        { field: 'kind', in: ['article'] },
        { field: 'read', is: true },
      ],
    };
    expect(ruleMatches(both, a, ctx())).toBe(false);
    expect(ruleMatches({ ...both, match: 'any' }, a, ctx())).toBe(true);
  });
});

describe('a smart space in the library', () => {
  const ids = {
    home: uuid7(),
    kitchen: uuid7(),
    reading: uuid7(),
    later: uuid7(),
  };
  const articleNew = item({ type: 'article', title: 'New article', created_at: iso(NOW - DAY) });
  const articleOld = item({
    type: 'article',
    title: 'Old article',
    created_at: iso(NOW - 30 * DAY),
  });
  const articleRead = item({ type: 'article', title: 'Read article', read_at: iso(NOW) });
  const recipe = item({ type: 'bookmark', source_kind: 'recipe', title: 'Soup' });
  const picture = item({ type: 'image', title: 'Lamp' });
  const trashed = item({ type: 'article', title: 'Gone', deleted_at: iso(NOW) });
  const items = [articleNew, articleOld, articleRead, recipe, picture, trashed];
  const unreadArticles: SmartRule = {
    v: 1,
    match: 'all',
    when: [
      { field: 'kind', in: ['article'] },
      { field: 'read', is: false },
    ],
  };
  const member = (itemId: string, collectionId: string): Row =>
    ({ id: uuid7(), item_id: itemId, collection_id: collectionId, deleted_at: null }) as Row;
  const rows = (rules: Record<string, unknown> = {}): LibraryRows => ({
    items,
    collections: [
      { id: ids.home, name: 'Home', parent_id: null, sort_key: 'a', deleted_at: null },
      {
        id: ids.reading,
        name: 'Reading',
        parent_id: ids.home,
        sort_key: 'a',
        deleted_at: null,
        rule: rules.reading ?? unreadArticles,
      },
      {
        id: ids.later,
        name: 'In Reading',
        parent_id: null,
        sort_key: 'b',
        deleted_at: null,
        rule: rules.later ?? {
          v: 1,
          match: 'all',
          when: [{ field: 'collection', in: [ids.reading] }],
        },
      },
      { id: ids.kitchen, name: 'Kitchen', parent_id: null, sort_key: 'c', deleted_at: null },
    ] as Row[],
    // The picture was added to Reading by hand; the recipe is in Kitchen.
    item_collections: [member(picture.id, ids.reading), member(recipe.id, ids.kitchen)],
    item_tags: [],
    reading_content: [],
  });
  const cal = { timeZone: 'UTC', firstWeekday: 1 };

  it('shows the matches and the hand-added items, and writes no membership', () => {
    const index = new LibraryIndex(rows(), NOW);
    expect(index.isSmart(ids.reading)).toBe(true);
    expect(index.isSmart(ids.kitchen)).toBe(false);
    const shown = index.query({ kind: 'collection', id: ids.reading }, {}, NOW, cal);
    expect(shown.map((i) => i.title).sort()).toEqual(['Lamp', 'New article', 'Old article']);
    expect(
      index
        .membersOf(ids.reading)
        .map((i) => i.title)
        .sort(),
    ).toEqual(['Lamp', 'New article', 'Old article']);
    // Matches are no memberships: organizing and the Inbox read the real rows.
    expect(index.isMember(articleNew.id, ids.reading)).toBe(false);
    expect(index.inSpace(articleNew.id, ids.reading)).toBe(true);
    expect(index.memberships.get(articleNew.id)).toBeUndefined();
    expect(index.query({ kind: 'inbox' }, {}, NOW, cal).map((i) => i.title)).toContain(
      'New article',
    );
  });

  it('counts its matches in its own and its parent’s sidebar counts', () => {
    const index = new LibraryIndex(rows(), NOW);
    const counts = sidebarCounts(index, NOW, cal);
    expect(counts.collections.get(ids.reading)).toBe(3);
    expect(counts.collections.get(ids.home)).toBe(3);
    expect(counts.collections.get(ids.kitchen)).toBe(1);
  });

  it('reads another smart space’s real members only, so rules cannot loop', () => {
    const index = new LibraryIndex(rows(), NOW);
    // "In Reading" matches Reading's hand-added picture, not Reading's matches.
    expect([...index.matches.get(ids.later)!]).toEqual([picture.id]);
  });

  it('never matches a trashed item, and leaves a rule it cannot read alone', () => {
    const index = new LibraryIndex(rows({ reading: { v: 2, match: 'all', when: [] } }), NOW);
    expect(index.isSmart(ids.reading)).toBe(false);
    expect(index.membersOf(ids.reading).map((i) => i.title)).toEqual(['Lamp']);
    const smart = new LibraryIndex(rows(), NOW);
    expect(smart.inSpace(trashed.id, ids.reading)).toBe(false);
  });

  it('a cover may be a matched item', () => {
    const index = new LibraryIndex(rows(), NOW);
    const preview = {
      id: 'a',
      item_id: articleNew.id,
      role: 'preview',
      state: 'uploaded',
      mime: 'image/jpeg',
      deleted_at: null,
    } as Row;
    const assets = new Map([[articleNew.id, [preview]]]);
    expect(collectionCover(index, assets, ids.reading, articleNew.id)).not.toBeNull();
    expect(collectionCover(index, assets, ids.kitchen, articleNew.id)).toBeNull();
  });

  it('previews a rule not saved yet', () => {
    const index = new LibraryIndex(rows(), NOW);
    const week = draftRule('all', [
      { field: 'saved', days: 7 },
      { field: 'kind', in: ['article'] },
    ])!;
    expect(
      index
        .matchesFor(week, NOW)
        .map((i) => i.title)
        .sort(),
    ).toEqual(['New article', 'Read article']);
  });

  it('ruleOf reads only a valid rule', () => {
    expect(ruleOf({ id: 'x', rule: unreadArticles } as Row)).toEqual(unreadArticles);
    expect(ruleOf({ id: 'x', rule: null } as Row)).toBeNull();
    expect(ruleOf({ id: 'x', rule: { v: 1 } } as Row)).toBeNull();
  });
});

describe('text rules over a library build (review finding 2)', () => {
  const textRule = (has: string): Row =>
    ({
      id: uuid7(),
      name: has,
      parent_id: null,
      sort_key: 'a',
      deleted_at: null,
      rule: { v: 1, match: 'all', when: [{ field: 'text', has }] },
    }) as Row;
  const lib = (items: Row[], collections: Row[]): LibraryRows => ({
    items: items.map((i) => ({ ...i })), // fresh objects, as every read of the database gives
    collections,
    item_collections: [],
    item_tags: [],
    reading_content: [],
  });

  it('finds a word start by binary search over the sorted words', () => {
    const sorted = ruleWordIndex(item({ title: 'Zebra apple Apple banana', body_md: 'cherry' }));
    expect(sorted).toEqual(['apple', 'banana', 'cherry', 'zebra']);
    expect(hasWordStarting(sorted, 'app')).toBe(true);
    expect(hasWordStarting(sorted, 'zeb')).toBe(true);
    expect(hasWordStarting(sorted, 'zz')).toBe(false);
    expect(hasWordStarting(sorted, 'bananas')).toBe(false);
    expect(hasWordStarting([], 'a')).toBe(false);
  });

  it('a rebuild sees an item’s new text, and a removed item no longer matches', () => {
    const space = textRule('sourdough');
    const a = item({ title: 'Bread', body_md: 'a sourdough starter' });
    const b = item({ title: 'Sourdough loaf' });
    const first = new LibraryIndex(lib([a, b], [space]), NOW);
    expect([...first.matches.get(space.id)!].sort()).toEqual([a.id, b.id].sort());
    const edited = new LibraryIndex(lib([{ ...a, body_md: 'rye' }, b], [space]), NOW);
    expect([...edited.matches.get(space.id)!]).toEqual([b.id]);
    const back = new LibraryIndex(lib([a], [space]), NOW);
    expect([...back.matches.get(space.id)!]).toEqual([a.id]);
    // The editor's preview reads the same words.
    expect(back.matchesFor(ruleOf(space)!, NOW).map((i) => i.id)).toEqual([a.id]);
  });

  it('a rebuild of a large library with text rules stays fast', () => {
    const body = 'lorem ipsum dolor sit amet consectetur adipiscing elit '.repeat(40);
    const items = Array.from({ length: 3000 }, (_, i) =>
      item({ title: `Item ${i}`, body_md: i % 3 ? null : body }),
    );
    const spaces = Array.from({ length: 5 }, (_, i) => textRule(`zebra${i}`));
    new LibraryIndex(lib(items, spaces), NOW);
    const t = performance.now();
    new LibraryIndex(lib(items, spaces), NOW);
    expect(performance.now() - t).toBeLessThan(100); // ~130 ms when every build broke notes into words again
  });
});

describe('the editor’s draft', () => {
  it('stores not only when true and trims text; empty conditions are not a rule', () => {
    expect(
      draftRule('any', [
        { field: 'text', has: '  bread ' },
        { field: 'read', is: true, not: false },
        { field: 'kind', in: ['book'], not: true },
      ]),
    ).toEqual({
      v: 1,
      match: 'any',
      when: [
        { field: 'text', has: 'bread' },
        { field: 'read', is: true },
        { field: 'kind', in: ['book'], not: true },
      ],
    });
    expect(draftRule('all', [blankCondition('tag')])).toBeNull();
    expect(draftRule('all', [])).toBeNull();
    expect(conditionEmpty(blankCondition('site'))).toBe(true);
    expect(conditionEmpty(blankCondition('text'))).toBe(true);
    expect(conditionEmpty(blankCondition('saved'))).toBe(false);
    expect(conditionEmpty(blankCondition('read'))).toBe(false);
  });

  it('turns typed tags and sites into what a rule stores', () => {
    expect(ruleTag('  Mid   Century ')).toBe('mid century');
    expect(ruleTag('   ')).toBeNull();
    expect(ruleSite('https://www.NYTimes.com/section/food')).toBe('nytimes.com');
    expect(ruleSite('localhost')).toBeNull();
    expect(ruleSite('')).toBeNull();
  });

  it('adds an entry once, up to the limit', () => {
    expect(withEntry(['a'], 'a')).toEqual(['a']);
    const full = Array.from({ length: MAX_ENTRIES }, (_, i) => `t${i}`);
    expect(withEntry(full, 'more')).toHaveLength(MAX_ENTRIES);
  });
});

describe('Organizer.setCollectionRule', () => {
  it('writes the rule, then null; refuses a rule the database would refuse', async () => {
    const { account } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const id = await organize.createCollection('Reading');
    const rule: SmartRule = { v: 1, match: 'all', when: [{ field: 'read', is: false }] };
    await organize.setCollectionRule(id, rule);
    expect((await account.store.row('collections', id))?.rule).toEqual(rule);
    await organize.setCollectionRule(id, null);
    expect((await account.store.row('collections', id))?.rule).toBeNull();
    await expect(
      organize.setCollectionRule(id, { v: 1, match: 'all', when: [] } as unknown as SmartRule),
    ).rejects.toBeInstanceOf(OrganizeError);
    await expect(organize.setCollectionRule(uuid7(), rule)).rejects.toBeInstanceOf(OrganizeError);
  });
});

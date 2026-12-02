// vitest:instant (WP-10.74 round 2): synced timestamps compare as instants. This browser writes
// toISOString's "…27.697Z"; the server's echo of the same instant is "…27.697+00:00", a time the
// server stamps itself carries microseconds ("…27.697738+00:00"), and a whole second has no
// fraction ("…27+00:00"). Round 1 found "Mark as read" Undo comparing read_at as text; this sweep
// found the same mistake in twelve sorts and keys in ten files. The last test keeps it out.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it } from 'vitest';
import { newestPictures } from '@/ui/home/FolderStack';
import { polishedAsset } from '@/ui/library/media';
import { libraryImages } from '@/ui/page/style/images';
import { newestPolished } from './cutouts/state';
import { compareCreated, compareInstants, instantKey, sameInstant } from './instant';
import { LibraryIndex } from './scope';

const LOCAL: string = '2026-11-29T06:23:27.697Z';
const ECHO: string = '2026-11-29T06:23:27.697+00:00';

describe('instants', () => {
  it('are the same whatever the spelling', () => {
    expect(LOCAL === ECHO).toBe(false);
    expect(sameInstant(LOCAL, ECHO)).toBe(true);
    expect(sameInstant('2026-11-29T07:23:27.697+01:00', LOCAL)).toBe(true);
    expect(sameInstant(LOCAL, '2026-11-29T06:23:27.698Z')).toBe(false);
    expect(sameInstant(null, undefined)).toBe(true);
    expect(sameInstant(LOCAL, null)).toBe(false);
    expect(instantKey(LOCAL)).toBe(instantKey(ECHO));
  });

  it('order by time where the text orders wrongly', () => {
    // A whole second: "Z" sorts after "." as text, so the text puts 27 s after 27.1 s.
    const whole = '2026-11-29T06:23:27Z';
    const tenth = '2026-11-29T06:23:27.1+00:00';
    expect(whole > tenth).toBe(true);
    expect(compareInstants(whole, tenth)).toBeLessThan(0);
    // The same instant, two spellings: equal, so the caller's tie-break (the id) decides.
    expect(LOCAL < ECHO).toBe(false);
    expect(compareInstants(LOCAL, ECHO)).toBe(0);
    // Microseconds count: the server's stamp is after this browser's millisecond.
    expect(compareInstants('2026-11-29T06:23:27.697738+00:00', LOCAL)).toBeGreaterThan(0);
    // Unset first, as the empty string did; a value that is not a time counts as unset.
    expect(compareInstants(null, LOCAL)).toBeLessThan(0);
    expect(compareInstants('soon', null)).toBe(0);
    const sorted = [ECHO, whole, null, tenth].sort(compareInstants);
    expect(sorted).toEqual([null, whole, tenth, ECHO]);
  });
});

describe('rows by when they were made', () => {
  it('put a row this browser just made, with no created_at yet, after the stored ones', () => {
    const stored = { id: uuid7(), created_at: '2026-01-01T00:00:00.123456+00:00' };
    const fresh = { id: uuid7() };
    expect(compareCreated(fresh, stored)).toBeGreaterThan(0);
    expect(compareCreated({ id: 'not-a-uuid' }, stored)).toBeLessThan(0);
  });
});

describe('the sites the sweep fixed', () => {
  const item = { id: uuid7(), type: 'note', deleted_at: null };
  const rows = (item_tags: Record<string, unknown>[]) =>
    new LibraryIndex({
      items: [item],
      collections: [],
      item_collections: [],
      item_tags: item_tags.map((t) => ({ item_id: item.id, deleted_at: null, ...t })) as never,
      reading_content: [],
    });

  it("keeps an item's tags in their order when one of them comes back from the server", () => {
    // Two tags added in one go share the instant; the second has come back from the server.
    const index = rows([
      { id: '0193b', tag: 'lamp', tag_norm: 'lamp', added_at: ECHO },
      { id: '0193a', tag: 'Brass', tag_norm: 'brass', added_at: LOCAL },
    ]);
    expect(index.tagRows.get(item.id)!.map((t) => t.tag)).toEqual(['Brass', 'lamp']);
  });

  it('names a tag by its most recent spelling', () => {
    // "Lamp" was typed 0.4 ms after "lamp"; as text, "…27.100Z" sorts after "…27.1004+00:00".
    const index = rows([
      { id: '0193a', tag: 'lamp', tag_norm: 'lamp', added_at: '2026-11-29T06:23:27.100Z' },
      { id: '0193b', tag: 'Lamp', tag_norm: 'lamp', added_at: '2026-11-29T06:23:27.1004+00:00' },
    ]);
    expect(index.tagNames().map((n) => n.display)).toEqual(['Lamp']);
  });

  it('shows the cut-out just made here, not the one before it', () => {
    const before = {
      id: uuid7(),
      role: 'polished',
      state: 'uploaded',
      mime: 'image/png',
      deleted_at: null,
      created_at: '2026-01-01T00:00:00.5+00:00',
    };
    // Made in this browser a moment ago: the server has not answered with its created_at yet.
    const fresh = { ...before, id: uuid7(), created_at: undefined };
    expect(newestPolished([fresh, before])?.id).toBe(fresh.id);
    expect(polishedAsset([before, fresh])?.id).toBe(fresh.id);
  });

  // Review: two newest-first sorts read a row with no created_at yet as 0, the oldest of all. A
  // picture just captured went to the end of a folder's preview and auto colour, and could drop
  // out of the picture picker (120 at most) until the sync answered.
  it('puts a picture just captured first among the newest', () => {
    const picture = (created_at?: string) => ({
      id: uuid7(),
      type: 'image',
      deleted_at: null,
      ...(created_at ? { created_at } : {}),
    });
    const stored = [picture('2026-11-29T06:23:27+00:00'), picture('2026-11-28T06:23:27+00:00')];
    const fresh = picture();
    const items = [...stored, fresh];
    const assets = new Map(
      items.map((i) => [
        i.id,
        [{ id: uuid7(), item_id: i.id, role: 'original', state: 'uploaded', mime: 'image/png' }],
      ]),
    );
    expect(newestPictures(items, assets, 2).map((p) => p.item.id)).toEqual([
      fresh.id,
      stored[0].id,
    ]);
    const index = new LibraryIndex({
      items,
      collections: [],
      item_collections: [],
      item_tags: [],
      reading_content: [],
    });
    expect(libraryImages(index, assets, '', 2).map((p) => p.item.id)).toEqual([
      fresh.id,
      stored[0].id,
    ]);
  });
});

// The sweep's guard: no synced timestamp (a field ending in _at) is compared, sorted or keyed as
// it is spelled, and no created_at becomes a number with no fallback to the id's time. A line-level
// check: it can't follow a time into a variable, so the helpers in instant.ts stay the way to go.
// Review: it first caught only `String(x.y_at)` shapes, not round 1's own bug (a raw read_at ===).
const AT = String.raw`(?:\b\w+_at\b|\[\s*['"]\w+_at['"]\s*\])`;
// What may stand between the value and an operator: a cast, a fallback, a closing paren.
const TAIL = String.raw`(?:\s+as\s+\w+|\s*\?\?\s*(?:''|""|null|undefined))?\s*\)?`;
// The other side of a comparison that is fine: null, undefined, a number, an empty string.
const NULLISH = String.raw`(?:null|undefined|void 0|''|""|\d)`;
const OP = String.raw`(?:[!=]==?|<=?|>=?)`;
const TIME_AS_TEXT = [
  // An _at value compared or ordered as it is spelled (not with null or undefined, not its typeof).
  new RegExp(String.raw`(?<!typeof\s+[\w.]*)${AT}${TAIL}\s*${OP}(?![=>])(?!\s*${NULLISH}\b)`),
  new RegExp(
    String.raw`(?<![!=<>]|=>)${OP}\s*\(?\s*(?:String\(\s*)?[\w.]*${AT}(?!${TAIL}\s*[!=]==?\s*${NULLISH}\b)`,
  ),
  // localeCompare with an _at value on either side.
  new RegExp(String.raw`${AT}[^;]*\.localeCompare\(|\.localeCompare\([^)]*${AT}`),
  // An _at value spelled into a template (a key or signature), or keying a Map, Set or record.
  new RegExp(String.raw`\$\{\s*(?:String\(\s*)?[\w.]*${AT}`),
  new RegExp(
    String.raw`\[\s*(?:String\(\s*)?[\w.]*${AT}${TAIL}\s*,|\.(?:get|has|set|add)\(\s*(?:String\(\s*)?[\w.]*${AT}`,
  ),
  // const x = String(a.<field>_at ?? '') kept for a comparison below.
  /const \w+ = String\(\w+\.\w+_at \?\? ''\);/,
  // created_at as a number with no fallback: a row made here has none yet (compareCreated).
  /\w+\(\s*\w+\.created_at\s*\)\s*-\s*\w+\(\s*\w+\.created_at\s*\)/,
];

describe('synced timestamps in the web app', () => {
  it('the guard knows the shapes the mistake takes', () => {
    const caught = (line: string) => TIME_AS_TEXT.some((p) => p.test(line));
    for (const line of [
      'rows.sort((a, b) => (a.created_at > b.created_at ? 1 : -1))',
      '(r) => r.read_at === writes[r.id]',
      'a.updated_at === b.updated_at',
      'if (prev !== row.read_at) return',
      '(a.created_at as string).localeCompare(b.created_at as string)',
      "String(a.created_at ?? '') < String(b.created_at ?? '')",
      "(a.added_at ?? '') > (b.added_at ?? '')",
      'const key = `${item.id}:${item.updated_at}`',
      'new Map(rows.map((r) => [r.updated_at, r]))',
      'seen.has(item.updated_at)',
      "const x = String(a.added_at ?? '');",
      '(a, b) => time(b.created_at) - time(a.created_at)',
    ])
      expect(caught(line), line).toBe(true);
    for (const line of [
      'if (r.deleted_at == null) return',
      'x.deleted_at !== null && y',
      'item.read_at === undefined',
      "const ok = typeof r.created_at === 'string'",
      'if (trash !== (item.deleted_at != null)) continue;',
      'const shows = `${tileTitle(item)}:${instantKey(item.updated_at)}`',
      'const f = (r) => r.updated_at ?? r.created_at',
      'sameInstant(a.read_at, b.read_at)',
    ])
      expect(caught(line), line).toBe(false);
  });

  it('are never compared as strings', () => {
    const root = join(__dirname, '..');
    const offenders: string[] = [];
    const patterns = TIME_AS_TEXT;
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const rel = relative(root, path);
          if (rel.startsWith('test/')) continue;
          readFileSync(path, 'utf8')
            .split('\n')
            .forEach((line, i) => {
              if (/^\s*\/\//.test(line)) return;
              if (patterns.some((p) => p.test(line))) offenders.push(`${rel}:${i + 1}`);
            });
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

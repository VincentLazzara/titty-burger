// vitest:library_scope (WP-10.2): tools/fixtures/library-scope-cases.json against the scope port.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import {
  readFixture,
  Refs,
  serverRow,
  updating,
  writeFixture,
  type SeedRow,
} from '../test/fixtures';
import { colorBucket, swatch, COLOR_BUCKETS } from './colors';
import {
  LibraryIndex,
  trashDaysLeft,
  type LibraryFilter,
  type LibraryRows,
  type Scope,
} from './scope';

interface Case {
  name: string;
  scope: Scope;
  filter: {
    text?: string;
    types?: string[];
    collection_id?: string;
    dates?: LibraryFilter['dates'];
    colors?: LibraryFilter['colors'];
  };
  items?: string[];
  web_only?: boolean;
}

const NAME = 'library-scope-cases.json';
const fixture = readFixture<{
  id_namespace: string;
  now: string;
  calendar: { time_zone: string; first_weekday: number };
  row_defaults: Record<string, unknown>;
  rows: SeedRow[];
  cases: Case[];
  collection_order?: string[];
  labels?: Record<
    string,
    { norm: string; display: string; added_by_rule: boolean; rule_id: string | null }[]
  >;
  tag_names?: { norm: string; display: string; count: number }[];
  colors: { hex: string | null; bucket?: string | null }[];
  swatches?: Record<string, string>;
  trash_days_left: { deleted_at: string; now: string; days?: number }[];
}>(NAME);

const refs = new Refs(fixture.id_namespace);
const cal = { timeZone: fixture.calendar.time_zone, firstWeekday: fixture.calendar.first_weekday };
const now = Date.parse(fixture.now);

function rows(): LibraryRows {
  const out: LibraryRows = {
    items: [],
    collections: [],
    item_collections: [],
    item_tags: [],
    reading_content: [],
  };
  for (const seed of fixture.rows) {
    const { entity, row } = serverRow(refs, seed, fixture.row_defaults);
    (out as unknown as Record<string, Row[]>)[entity]?.push(row);
  }
  return out;
}

const index = new LibraryIndex(rows());

function run(c: Case): string[] {
  const scope = refs.resolve(c.scope);
  const f = refs.resolve(c.filter);
  const filter: LibraryFilter = {
    text: f.text,
    types: f.types,
    collectionId: f.collection_id ?? null,
    dates: f.dates ?? null,
    colors: f.colors,
  };
  return index.query(scope, filter, now, cal).map((i) => refs.ref(i.id));
}

const labelsOf = (ref: string) =>
  index.labels(refs.id(ref)).map((l) => ({
    norm: l.norm,
    display: l.display,
    added_by_rule: l.addedByRule,
    rule_id: l.ruleId === null ? null : refs.ref(l.ruleId),
  }));

describe('library-scope-cases.json', () => {
  if (updating) {
    it('writes the expectations', () => {
      for (const c of fixture.cases) c.items = run(c);
      fixture.collection_order = index.collections.map((c) => refs.ref(c.id));
      fixture.labels = Object.fromEntries(['lamp', 'vase', 'chair'].map((r) => [r, labelsOf(r)]));
      fixture.tag_names = index.tagNames();
      for (const c of fixture.colors) c.bucket = colorBucket(c.hex);
      fixture.swatches = Object.fromEntries(COLOR_BUCKETS.map((b) => [b, swatch(b)]));
      for (const t of fixture.trash_days_left)
        t.days = trashDaysLeft(Date.parse(t.deleted_at), Date.parse(t.now));
      writeFixture(NAME, fixture);
    });
    return;
  }

  for (const c of fixture.cases) {
    it(c.name, () => expect(run(c)).toEqual(c.items));
  }

  it('orders collections: top level by sort_key, each followed by its subcollections', () => {
    expect(index.collections.map((c) => refs.ref(c.id))).toEqual(fixture.collection_order);
  });

  it('labels: one per name, latest spelling, a rule tag only when every row came from a rule', () => {
    for (const [ref, labels] of Object.entries(fixture.labels!))
      expect(labelsOf(ref)).toEqual(labels);
  });

  it('tag names count live items', () => expect(index.tagNames()).toEqual(fixture.tag_names));

  it('color buckets', () => {
    for (const c of fixture.colors) expect(colorBucket(c.hex), String(c.hex)).toBe(c.bucket);
    for (const [bucket, hex] of Object.entries(fixture.swatches!)) {
      expect(swatch(bucket as (typeof COLOR_BUCKETS)[number])).toBe(hex);
    }
  });

  it('Trash days left', () => {
    for (const t of fixture.trash_days_left) {
      expect(trashDaysLeft(Date.parse(t.deleted_at), Date.parse(t.now))).toBe(t.days);
    }
  });
});

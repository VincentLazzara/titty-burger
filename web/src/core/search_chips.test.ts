// vitest:search_chips (WP-10.2): tools/fixtures/search-chip-cases.json against the chip port.
import { describe, expect, it } from 'vitest';
import { readFixture, updating, writeFixture } from '../test/fixtures';
import type { Calendar } from './calendar';
import { parseChip, resolveSearch, type BaseFilter, type ChipMeaning } from './chips';

const NAME = 'search-chip-cases.json';
type Cal = { now: string; time_zone: string; first_weekday: number };
const fixture = readFixture<{
  calendars: Record<string, Cal>;
  parse: { calendar: string; text: string; meaning?: unknown }[];
  resolve: {
    calendar: string;
    chips: string[];
    typing: string;
    base?: BaseFilter;
    resolved?: unknown;
  }[];
}>(NAME);

function calendar(name: string): { cal: Calendar; now: number } {
  const c = fixture.calendars[name];
  return { cal: { timeZone: c.time_zone, firstWeekday: c.first_weekday }, now: Date.parse(c.now) };
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

function meaning(m: ChipMeaning): unknown {
  return m.kind === 'dates' ? { kind: 'dates', start: iso(m.start), end: iso(m.end) } : m;
}

function resolved(c: (typeof fixture.resolve)[number]): unknown {
  const { cal, now } = calendar(c.calendar);
  const r = resolveSearch(c.chips, c.typing, now, cal, c.base);
  return {
    text: r.criteria.text,
    types: r.criteria.types,
    colors: r.criteria.colors,
    dates: r.criteria.dates && {
      start: iso(r.criteria.dates.start),
      end: iso(r.criteria.dates.end),
    },
    tags: r.tags,
    sites: r.sites,
    excluded: r.excluded,
    impossible: r.impossible,
  };
}

describe('search-chip-cases.json', () => {
  if (updating) {
    it('writes the expectations', () => {
      for (const c of fixture.parse) {
        const { cal, now } = calendar(c.calendar);
        c.meaning = meaning(parseChip(c.text, now, cal));
      }
      for (const c of fixture.resolve) c.resolved = resolved(c);
      writeFixture(NAME, fixture);
    });
    return;
  }
  for (const c of fixture.parse) {
    it(`parses ${JSON.stringify(c.text)} (${c.calendar})`, () => {
      const { cal, now } = calendar(c.calendar);
      expect(meaning(parseChip(c.text, now, cal))).toEqual(c.meaning);
    });
  }
  for (const c of fixture.resolve) {
    it(`resolves ${JSON.stringify(c.chips)} + ${JSON.stringify(c.typing)}`, () => {
      expect(resolved(c)).toEqual(c.resolved);
    });
  }
});

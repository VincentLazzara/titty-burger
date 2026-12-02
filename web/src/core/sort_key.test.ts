// vitest:sort_key (WP-10.2): tools/fixtures/sort-key-cases.json against the sort key port.
import { describe, expect, it } from 'vitest';
import { readFixture, updating, writeFixture } from '../test/fixtures';
import { between, sequence, spread } from './sortKey';

const NAME = 'sort-key-cases.json';
const fixture = readFixture<{
  between: { lower: string | null; upper: string | null; key?: string }[];
  sequence: { after: string | null; count: number; keys?: string[] }[];
  spread: { count: number; keys?: string[] }[];
}>(NAME);

describe('sort-key-cases.json', () => {
  if (updating) {
    it('writes the expectations', () => {
      for (const c of fixture.between) c.key = between(c.lower, c.upper);
      for (const c of fixture.sequence) c.keys = sequence(c.after, c.count);
      for (const c of fixture.spread) c.keys = spread(c.count);
      writeFixture(NAME, fixture);
    });
    return;
  }
  it('between', () => {
    for (const c of fixture.between)
      expect(between(c.lower, c.upper), JSON.stringify(c)).toBe(c.key);
  });
  it('between sorts between its bounds when they are valid and in order', () => {
    for (const c of fixture.between) {
      const valid = (k: string | null) => k === null || /^[0-9A-Za-z]*[1-9A-Za-z]$/.test(k);
      if (!valid(c.lower) || !valid(c.upper) || (c.lower && c.upper && c.lower >= c.upper))
        continue;
      if (c.lower !== null) expect(c.key! > c.lower).toBe(true);
      if (c.upper !== null) expect(c.key! < c.upper).toBe(true);
    }
  });
  it('sequence', () => {
    for (const c of fixture.sequence) expect(sequence(c.after, c.count)).toEqual(c.keys);
  });
  it('spread', () => {
    for (const c of fixture.spread) {
      expect(spread(c.count)).toEqual(c.keys);
      expect([...c.keys!].sort()).toEqual(c.keys);
    }
  });
});

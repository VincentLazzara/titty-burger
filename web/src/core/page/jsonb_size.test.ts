// vitest:jsonb_size (WP-10.16 review): the client measures `block_props` as the server does,
// octet_length(block_props::text) (0024), not as JSON.stringify writes it. The golden pairs were
// printed by the local Postgres (tools/fixtures/jsonb-text-cases.json); pgtap:page_props_size
// checks the same pairs against the database, so both sides agree on them.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jsonbBytes, jsonbText } from './jsonb';

interface Case {
  name: string;
  json: string;
  text: string;
  bytes: number;
}

const { cases } = JSON.parse(
  readFileSync(
    new URL('../../../../tools/fixtures/jsonb-text-cases.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

describe('jsonb text form', () => {
  it('has golden cases', () => {
    expect(cases.length).toBeGreaterThan(5);
  });

  for (const c of cases) {
    it(`matches Postgres: ${c.name}`, () => {
      const value: unknown = JSON.parse(c.json);
      // The case is what the client sends.
      expect(JSON.stringify(value)).toBe(c.json);
      expect(jsonbText(value)).toBe(c.text);
      expect(jsonbBytes(value)).toBe(c.bytes);
    });
  }

  it('drops what JSON.stringify drops', () => {
    expect(jsonbText({ a: undefined, b: () => 1, c: [undefined, NaN, Infinity], d: 1 })).toBe(
      '{"c": [null, null, null], "d": 1}',
    );
    expect(jsonbText({ at: new Date(Date.UTC(2026, 10, 7)) })).toBe(
      '{"at": "2026-11-07T00:00:00.000Z"}',
    );
  });

  it('is longer than JSON.stringify for the review example', () => {
    const v = {
      el: {
        points: [
          [1, 2],
          [3, 4],
        ],
      },
    };
    expect(new TextEncoder().encode(JSON.stringify(v)).length).toBe(31);
    expect(jsonbBytes(v)).toBe(36);
  });
});

describe('jsonb size per edit', () => {
  /** A text block's doc of about 128 KB of JSON: many paragraphs of marked text. */
  const bigDoc = () => ({
    doc: {
      type: 'doc',
      content: Array.from({ length: 900 }, (_, i) => ({
        type: 'paragraph',
        content: [
          { type: 'text', text: `Paragraph ${i}: café, 東京, 🙂 and "quotes"\n` },
          { type: 'text', text: 'bold words', marks: [{ type: 'bold' }] },
          {
            type: 'text',
            text: ' — and a link',
            marks: [{ type: 'link', attrs: { href: 'https://example.com/a?b=1,c:2' } }],
          },
        ],
      })),
    },
  });

  /**
   * The fastest of a few runs of each, taken in turn: the least disturbed by other work on the
   * machine, and a busy moment slows both alike (a loaded CI box).
   */
  const fastest = (fns: (() => void)[], runs = 25) => {
    const best = fns.map(() => Infinity);
    for (let i = 0; i < runs; i += 1) {
      fns.forEach((fn, k) => {
        const t = performance.now();
        fn();
        best[k] = Math.min(best[k], performance.now() - t);
      });
    }
    return best;
  };

  it('is measured exactly, whatever the value holds', () => {
    const utf8 = new TextEncoder();
    const values: unknown[] = [
      bigDoc(),
      { n: [1e21, -1.5e-7, 2e-7, 123.456, -0, 0.1, 1e300, 5e-324], b: [true, false, null] },
      { s: 'a:b,c "q" \\ \u0001 \u007f é 🙂 \ud800 x', k: { 'é:': 1, ',': [{}, []] } },
      [undefined, () => 1, 'x', { a: undefined }],
      { at: new Date(Date.UTC(2026, 10, 7)), big: 'e'.repeat(10), e: 'e1e+2' },
      'plain',
      42,
      null,
    ];
    for (const v of values) expect(jsonbBytes(v)).toBe(utf8.encode(jsonbText(v)).length);
  });

  it('costs about what JSON.stringify does, so typing in a big block stays light', () => {
    const value = bigDoc();
    const utf8 = new TextEncoder();
    expect(utf8.encode(JSON.stringify(value)).length).toBeGreaterThan(120_000);
    // Warm both up.
    for (let i = 0; i < 5; i += 1) {
      jsonbBytes(value);
      utf8.encode(JSON.stringify(value));
    }
    const [native, ours] = fastest([
      () => utf8.encode(JSON.stringify(value)),
      () => jsonbBytes(value),
    ]);
    // The whole text form took about 12 times as long.
    expect(ours).toBeLessThan(native * 5 + 0.3);
  });
});

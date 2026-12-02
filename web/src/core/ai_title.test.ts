// vitest:ai_title (WP-10.38, ADR-0019): tools/fixtures/ai-title-cases.json against the web's rule,
// and the library rows that carry the AI name.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { readFixture } from '../test/fixtures';
import { aiNameOf, aiNameOffered, aiNameOn, withAiNames } from './ai_title';

const fixture = readFixture<{
  cases: {
    name: string;
    item: Record<string, unknown>;
    attrs: Record<string, unknown> | null;
    expect: string | null;
    offer: string | null;
  }[];
}>('ai-title-cases.json');

const row = (id: string, r: Record<string, unknown> | null): Row | null =>
  r ? ({ id, ...r } as Row) : null;

describe('ai-title-cases.json', () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const item = row('i1', c.item)!;
      const attrs = row('i1', c.attrs);
      expect(aiNameOf(item, attrs)?.title ?? null).toBe(c.expect);
      expect(aiNameOffered(item, attrs)).toBe(c.offer);
    });
  }
});

describe('withAiNames', () => {
  const hex = 'caf2421abbea00f89e0eba367fd0caf2421abbea00f89e0eba367fd0caf24210.jpg';
  const items: Row[] = [
    { id: 'a', type: 'image', title: hex },
    { id: 'b', type: 'note', title: 'Groceries' },
  ];
  const attrs: Row[] = [
    {
      id: 'a',
      ai_title: 'Ink Poem',
      ai_basis: hex,
      ai_facts: { dimensions: '21.5 x 9 in', details: ['Signed'] },
      ai_model: 'claude-haiku-5-5',
    },
  ];

  it('shows the AI title and keeps the original on the row', () => {
    const out = withAiNames(items, attrs);
    expect(out[0].title).toBe('Ink Poem');
    expect(aiNameOn(out[0])).toEqual({
      title: 'Ink Poem',
      original: hex,
      facts: { dimensions: '21.5 x 9 in', details: ['Signed'] },
      model: 'claude-haiku-5-5',
      namedAt: null,
    });
    expect(out[1]).toBe(items[1]);
    expect(aiNameOn(out[1])).toBeNull();
  });

  it('gives back the same array when nothing has an AI name', () => {
    expect(withAiNames(items, [])).toBe(items);
    expect(withAiNames(items, undefined)).toBe(items);
    const typed = [{ ...items[0], title: 'My poem' }];
    expect(withAiNames(typed, attrs)).toBe(typed);
  });
});

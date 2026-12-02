// vitest:smart_summary (the design review, SR 26, 30, 31): a smart space's rule in the editor's
// own words, for the page's Smart pill and the editor's "Suggested:" line. And the editor's Kind
// picker: one picker over the stored kind and type conditions, read and written without changing
// what the rule means.
import { describe, expect, it } from 'vitest';
import {
  addableFields,
  fromEditor,
  PICK_TYPES,
  toEditor,
  validRule,
  type Condition,
} from '@/core/smart_rule';
import { orList, ruleSummary } from './smart_summary';

const names = (id: string) => (id === '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' ? 'Kitchen' : null);

describe('ruleSummary', () => {
  it('uses the editor’s labels, joined by a middle dot', () => {
    expect(
      ruleSummary(
        {
          v: 1,
          match: 'all',
          when: [
            { field: 'type', in: ['image', 'snip'] },
            { field: 'saved', days: 7 },
          ],
        },
        names,
      ),
    ).toBe('Image or Snip · Saved in the last 7 days');
  });

  it('says every field, negated or not', () => {
    const when: Condition[] = [
      { field: 'kind', in: ['article', 'recipe', 'movie'] },
      { field: 'kind', in: ['music'], not: true },
      { field: 'tag', in: ['brass'] },
      { field: 'tag', in: ['old'], not: true },
      { field: 'site', in: ['nytimes.com'] },
      { field: 'site', in: ['x.com'], not: true },
      { field: 'text', has: ' lamp ' },
      { field: 'collection', in: ['0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'] },
    ];
    expect(ruleSummary({ v: 1, match: 'all', when }, names).split(' · ')).toEqual([
      'Article, Recipe or Film',
      'Not Music',
      'Tagged brass',
      'Not tagged old',
      'From nytimes.com',
      'Not from x.com',
      'With “lamp”',
      'In Kitchen',
    ]);
    expect(
      ruleSummary(
        {
          v: 1,
          match: 'all',
          when: [
            { field: 'saved', days: 1, not: true },
            { field: 'read', is: false },
            { field: 'read', is: false, not: true },
            { field: 'collection', in: ['0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c'], not: true },
          ],
        },
        names,
      ),
    ).toBe('Saved over a day ago · Not read yet · Read · Not in A deleted collection');
  });

  it('says "Any of" when one condition is enough', () => {
    expect(
      ruleSummary(
        {
          v: 1,
          match: 'any',
          when: [
            { field: 'kind', in: ['article'] },
            { field: 'type', in: ['image'] },
          ],
        },
        names,
      ),
    ).toBe('Any of: Article · Image');
    expect(
      ruleSummary({ v: 1, match: 'any', when: [{ field: 'kind', in: ['article'] }] }, names),
    ).toBe('Article');
  });

  it('lists with commas and a last "or"', () => {
    expect(orList([])).toBe('');
    expect(orList(['A'])).toBe('A');
    expect(orList(['A', 'B'])).toBe('A or B');
    expect(orList(['A', 'B', 'C'])).toBe('A, B or C');
  });
});

describe('the Kind picker', () => {
  it('offers as saved-as only the types that are not also a kind', () => {
    expect(PICK_TYPES).toEqual([
      'image',
      'snip',
      'bookmark',
      'link',
      'note',
      'text',
      'file',
      'auction',
    ]);
  });

  it('shows a kind and a type condition with the same "is not" as one picker, and writes them back', () => {
    const when: Condition[] = [
      { field: 'kind', in: ['article'] },
      { field: 'saved', days: 7 },
      { field: 'type', in: ['bookmark'] },
    ];
    const editor = toEditor(when);
    expect(editor).toEqual([
      { field: 'pick', kinds: ['article'], types: ['bookmark'] },
      { field: 'saved', days: 7 },
    ]);
    expect(fromEditor(editor)).toEqual([
      { field: 'kind', in: ['article'] },
      { field: 'type', in: ['bookmark'] },
      { field: 'saved', days: 7 },
    ]);
  });

  it('keeps conditions with a different "is not" apart, and a stored type article as a type', () => {
    const when: Condition[] = [
      { field: 'kind', in: ['recipe'] },
      { field: 'type', in: ['article', 'image'], not: true },
    ];
    const editor = toEditor(when);
    expect(editor).toEqual([
      { field: 'pick', kinds: ['recipe'], types: [] },
      { field: 'pick', not: true, kinds: [], types: ['article', 'image'] },
    ]);
    expect(fromEditor(editor)).toEqual(when);
  });

  it('reads a negated read condition as its other value', () => {
    expect(toEditor([{ field: 'read', is: true, not: true }])).toEqual([
      { field: 'read', is: false },
    ]);
  });

  it('writes an empty picker as an empty kind condition, which is no rule yet', () => {
    const when = fromEditor([{ field: 'pick', kinds: [], types: [] }]);
    expect(when).toEqual([{ field: 'kind', in: [] }]);
    expect(validRule({ v: 1, match: 'all', when })).toBe(false);
  });

  it('offers Read and Saved recently once', () => {
    expect(addableFields([])).toEqual([
      'kind',
      'tag',
      'site',
      'text',
      'saved',
      'read',
      'collection',
    ]);
    expect(
      addableFields([
        { field: 'read', is: false },
        { field: 'saved', days: 3 },
        { field: 'pick', kinds: ['article'], types: [] },
      ]),
    ).toEqual(['kind', 'tag', 'site', 'text', 'collection']);
  });
});

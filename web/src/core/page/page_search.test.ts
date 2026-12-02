// vitest:page_search (audit AU-7): ⌘K finds lines written on collection pages. "Pantry Closet", a
// to-do in the To Do tab of Organization's page, is found by its words and their prefixes, with
// its page and tab; deleted lines, lines under a deleted tab and lines of a deleted collection are
// not; a search within a collection finds only that page's lines; and it stays fast on a large
// page set (the real library has 105 blocks; this builds 5 000).
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { inlineText, PageTextIndex } from './page_search';

const doc = (...parts: string[]) => ({
  type: 'paragraph',
  content: parts.map((p) => (p === '\n' ? { type: 'hardBreak' } : { type: 'text', text: p })),
});

let n = 0;
function block(over: Partial<Row> & { text?: string; style?: string; checked?: boolean }): Row {
  const { text, style, checked, ...rest } = over;
  n += 1;
  return {
    id: `b${n}`,
    kind: 'text',
    collection_id: 'org',
    parent_id: null,
    sort_key: `k${String(n).padStart(5, '0')}`,
    deleted_at: null,
    block_props: {
      ...(text !== undefined ? { doc: doc(text) } : {}),
      ...(style ? { style } : {}),
      ...(checked !== undefined ? { checked } : {}),
    },
    ...rest,
  } as Row;
}

const live = (id: string) => id !== 'gone';

describe('page text search', () => {
  const tab = block({ id: 'todo-tab', kind: 'tab', block_props: { name: 'To Do' } });
  const pantry = block({ parent_id: 'todo-tab', text: 'Pantry Closet', style: 'todo' });
  const rows = [
    block({ id: 'org-page', kind: 'page' }),
    tab,
    pantry,
    block({ parent_id: 'todo-tab', text: 'Label the bins', style: 'todo', checked: true }),
    block({ text: 'Closet ideas', style: 'heading' }),
    block({ text: 'Old pantry note', deleted_at: '2026-11-28T00:00:00Z' }),
    block({ id: 'dead-tab', kind: 'tab', deleted_at: '2026-11-28T00:00:00Z' }),
    block({ parent_id: 'dead-tab', text: 'Pantry shelf under a deleted tab' }),
    block({ collection_id: 'gone', text: 'Pantry in a deleted collection' }),
    block({ collection_id: 'kitchen', text: 'Pantry restock list', style: 'bullet' }),
    // As stored by older builds: the props as a JSON string.
    {
      ...block({ collection_id: 'kitchen' }),
      block_props: JSON.stringify({ doc: doc('Spice', '\n', 'drawer') }),
    } as Row,
  ];
  const index = new PageTextIndex(rows, live);

  it('finds a to-do by its words and their prefixes, with its page and tab', () => {
    for (const q of ['Pantry Closet', 'pantry closet', 'pant clos', 'closet pantry']) {
      const hits = index.search(q);
      expect(hits.map((h) => h.blockId)).toEqual([pantry.id]);
      expect(hits[0]).toMatchObject({
        collectionId: 'org',
        tabId: 'todo-tab',
        line: 'Pantry Closet',
        style: 'todo',
        checked: false,
      });
    }
  });

  it('leaves out deleted lines, deleted tabs, deleted collections and other kinds', () => {
    const lines = index.search('pantry').map((h) => h.line);
    expect(lines).toEqual(['Pantry restock list', 'Pantry Closet']);
    expect(index.search('to do')).toEqual([]);
  });

  it('searches within one collection’s page', () => {
    expect(index.search('pantry', { collectionId: 'kitchen' }).map((h) => h.line)).toEqual([
      'Pantry restock list',
    ]);
    expect(index.search('closet', { collectionId: 'org' }).map((h) => h.line)).toEqual([
      'Closet ideas',
      'Pantry Closet',
    ]);
  });

  it('reads the inline document: text nodes, hard breaks as spaces, string props', () => {
    expect(inlineText(doc('Spice', '\n', 'drawer'))).toBe('Spice drawer');
    expect(inlineText(null)).toBe('');
    expect(index.search('spice drawer').map((h) => h.line)).toEqual(['Spice drawer']);
    expect(index.search('')).toEqual([]);
  });

  it('lists lines in the order they show: pages by rank, body, tabs by their keys, lines', () => {
    const t1 = block({ id: 'tab-b', kind: 'tab', collection_id: 'p', sort_key: 'm' });
    const t2 = block({ id: 'tab-a', kind: 'tab', collection_id: 'p', sort_key: 'c' });
    const set = [
      t1,
      t2,
      block({ collection_id: 'p', parent_id: 'tab-b', sort_key: 'a', text: 'shelf in tab m' }),
      block({ collection_id: 'p', parent_id: 'tab-a', sort_key: 'z', text: 'shelf in tab c' }),
      block({ collection_id: 'p', sort_key: 'q', text: 'shelf in the body' }),
      block({ collection_id: 'q', sort_key: 'a', text: 'shelf on page q' }),
      // Shown on every tab: one line, under its own tab.
      block({
        collection_id: 'p',
        parent_id: 'tab-a',
        sort_key: 'b',
        text: 'shelf frozen',
        block_props: { doc: doc('shelf frozen'), frozen: true },
      } as never),
    ];
    const idx = new PageTextIndex(set, () => true);
    const rank = (id: string) => (id === 'q' ? 0 : 1);
    expect(idx.search('shelf', { rank }).map((h) => h.line)).toEqual([
      'shelf on page q',
      'shelf in the body',
      'shelf frozen',
      'shelf in tab c',
      'shelf in tab m',
    ]);
    expect(idx.search('frozen').map((h) => h.tabId)).toEqual(['tab-a']);
  });

  it('stays fast on a large page set', () => {
    const big: Row[] = [];
    const tabs = 40;
    for (let p = 0; p < 50; p++)
      for (let i = 0; i < 100; i++)
        big.push(
          block({
            collection_id: `c${p}`,
            parent_id: i % 3 === 0 ? `c${p}-tab${i % tabs}` : null,
            text: `Line ${i} of page ${p}: storage bins, labels and a shelf for the hallway closet`,
            style: i % 4 === 0 ? 'todo' : 'body',
          }),
        );
    big.push(block({ collection_id: 'c7', text: 'Pantry Closet', style: 'todo' }));
    const t0 = performance.now();
    const idx = new PageTextIndex(big, () => true);
    const built = performance.now() - t0;
    const t1 = performance.now();
    let found = 0;
    for (let r = 0; r < 20; r++) found = idx.search('pantry clos').length;
    const perSearch = (performance.now() - t1) / 20;
    console.info(
      `page_search: ${idx.size} lines, built in ${built.toFixed(1)} ms, ${perSearch.toFixed(2)} ms a search`,
    );
    expect(found).toBe(1);
    expect(idx.size).toBe(5001);
    // Generous bounds for a loaded CI machine; the measured numbers are in the log line.
    expect(built).toBeLessThan(500);
    expect(perSearch).toBeLessThan(50);
  });
});

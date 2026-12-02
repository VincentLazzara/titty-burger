// vitest:read_later (WP-10.55; the user, 2026-11-13: "read later and mark as read"). A reading item
// is an article (an article item, or a saved page whose source_kind is article) or an item with a
// live reading_content row (a bookmark made readable); read_at says
// it is read. Read later lists the unread ones, newest first, and has its route, title, Display key,
// header and sidebar count. "Make readable" is offered only on a live bookmark (or an article
// without its row) with a web address, no live reading_content row, and the reader switch on.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { sidebarCounts } from '@/ui/library/counts';
import { documentTitle, formatRoute, parseRoute, viewKey } from '@/ui/route';
import type { Calendar } from './calendar';
import {
  canMakeReadable,
  isRead,
  isReadingItem,
  minutesFor,
  readerPhase,
  readWrites,
  WORDS_PER_MINUTE,
} from './reading';
import { LibraryIndex } from './scope';

const cal: Calendar = { timeZone: 'UTC', firstWeekday: 2 };
const NOW = Date.parse('2026-11-13T12:00:00Z');

const item = (id: string, fields: Partial<Row> = {}): Row =>
  ({
    id,
    type: 'bookmark',
    title: id,
    source_url: `https://example.com/${id}`,
    created_at: '2026-11-01T00:00:00Z',
    deleted_at: null,
    ...fields,
  }) as Row;

const reading = (id: string, state = 'available', fields: Partial<Row> = {}): Row =>
  ({ id, state, deleted_at: null, ...fields }) as Row;

function library(items: Row[], rows: Row[] = []) {
  return new LibraryIndex({
    items,
    collections: [],
    item_collections: [],
    item_tags: [],
    reading_content: rows,
  });
}

describe('reading items', () => {
  const index = library(
    [item('a', { type: 'article' }), item('b'), item('c'), item('v', { type: 'video' })],
    [reading('b', 'preparing'), reading('c', 'available', { deleted_at: '2026-11-02T00:00:00Z' })],
  );

  it('are articles and items with a live reading_content row; not videos or plain bookmarks', () => {
    expect(isReadingItem(index.byId.get('a')!, index)).toBe(true);
    expect(isReadingItem(index.byId.get('b')!, index)).toBe(true);
    expect(isReadingItem(index.byId.get('c')!, index)).toBe(false);
    expect(isReadingItem(index.byId.get('v')!, index)).toBe(false);
    // Without an index only the type counts.
    expect(isReadingItem(item('x', { type: 'article' }), null)).toBe(true);
    expect(isReadingItem(item('x'), undefined)).toBe(false);
  });

  it('include a saved page that says it is an article (review finding 1)', () => {
    // Web and extension capture save a page as a bookmark; its page facts say it is an article.
    const page = item('p', { source_kind: 'article', source_kind_by: 'page' });
    const lib = library([page, item('r', { source_kind: 'recipe' })]);
    expect(isReadingItem(page, lib)).toBe(true);
    expect(isReadingItem(page, null)).toBe(true);
    expect(isReadingItem(lib.byId.get('r')!, lib)).toBe(false);
    expect(lib.query({ kind: 'later' }, {}, NOW, cal).map((i) => i.id)).toEqual(['p']);
    expect(sidebarCounts(lib, NOW, cal).later).toBe(1);
    const read = library([{ ...page, read_at: '2026-11-13T10:00:00Z' }]);
    expect(read.query({ kind: 'later' }, {}, NOW, cal)).toEqual([]);
  });

  it('are read once read_at is set', () => {
    expect(isRead(item('x', { read_at: '2026-11-13T10:00:00Z' }))).toBe(true);
    expect(isRead(item('x', { read_at: null }))).toBe(false);
    expect(isRead(item('x'))).toBe(false);
    expect(isRead(item('x', { read_at: '' }))).toBe(false);
  });

  it('read the reading_content state, and none for a missing or deleted row', () => {
    expect(readerPhase(reading('x', 'link_saved'))).toBe('link_saved');
    expect(readerPhase(reading('x', 'unsupported'))).toBe('unsupported');
    expect(readerPhase(reading('x', 'available', { deleted_at: '2026-11-02T00:00:00Z' }))).toBe(
      null,
    );
    expect(readerPhase(reading('x', 'mystery'))).toBe(null);
    expect(readerPhase(undefined)).toBe(null);
  });

  it('take a minute per 230 words, at least one', () => {
    expect(WORDS_PER_MINUTE).toBe(230);
    expect(minutesFor(2070)).toBe(9);
    expect(minutesFor(40)).toBe(1);
    expect(minutesFor(0)).toBe(null);
    expect(minutesFor('900')).toBe(null);
    expect(minutesFor(null)).toBe(null);
  });

  it('are marked read at one time, and unread with null', () => {
    const now = new Date('2026-11-13T12:00:00Z');
    expect(readWrites(['a', 'b'], true, now)).toEqual({
      a: '2026-11-13T12:00:00.000Z',
      b: '2026-11-13T12:00:00.000Z',
    });
    expect(readWrites(['a'], false, now)).toEqual({ a: null });
  });
});

describe('Make readable', () => {
  const index = library(
    [item('b'), item('r'), item('gone')],
    [reading('r', 'failed'), reading('gone', 'available', { deleted_at: '2026-11-02T00:00:00Z' })],
  );

  it('is offered on a bookmark with a web address and no live reading row', () => {
    expect(canMakeReadable(index.byId.get('b')!, index, true)).toBe(true);
    // A deleted reading row is no row.
    expect(canMakeReadable(index.byId.get('gone')!, index, true)).toBe(true);
    // An article that has no row yet may ask too.
    expect(canMakeReadable(item('a', { type: 'article' }), index, true)).toBe(true);
  });

  it('is not offered with the reader switch off, a row, no web address, or another type', () => {
    expect(canMakeReadable(index.byId.get('b')!, index, false)).toBe(false);
    expect(canMakeReadable(index.byId.get('r')!, index, true)).toBe(false);
    expect(canMakeReadable(item('f', { source_url: 'file:///x.html' }), index, true)).toBe(false);
    expect(canMakeReadable(item('n', { source_url: null }), index, true)).toBe(false);
    expect(canMakeReadable(item('l', { type: 'link' }), index, true)).toBe(false);
    expect(canMakeReadable(item('i', { type: 'image' }), index, true)).toBe(false);
    expect(canMakeReadable(item('t', { deleted_at: '2026-11-02T00:00:00Z' }), index, true)).toBe(
      false,
    );
  });
});

describe('Read later', () => {
  const items = [
    item('old', { type: 'article', created_at: '2026-10-01T00:00:00Z' }),
    item('new', { type: 'article', created_at: '2026-11-10T00:00:00Z' }),
    item('done', { type: 'article', read_at: '2026-11-12T00:00:00Z' }),
    item('made', { created_at: '2026-11-05T00:00:00Z' }),
    item('plain'),
    item('film', { type: 'video' }),
    item('trashed', { type: 'article', deleted_at: '2026-11-11T00:00:00Z' }),
  ];
  const index = library(items, [reading('made', 'preparing')]);

  it('lists the unread reading items, newest first', () => {
    const shown = index.query({ kind: 'later' }, {}, NOW, cal).map((i) => i.id);
    expect(shown).toEqual(['new', 'made', 'old']);
  });

  it('lets an item go once it is marked read', () => {
    const after = library(
      items.map((i) => (i.id === 'new' ? { ...i, read_at: '2026-11-13T12:00:00Z' } : i)),
      [reading('made', 'preparing')],
    );
    expect(after.query({ kind: 'later' }, {}, NOW, cal).map((i) => i.id)).toEqual(['made', 'old']);
  });

  it('has its own address, title and Display settings, and a sidebar count', () => {
    const route = parseRoute('#/later');
    expect(route.scope).toEqual({ kind: 'later' });
    expect(formatRoute(route)).toBe('#/later');
    expect(formatRoute({ ...route, item: 'new' })).toBe('#/later?item=new');
    expect(viewKey(route)).toBe('later');
    expect(documentTitle(route, { collection: () => null })).toBe('Read later · Saver');
    expect(sidebarCounts(index, NOW, cal).later).toBe(3);
  });

  it('shows the read ones on its Read side, at their own address (the design review, SR 10)', () => {
    expect(index.query({ kind: 'later', read: true }, {}, NOW, cal).map((i) => i.id)).toEqual([
      'done',
    ]);
    const route = parseRoute('#/later/read');
    expect(route.scope).toEqual({ kind: 'later', read: true });
    expect(formatRoute(route)).toBe('#/later/read');
    expect(formatRoute({ ...route, item: 'done' })).toBe('#/later/read?item=done');
    expect(viewKey(route)).toBe('later');
    expect(documentTitle(route, { collection: () => null })).toBe('Read later · Saver');
    // Anything else after #/later is the unread list.
    expect(parseRoute('#/later/other').scope).toEqual({ kind: 'later' });
  });
});

// vitest:library_pages (WP-10.9, WP-10.21): All collections and Serendipity (now Home sorted
// Random) keep their addresses, the Random hand is the same for the same seed and keeps its order
// when an item leaves, the grid picks the column count nearest the card size, a card's caption
// follows what it says, an idea names its source wherever it shows, and a collection's members are
// found once for both the sidebar and All collections.
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it } from 'vitest';
import { LibraryIndex } from '@/core/scope';
import { formatRoute, parseRoute, routePath } from '@/ui/route';
import { CAPTION, captionFor } from './Card';
import { collectionMembers, sidebarCounts } from './counts';
import { fileExtension, sourceLine } from './format';
import { masonry } from './layout';
import { hand } from './shuffle';

const row = (fields: Record<string, unknown>) => ({ id: 'x', ...fields }) as unknown as Row;

describe('library pages', () => {
  it('reads and writes the page addresses, with an open item', () => {
    const coll = parseRoute('#/collections');
    expect(coll.page).toBe('collections');
    expect(coll.scope).toEqual({ kind: 'all' });
    expect(routePath(coll)).toBe('#/collections');
    // Serendipity is Home sorted Random for the visit now (R-04), at its old address.
    const shuffle = parseRoute('#/serendipity?item=abc');
    expect(shuffle.page).toBe('home');
    expect(shuffle.home?.sort).toBe('random');
    expect(shuffle.item).toBe('abc');
    expect(formatRoute(shuffle)).toBe('#/serendipity?item=abc');
    expect(parseRoute('#/c/k1').page).toBeUndefined();
    expect(routePath(parseRoute('#/c/k1'))).toBe('#/c/k1');
  });

  it('deals the same hand for the same seed, from every item', () => {
    const list = Array.from({ length: 40 }, (_, i) => ({ id: `i${i}` }));
    const a = hand(list, 20391, 40);
    expect(hand(list, 20391, 40)).toEqual(a);
    expect(hand(list, 20392, 40)).not.toEqual(a);
    expect(a.map((x) => x.id).sort()).toEqual(list.map((x) => x.id).sort());
    expect(list[0].id).toBe('i0');
    expect(hand(list, 20391, 10)).toEqual(a.slice(0, 10));
  });

  it('keeps the rest of the hand in place when one item leaves', () => {
    const list = Array.from({ length: 200 }, (_, i) => ({ id: `i${i}` }));
    const before = hand(list, 7, 60);
    const gone = before[5];
    const after = hand(
      list.filter((x) => x !== gone),
      7,
      60,
    );
    expect(after.slice(0, 59)).toEqual(before.filter((x) => x !== gone));
    expect(after).toHaveLength(60);
  });

  it('picks the column count that brings cards nearest the target width', () => {
    const at = (width: number, target: number) => masonry(0, () => 0, width, target, 18).columns;
    expect(at(1108, 300)).toBe(4);
    expect(at(1108, 520)).toBe(2);
    expect(at(358, 160)).toBe(2);
    expect(at(120, 300)).toBe(1);
  });

  it('captions a card only with what it has to say', () => {
    expect(captionFor(row({ type: 'image', title: 'Lamp' }))).toBe('one');
    expect(captionFor(row({ type: 'image', title: null }))).toBe('none');
    expect(captionFor(row({ type: 'text', source_title: 'Notes' }))).toBe('one');
    // A note's title is its heading inside the paper (WP-10.13), not a caption under it.
    expect(captionFor(row({ type: 'note', title: 'List', body_md: 'a' }))).toBe('none');
    expect(captionFor(row({ type: 'note', title: 'List', body_md: null }))).toBe('none');
    expect(captionFor(row({ type: 'product' }))).toBe('two');
    expect(captionFor(row({ type: 'bookmark', title: 'Map' }))).toBe('none');
    expect(CAPTION.two).toBeGreaterThan(CAPTION.one);
  });

  it('names an idea by its source title, else the site it came from', () => {
    expect(sourceLine(row({ source_title: 'Notes', source_domain: 'a.com' }))).toBe('Notes');
    expect(sourceLine(row({ source_domain: 'a.com' }))).toBe('a.com');
    expect(sourceLine(row({ source_url: 'https://www.example.com/x' }))).toBe('example.com');
    expect(sourceLine(row({}))).toBeNull();
  });

  it('badges a file by its type, not by a dot in its title (review 2026-11-08)', () => {
    expect(fileExtension('Budget v1.2', 'application/pdf')).toBe('PDF');
    expect(fileExtension('Q3 report.final', 'application/pdf')).toBe('PDF');
    expect(fileExtension('Notes', 'text/plain')).toBe('TXT');
    expect(
      fileExtension(
        'Deck.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ),
    ).toBe('PPTX');
    // Without a type that says, the name's extension; never a version number or "STREAM".
    expect(fileExtension('Archive.7z', 'application/octet-stream')).toBe('7Z');
    expect(fileExtension('Budget v1.2', 'application/octet-stream')).toBeNull();
    expect(fileExtension('Budget v1.2', null)).toBeNull();
    expect(fileExtension('song.flac', undefined)).toBe('FLAC');
    expect(fileExtension('Logo', 'image/svg+xml')).toBe('SVG');
    expect(fileExtension('notes.md', 'text/plain')).toBe('MD');
  });

  it("finds each collection's members once for the sidebar and All collections", () => {
    const cal = { timeZone: 'UTC', firstWeekday: 1 };
    const home = { id: uuid7(), name: 'Home', parent_id: null, sort_key: 'm', deleted_at: null };
    const lamp = { id: uuid7(), type: 'image', created_at: '2026-10-20T10:00:00Z' };
    const index = new LibraryIndex({
      items: [lamp] as Row[],
      collections: [home] as Row[],
      item_collections: [
        { id: uuid7(), item_id: lamp.id, collection_id: home.id, deleted_at: null },
      ] as Row[],
      item_tags: [],
      reading_content: [],
    });
    const members = collectionMembers(index, cal);
    expect(collectionMembers(index, cal)).toBe(members);
    expect(members.get(home.id)?.map((i) => i.id)).toEqual([lamp.id]);
    expect(sidebarCounts(index, Date.now(), cal).collections.get(home.id)).toBe(1);
  });
});

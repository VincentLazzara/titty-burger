// vitest:library_view (WP-10.4): the sidebar's counts, the card each type gets, listing values
// with their freshness, and the cost of filtering a large library (budget: 20,000 items in 100 ms).
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it } from 'vitest';
import { resolveSearch } from '@/core/chips';
import { LibraryIndex, type LibraryRows } from '@/core/scope';
import { searchItems } from '@/core/search';
import { faceLayout, NOTEPAD, PLACARD, PLACARD_CAPTION, pictureOf } from '@/ui/faces';
import { CARD_BAR, captionFor, cardHeight, cardKind } from './Card';
import { cardAsset, fullAsset, previewAsset, siteIcon } from './media';
import { libraryBody } from './body';
import { sidebarCounts } from './counts';
import { collectionCover } from './cover';
import { listingValues } from './listing';

const cal = { timeZone: 'UTC', firstWeekday: 1 };
const NOW = Date.parse('2026-10-28T12:00:00Z');

function item(type: string, fields: Partial<Row> = {}): Row {
  return {
    id: uuid7(),
    type,
    title: `${type} item`,
    created_at: '2026-10-20T10:00:00Z',
    deleted_at: null,
    purged_at: null,
    favorite: false,
    archived: false,
    ...fields,
  } as Row;
}

function library(items: Row[], extra: Partial<LibraryRows> = {}): LibraryIndex {
  return new LibraryIndex({
    items,
    collections: [],
    item_collections: [],
    item_tags: [],
    reading_content: [],
    ...extra,
  });
}

describe('sidebar counts', () => {
  it('counts each scope as its view shows it', () => {
    const home = { id: uuid7(), name: 'Home', parent_id: null, sort_key: 'm', deleted_at: null };
    const kitchen = { ...home, id: uuid7(), name: 'Kitchen', parent_id: home.id };
    const lamp = item('image', { favorite: true });
    const chair = item('image');
    const note = item('note');
    const idea = item('text', { archived: true });
    const article = item('bookmark');
    const gone = item('link', { deleted_at: '2026-10-27T00:00:00Z' });
    const purged = item('link', { purged_at: '2026-10-27T00:00:00Z' });
    const index = library([lamp, chair, note, idea, article, gone, purged], {
      collections: [home, kitchen] as Row[],
      item_collections: [
        { id: uuid7(), item_id: chair.id, collection_id: kitchen.id, deleted_at: null },
      ] as Row[],
      reading_content: [{ id: article.id, state: 'available', deleted_at: null }] as Row[],
    });

    const counts = sidebarCounts(index, NOW, cal);

    expect(counts.all).toBe(5);
    expect(counts.inbox).toBe(3); // not archived, in no collection
    expect(counts.favorites).toBe(1);
    expect(counts.trash).toBe(1);
    expect(counts.categories.images).toBe(2);
    expect(counts.categories.quickNotes).toBe(1);
    expect(counts.categories.ideas).toBe(1);
    expect(counts.categories.bookmarks).toBe(1);
    expect(counts.categories.reading).toBe(1); // a readable bookmark counts as Reading
    expect(counts.categories.links).toBe(0);
    expect(counts.collections.get(home.id)).toBe(1); // a subcollection's items count in its parent
    expect(counts.collections.get(kitchen.id)).toBe(1);
  });
});

describe('cards', () => {
  it('gives each type its card', () => {
    const kinds = Object.fromEntries(
      [
        'image',
        'snip',
        'note',
        'text',
        'product',
        'auction',
        'file',
        'link',
        'bookmark',
        'article',
        'video',
      ].map((type) => [type, cardKind(item(type))]),
    );
    expect(kinds).toEqual({
      image: 'image',
      snip: 'image',
      note: 'paper',
      text: 'paper',
      product: 'listing',
      auction: 'listing',
      file: 'file',
      link: 'link',
      bookmark: 'link',
      article: 'link',
      video: 'link',
    });
  });

  it('carries its words inside the card, and follows the image shape (WP-10.22)', () => {
    const tall = [
      { id: 'a', role: 'thumbnail', width: 600, height: 1200, state: 'uploaded' },
    ] as Row[];
    // A picture is as tall as its shape: its title lies in the glass strip over it.
    expect(cardHeight(item('image'), tall, 300)).toBe(600);
    expect(cardHeight(item('image', { title: null }), tall, 300)).toBe(600);
    // A file is a placard of its name, with the bar's room at its foot.
    const file = faceLayout(item('file'), undefined, 300);
    expect(file.face).toBe('placard');
    expect(cardHeight(item('file'), undefined, 300)).toBe(file.height);
    // A page without a picture is a placard of its words, with the bar's room at its foot.
    const P = PLACARD;
    expect(cardHeight(item('link'), undefined, 300, { face: 'placard' })).toBe(
      P.top + P.inventory + P.titleGap + P.title + P.ruleGap + 1 + CARD_BAR.room,
    );
    // A picture: a 16:10 panel, whatever the picture's own shape, over its placard caption.
    const C = PLACARD_CAPTION;
    const caption = (titleLines: number, descLines = 0) =>
      C.pad +
      C.inventory +
      C.titleGap +
      titleLines * C.title +
      (descLines ? 2 * C.ruleGap + 1 + descLines * C.desc : 0) +
      C.pad;
    expect(cardHeight(item('link'), tall, 300, { face: 'placard' })).toBe(188 + caption(1));
    const described = item('bookmark', {
      title: 'A long page title that runs onto a second line in a card of this width',
      source_description: 'What the page says it is about.',
    });
    expect(cardHeight(described, tall, 300, { face: 'placard' })).toBe(188 + caption(2, 1));
    expect(captionFor(described)).toBe('none');
  });

  it('lays out a saved page from its screenshot, else its preview, with its icon apart', () => {
    const asset = (role: string, extra: Partial<Row> = {}) =>
      ({ id: role, role, state: 'uploaded', deleted_at: null, mime: 'image/png', ...extra }) as Row;
    const page = item('bookmark', { source_site_name: 'Bleep', source_url: 'https://bleep.is/x' });
    const all = [asset('icon'), asset('preview'), asset('screenshot')];
    expect(pictureOf(page, all)?.role).toBe('screenshot');
    const placard = { face: 'placard' } as const;
    expect(faceLayout(page, all, 300, placard)).toMatchObject({
      caption: 'placard',
      picFit: 'top',
    });
    expect(pictureOf(page, all.slice(0, 2))?.role).toBe('preview');
    // An icon is never the preview; without one the logo stands in, over the placard's words
    // (WP-10.37), and with nothing at all the page is a placard of its words.
    expect(pictureOf(page, [asset('icon')])).toBeNull();
    expect(faceLayout(page, [asset('icon')], 300, placard)).toMatchObject({ caption: 'placard' });
    expect(faceLayout(page, [], 300, placard)).toMatchObject({ pic: 0, caption: null });
    // The site's name, else its host; the note is never the description.
    const bare = item('link', { source_url: 'https://www.example.com/a', body_md: 'my note' });
    const layout = faceLayout(bare, undefined, 300, placard);
    expect(layout.inventory).toMatch(/^example\.com · /);
    expect(layout.desc).toBeNull();
    expect(layout.snippet?.text).toBe('my note');
  });

  it('picks images by role: icons only when nothing else, screenshots first for pages', () => {
    const asset = (role: string) =>
      ({ id: role, role, state: 'uploaded', deleted_at: null, mime: 'image/png' }) as Row;
    const page = item('bookmark');
    expect(cardAsset(page, [asset('icon'), asset('preview')])?.role).toBe('preview');
    expect(cardAsset(page, [asset('icon')])?.role).toBe('icon');
    expect(fullAsset(page, [asset('preview'), asset('screenshot')])?.role).toBe('screenshot');
    expect(siteIcon([asset('preview'), asset('icon')])?.role).toBe('icon');
    expect(previewAsset(page, [asset('icon')])).toBeNull();
    const product = item('product');
    expect(cardAsset(product, [asset('icon'), asset('original')])?.role).toBe('original');
  });

  it('gives a note its title as a heading and fades text that runs past the paper', () => {
    const short = faceLayout(item('note', { title: 'Shopping', body_md: 'Milk' }), undefined, 300);
    expect(short).toMatchObject({
      face: 'notepad',
      heading: 'Shopping',
      headingLines: 1,
      cut: false,
    });
    const titleOnly = item('note', { title: 'Only a title', body_md: null });
    expect(faceLayout(titleOnly, undefined, 300).heading).toBeNull();
    const essay = item('note', { title: 'Essay', body_md: 'word '.repeat(200) });
    const long = faceLayout(essay, undefined, 300);
    expect(long.cut).toBe(true);
    expect(long.height).toBeLessThanOrEqual(450);
    const milk = item('note', { title: 'Essay', body_md: 'Milk' });
    expect(cardHeight(milk, undefined, 300)).toBe(
      NOTEPAD.top + NOTEPAD.header + 2 * NOTEPAD.line + CARD_BAR.room,
    );
  });

  it('shows the user’s corrections over observed values, with when they were seen', () => {
    const lot = item('auction');
    const values = listingValues(lot, undefined, {
      id: lot.id,
      observed_current_bid: 120,
      user_overrides: { current_bid: 150 },
      currency: 'EUR',
      observed_at: '2026-10-27T08:00:00Z',
    } as Row);
    expect(values).toMatchObject({ kind: 'bid', amount: 150, currency: 'EUR' });
    expect(values?.asOf).toBe(Date.parse('2026-10-27T08:00:00Z'));
    expect(listingValues(item('product'))).toBeNull(); // nothing seen yet: no value, not a guess
  });
});

describe('a large library', () => {
  it('filters 20,000 items in under 100 ms', () => {
    const types = ['image', 'link', 'note', 'text', 'product', 'bookmark'];
    const items = Array.from({ length: 20_000 }, (_, i) =>
      item(types[i % types.length], {
        title: `Item ${i} ${i % 7 === 0 ? 'brass lamp' : 'oak chair'}`,
        created_at: new Date(NOW - i * 3_600_000).toISOString(),
        favorite: i % 11 === 0,
      }),
    );
    const index = library(items);
    const resolved = resolveSearch(['images'], 'bra', NOW, cal);

    index.query({ kind: 'all' }, {}, NOW, cal); // warm the word lists, as the first render does
    const started = performance.now();
    const found = searchItems(index, { kind: 'all' }, resolved, NOW, cal);
    const elapsed = performance.now() - started;

    expect(found.length).toBeGreaterThan(0);
    expect(found.every((i) => i.type === 'image' || i.type === 'snip')).toBe(true);
    expect(elapsed).toBeLessThan(100);
  });
});

describe('what the grid area shows', () => {
  const inbox = { kind: 'inbox' } as const;
  it('offers the quick note on All and Inbox even when they are empty', () => {
    expect(
      libraryBody({ scope: inbox, ready: true, count: 0, searching: false, saved: false }),
    ).toEqual({ kind: 'empty', quickNote: true });
    expect(
      libraryBody({
        scope: { kind: 'all' },
        ready: true,
        count: 3,
        searching: false,
        saved: false,
      }),
    ).toEqual({ kind: 'items', quickNote: true });
  });
  it('leaves it out of searches, saved searches, other scopes and the shopping views', () => {
    const base = { ready: true, count: 0, searching: false, saved: false };
    expect(libraryBody({ ...base, scope: inbox, searching: true }).quickNote).toBe(false);
    expect(libraryBody({ ...base, scope: inbox, saved: true }).quickNote).toBe(false);
    expect(libraryBody({ ...base, scope: { kind: 'trash' } }).quickNote).toBe(false);
    expect(libraryBody({ ...base, scope: { kind: 'auctions' } })).toEqual({
      kind: 'auctions',
      quickNote: false,
    });
    expect(libraryBody({ ...base, scope: inbox, ready: false }).kind).toBe('loading');
  });
});

describe('collection cover', () => {
  it('shows the chosen item while it is still in the collection or a subcollection', () => {
    const home = { id: uuid7(), name: 'Home', parent_id: null, sort_key: 'm', deleted_at: null };
    const kitchen = { ...home, id: uuid7(), name: 'Kitchen', parent_id: home.id };
    const lamp = item('image');
    const gone = item('image', { deleted_at: '2026-10-27T00:00:00Z' });
    const elsewhere = item('image');
    const member = (i: Row, c: string) => ({
      id: uuid7(),
      item_id: i.id,
      collection_id: c,
      deleted_at: null,
    });
    const index = library([lamp, gone, elsewhere], {
      collections: [home, kitchen] as Row[],
      item_collections: [member(lamp, kitchen.id), member(gone, home.id)] as Row[],
    });
    const thumb = { id: uuid7(), role: 'thumbnail', state: 'uploaded', deleted_at: null } as Row;
    const assets = new Map([[lamp.id, [thumb]]]);

    expect(collectionCover(index, assets, home.id, lamp.id)?.id).toBe(thumb.id);
    expect(collectionCover(index, assets, home.id, gone.id)).toBeNull();
    expect(collectionCover(index, assets, home.id, elsewhere.id)).toBeNull();
    expect(collectionCover(index, assets, home.id, null)).toBeNull();
  });
});

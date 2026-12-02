// @vitest-environment jsdom
// vitest:reader_view (WP-10.55; the user, 2026-11-13: "reader view (no ads, recipes from JSON-LD)"):
// the open item's pane for an article or a bookmark. With its readable copy ready it opens in Read,
// under the header (site · section, title, byline and minutes from word_count), with the recipe
// block as a recipe card, a serif or sans face kept per browser, and Page one press away. A bookmark
// without a copy offers "Make readable" (reader switch on), which writes its reading_content row;
// while the copy is made it says so, and when it could not be made it shows the server's message.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { ALL_ON } from '@/core/ai_features';
import { AppContext, type AppState } from '@/ui/app/context';
import { MediaPane } from './MediaPane';
import { READER_FONTS, READER_SANDBOX } from './reader';

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // No storage: the face starts as serif.
  }
});
afterEach(() => cleanup());

const RECIPE = `<section><h2>Ingredients</h2><ul><li>2 eggs</li></ul><h2>Steps</h2><ol><li>Bake.</li></ol></section><p>Our cake.</p>`;

const html: Row = {
  id: 'h1',
  item_id: 'b1',
  role: 'article_html',
  state: 'uploaded',
  sha256: 'abc',
  bucket: 'b',
  storage_path: 'p',
  mime: 'text/html',
} as Row;

function setup({
  fields = {},
  reading,
  reader = true,
}: {
  fields?: Partial<Row>;
  reading?: Partial<Row> | null;
  reader?: boolean;
} = {}) {
  const item = {
    id: 'b1',
    type: 'bookmark',
    title: 'Lemon cake',
    source_url: 'https://kitchen.example/lemon',
    source_site_name: 'Kitchen',
    source_section: 'Baking',
    source_author: 'Page Author',
    deleted_at: null,
    ...fields,
  } as Row;
  const row = reading ? ({ id: 'b1', deleted_at: null, ...reading } as Row) : null;
  const organize = { makeReadable: vi.fn(() => Promise.resolve()) };
  const notify = vi.fn();
  const cache = {
    text: vi.fn(() => Promise.resolve(RECIPE)),
    blob: vi.fn(() => Promise.reject(new Error('none'))),
    url: vi.fn(() => Promise.reject(new Error('none'))),
  };
  const app = {
    library: {
      assets: new Map([['b1', row?.html_asset_id ? [html] : []]]),
      products: new Map(),
      index: {
        reading: new Map(row ? [['b1', row]] : []),
        readable: new Set(row ? ['b1'] : []),
        transcripts: new Map(),
      },
      ai: { ...ALL_ON, reader },
    },
    organize,
    notify,
    cache,
    prefs: { theme: 'light', preset: 'lighttable', accent: null },
  } as unknown as AppState;
  const tree = (shown: Row) => (
    <AppContext.Provider value={app}>
      <MediaPane item={shown} />
    </AppContext.Provider>
  );
  const view = render(tree(item));
  /** The same item as a later sync gives it: new row objects (and new asset rows), `more` changed. */
  const resync = (more: Partial<Row> = {}) => {
    app.library.assets.set(
      'b1',
      (app.library.assets.get('b1') ?? []).map((a) => ({ ...a })),
    );
    view.rerender(tree({ ...item, ...more }));
  };
  return { organize, notify, cache, resync };
}

const frame = () => document.querySelector<HTMLIFrameElement>('iframe[data-reader-frame]');

describe('reader view', () => {
  it('offers Make readable on a bookmark without a copy, and writes its reading row', async () => {
    const { organize, notify } = setup();
    expect(document.querySelector('[data-pane="link"]')).not.toBeNull();
    const button = screen.getByRole('button', { name: 'Make readable' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(organize.makeReadable).toHaveBeenCalledWith('b1');
    expect(notify).toHaveBeenCalledWith('Making a readable copy');
  });

  it('does not offer it with the reader switch off', () => {
    setup({ reader: false });
    expect(screen.queryByRole('button', { name: 'Make readable' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open site' })).toBeTruthy();
  });

  it('says while the copy is being made', () => {
    for (const state of ['link_saved', 'preparing']) {
      setup({ reading: { state } });
      expect(screen.getByRole('status').textContent).toBe(t('reader.preparing'));
      expect(screen.queryByRole('button', { name: 'Make readable' })).toBeNull();
      cleanup();
    }
  });

  it('shows the server’s message when the copy could not be made', () => {
    setup({
      reading: { state: 'failed', error: 'The site refused. Open it in Firefox and save again.' },
    });
    expect(screen.getByRole('status').textContent).toBe(
      'The site refused. Open it in Firefox and save again.',
    );
    cleanup();
    setup({ reading: { state: 'unsupported', error: null } });
    expect(screen.getByRole('status').textContent).toBe('This page cannot be made readable.');
  });

  it('opens a ready copy in Read, under its header, with the recipe as a card', async () => {
    const { cache } = setup({
      reading: { state: 'available', html_asset_id: 'h1', word_count: 2070, byline: 'Ada Cook' },
    });
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(cache.text).toHaveBeenCalledWith(expect.objectContaining({ mime: 'text/html' }));
    const doc = frame()!.getAttribute('srcdoc')!;
    expect(doc).toContain('<p class="r-kicker">Kitchen · Baking</p>');
    expect(doc).toContain('<h1 class="r-title">Lemon cake</h1>');
    // The byline the reader found wins over the page's author; minutes come from word_count.
    expect(doc).toContain('<p class="r-meta">By Ada Cook · 9 min read</p>');
    expect(doc).toContain('<section class="r-recipe">');
    expect(doc).toContain(READER_FONTS.serif);
    expect(frame()!.getAttribute('sandbox')).toBe(READER_SANDBOX);
    expect(screen.getByRole('radio', { name: 'Read' }).getAttribute('aria-checked')).toBe('true');
  });

  it('switches to the sans face and keeps it, and shows the page one press away', async () => {
    setup({ reading: { state: 'available', html_asset_id: 'h1', word_count: 500 } });
    await waitFor(() => expect(frame()).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Sans' }));
    });
    await waitFor(() =>
      expect(frame()!.getAttribute('srcdoc')).toContain(`font: 19px/1.7 ${READER_FONTS.sans}`),
    );
    expect(localStorage.getItem('saver.reader.font')).toBe('sans');
    // The page's author stands in for a byline the reader did not find.
    expect(frame()!.getAttribute('srcdoc')).toContain('By Page Author · 2 min read');
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Page' }));
    });
    expect(frame()).toBeNull();
    expect(document.querySelector('[data-pane="link"]')).not.toBeNull();
    expect(screen.queryByRole('radio', { name: 'Sans' })).toBeNull();
  });

  it('loads the article once: a sync of the item, its header or the face only rebuild the text (review finding 4)', async () => {
    const { cache, resync } = setup({
      reading: { state: 'available', html_asset_id: 'h1', word_count: 500 },
    });
    await waitFor(() => expect(frame()).not.toBeNull());
    const first = frame()!.getAttribute('srcdoc');
    // Mark as read (or any sync of the row) changes nothing the frame shows.
    await act(async () => resync({ read_at: '2026-11-13T12:00:00Z' }));
    expect(frame()!.getAttribute('srcdoc')).toBe(first);
    // A new title is drawn, without reading the article from the cache again.
    await act(async () => resync({ title: 'Lemon drizzle cake' }));
    await waitFor(() =>
      expect(frame()!.getAttribute('srcdoc')).toContain(
        '<h1 class="r-title">Lemon drizzle cake</h1>',
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Sans' }));
    });
    expect(frame()!.getAttribute('srcdoc')).toContain(READER_FONTS.sans);
    expect(cache.text).toHaveBeenCalledTimes(1);
  });

  it('still opens a ready copy with the reader switch off', async () => {
    setup({ reader: false, reading: { state: 'available', html_asset_id: 'h1' } });
    await waitFor(() => expect(frame()).not.toBeNull());
  });
});

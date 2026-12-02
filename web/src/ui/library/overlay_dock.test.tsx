// @vitest-environment jsdom
// vitest:overlay_dock: the open item's details column (Direction A). A live item shows its action
// row under its title, in the details column and outside the media pane, so it never covers the
// picture or the reader (design review, 2026-11-13); the header keeps only the position and Close,
// so each action is on screen once. The note sheet ("Your note") comes after the actions and
// before the one row of chips; a note that is itself the main pane's notebook has no sheet here.
// The foot is one line, saved from, when and the sync state, with Info, which opens only the
// facts said nowhere else and stays as the user left it. An item in Trash has no action row:
// Restore and Delete now stay in its Trash box. The arrows that page through the items leave the
// row's buttons and its menu alone. The panes and panels are stubbed; their own tests cover them.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Overlay } from './Overlay';
import { UiContext, type UiState } from './ui-state';

const status = vi.hoisted(() => ({
  current: null as null | { sync: string; content: string; available_offline: boolean },
}));

vi.mock('@/data/library', () => ({
  useItemStatus: () => status.current,
  useItemRows: () => null,
}));
vi.mock('@/ui/content/MediaPane', () => ({ MediaPane: () => <div data-pane="stub" /> }));
vi.mock('@/ui/content/ListingPanel', () => ({ ListingPanel: () => null }));
vi.mock('@/ui/content/OpinionPanels', () => ({
  ResearchPanel: () => null,
  RemindersPanel: () => null,
}));
vi.mock('@/ui/notebook/Notebook', () => ({ Notebook: () => <div data-notebook="stub" /> }));
vi.mock('./AiName', () => ({
  AiNameLine: () => null,
  aiFactsText: () => null,
  aiOriginal: () => null,
}));
vi.mock('./organize/NotePass', () => ({ SuggestedCollection: () => null, TidiedNote: () => null }));

beforeEach(() => {
  status.current = null;
  try {
    localStorage.clear();
  } catch {
    // No storage: Info starts closed.
  }
});
afterEach(() => cleanup());

const JPEG = {
  id: 'a1',
  item_id: 'i1',
  role: 'original',
  state: 'uploaded',
  deleted_at: null,
  mime: 'image/jpeg',
  bytes: 292_000,
  sha256: 'abc',
  origin_device_id: 'd1',
} as Row;

function setup(fields: Partial<Row> = {}, more: Row[] = [], assets: Row[] = []) {
  const item = {
    id: 'i1',
    type: 'link',
    title: 'Bleep',
    source_url: 'https://bleep.is/rooms',
    source_domain: 'bleep.is',
    captured_by: 'extension',
    created_at: new Date(Date.now() - 3_600_000).toISOString(),
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    ...fields,
  } as Row;
  const organize = {
    setFavorite: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    updateTags: vi.fn(() => Promise.resolve()),
    updateCollections: vi.fn(() => Promise.resolve()),
  };
  const library = {
    index: {
      byId: new Map([[item.id, item]]),
      collections: [{ id: 'c1', name: 'Kitchen' }],
      memberships: new Map(),
      labels: () => [],
      tagNames: () => [],
      reading: new Map(),
    },
    assets: new Map([[item.id, assets]]),
    devices: new Map([['d1', { id: 'd1', name: 'Studio Mac' }]]),
    products: new Map(),
    rules: [],
    ai: {},
  };
  const account = { write: vi.fn(() => Promise.resolve()) };
  const app = {
    account,
    library,
    organize,
    notify: vi.fn(),
    prefs: { collections: {} },
  } as unknown as AppState;
  const ui = { confirm: vi.fn(() => Promise.resolve(false)) } as unknown as UiState;
  const onMove = vi.fn();
  const view = () => (
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui}>
        <TipProvider>
          <Overlay itemId={item.id} items={[item, ...more]} onClose={() => {}} onMove={onMove} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>
  );
  let rendered = render(view());
  const remount = () => {
    rendered.unmount();
    rendered = render(view());
  };
  return { organize, onMove, remount, account };
}

const details = () => document.querySelector<HTMLElement>('[data-overlay-details]')!;

describe('the overlay’s action row', () => {
  it('holds a live item’s actions, once, under its title, and runs them', async () => {
    const { organize } = setup();
    const row = screen.getByRole('toolbar', { name: 'Item actions' });
    // Not over the media: in the details column, right after the title.
    expect(row.closest('[data-overlay-media]')).toBeNull();
    expect(row.closest('[data-overlay-details]')).not.toBeNull();
    const title = within(details()).getByRole('heading', { name: 'Bleep', level: 2 });
    expect(title.closest('section')!.nextElementSibling!.contains(row)).toBe(true);
    expect(row.getAttribute('data-variant')).toBe('row');
    expect(within(row).getByRole('button', { name: 'Open site' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Favorite' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Favorite' }));
    expect(organize.setFavorite).toHaveBeenCalledWith(true, ['i1']);
    fireEvent.keyDown(within(row).getByRole('button', { name: 'More actions' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    expect(organize.moveToTrash).toHaveBeenCalledWith(['i1']);
  });

  it('keeps the arrows on its buttons and in its menu, so they do not switch the item', async () => {
    const next = { id: 'i2', type: 'link', title: 'Next', deleted_at: null } as Row;
    const { onMove } = setup({}, [next]);
    // On the page, ArrowRight goes to the next item.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(onMove).toHaveBeenCalledWith('i2');
    onMove.mockClear();
    const row = screen.getByRole('toolbar', { name: 'Item actions' });
    const moreButton = within(row).getByRole('button', { name: 'More actions' });
    moreButton.focus();
    fireEvent.keyDown(moreButton, { key: 'ArrowLeft' });
    fireEvent.keyDown(moreButton, { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    const add = within(menu).getByRole('menuitem', { name: 'Add to collection' });
    fireEvent.keyDown(add, { key: 'ArrowRight' });
    const kitchen = await screen.findByRole('menuitem', { name: 'Kitchen' });
    fireEvent.keyDown(kitchen, { key: 'ArrowLeft' });
    expect(onMove).not.toHaveBeenCalled();
  });

  it('leaves the arrows to a video’s player and to an embed (WP-10.60)', () => {
    const next = { id: 'i2', type: 'link', title: 'Next', deleted_at: null } as Row;
    const { onMove } = setup({}, [next]);
    const video = document.createElement('video');
    video.tabIndex = 0;
    const embed = document.createElement('iframe');
    document.body.append(video, embed);
    // The player's controls seek it.
    fireEvent.keyDown(video, { key: 'ArrowRight' });
    fireEvent.keyDown(video, { key: 'ArrowLeft' });
    // Focus in an embed: its keys are its own (a key there may still reach the page).
    embed.focus();
    expect(document.activeElement).toBe(embed);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(onMove).not.toHaveBeenCalled();
    embed.blur();
    video.remove();
    embed.remove();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(onMove).toHaveBeenCalledWith('i2');
  });

  it('is not there for an item in Trash, which keeps Restore and Delete now', () => {
    setup({ deleted_at: new Date().toISOString() });
    expect(screen.queryByRole('toolbar', { name: 'Item actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Favorite' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete now' })).toBeTruthy();
  });
});

describe('the overlay’s head', () => {
  it('says where a page came from on one line: its site, linked, then its author and minutes', () => {
    setup({ type: 'article', source_author: 'Sarah Perez', source_facts: { minutes: 6 } });
    const meta = details().querySelector<HTMLElement>('[data-overlay-meta]')!;
    // The site's mark (its letter, with no icon saved) leads, hidden from the reader.
    expect(meta.textContent).toMatch(/bleep\.is·Sarah Perez·6 min read$/);
    expect(within(meta).getByRole('link').getAttribute('href')).toBe('https://bleep.is/rooms');
  });

  it('says when it was saved when the page names no author, and shows its description', () => {
    setup({ source_description: 'Rooms to rent in Lisbon.' });
    const meta = details().querySelector<HTMLElement>('[data-overlay-meta]')!;
    expect(meta.textContent).toMatch(/bleep\.is·1 hour ago$/);
    expect(details().querySelector('[data-overlay-description]')!.textContent).toBe(
      'Rooms to rent in Lisbon.',
    );
  });

  it('gives a picture with a source page its page on one line', () => {
    setup({ type: 'image', source_title: 'Young N Loving · Teen, Jul 1975' });
    const link = details().querySelector<HTMLAnchorElement>('[data-overlay-source]')!;
    expect(link.textContent).toBe('Young N Loving · Teen, Jul 1975');
    expect(link.href).toBe('https://bleep.is/rooms');
    // A picture's description is not the page's: none here.
    expect(details().querySelector('[data-overlay-description]')).toBeNull();
  });
});

describe('the note sheet', () => {
  it('follows the actions, before the chips, labeled as the user’s own note', () => {
    setup({ type: 'image', source_url: null });
    const sheet = within(details()).getByRole('region', { name: 'Your note' });
    expect(sheet.querySelector('[data-notebook="stub"]')).not.toBeNull();
    const row = screen.getByRole('toolbar', { name: 'Item actions' });
    const chips = within(details()).getByRole('group', { name: 'Tags and collections' });
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(row, sheet)).toBe(true);
    expect(follows(sheet, chips)).toBe(true);
    // It grows to fill the column.
    expect(sheet.className).toContain('flex-1');
  });

  it('is not in the column of a note, whose sheet is the main pane', () => {
    setup({ type: 'note', source_url: null, body_md: 'Groceries' });
    expect(within(details()).queryByRole('region', { name: 'Your note' })).toBeNull();
    expect(within(details()).getByRole('group', { name: 'Tags and collections' })).toBeTruthy();
  });
});

describe('the overlay’s foot', () => {
  it('says where, when and how it is synced on one line', () => {
    status.current = { sync: 'synced', content: 'not_downloaded', available_offline: false };
    setup({}, [], [JPEG]);
    const foot = details().querySelector<HTMLElement>('[data-overlay-footer]')!;
    expect(foot.textContent).toContain('Saved from Firefox (Studio Mac)·1 hour ago·Synced');
    expect(foot.querySelector('[data-sync-state="synced"]')).not.toBeNull();
  });

  it('shows a state that needs the user in the danger color', () => {
    status.current = { sync: 'needs_attention', content: 'missing', available_offline: false };
    setup();
    const state = details().querySelector<HTMLElement>('[data-sync-state="needs_attention"]')!;
    expect(state.textContent).toBe('Needs attention');
    expect(state.className).toContain('text-danger');
  });

  it('opens Info for the facts said nowhere else, and remembers it per browser', () => {
    status.current = { sync: 'synced', content: 'not_downloaded', available_offline: false };
    const { remount } = setup({ type: 'image' }, [], [JPEG]);
    const info = screen.getByRole('button', { name: 'Info' });
    expect(info.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('definition')).toBeNull();
    act(() => void fireEvent.click(info));
    expect(info.getAttribute('aria-expanded')).toBe('true');
    const grid = document.getElementById(info.getAttribute('aria-controls')!)!;
    expect(
      within(grid)
        .getAllByRole('term')
        .map((d) => d.textContent),
    ).toEqual(['Picture', 'Saved', 'Stored']);
    const values = within(grid)
      .getAllByRole('definition')
      .map((d) => d.textContent);
    expect(values[0]).toBe('JPEG · 292 kB');
    expect(values[2]).toBe('Synced · cached in this browser');
    // Not the type, the source or the sync line again: those are said above.
    expect(grid.textContent).not.toContain('Type');
    remount();
    const again = screen.getByRole('button', { name: 'Info' });
    expect(again.getAttribute('aria-expanded')).toBe('true');
    act(() => void fireEvent.click(again));
    remount();
    expect(screen.getByRole('button', { name: 'Info' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  it('works without browser storage', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    setup();
    const info = screen.getByRole('button', { name: 'Info' });
    expect(info.getAttribute('aria-expanded')).toBe('false');
    act(() => void fireEvent.click(info));
    expect(info.getAttribute('aria-expanded')).toBe('true');
    get.mockRestore();
    set.mockRestore();
  });

  it('adds In Trash for an item in Trash', () => {
    setup({ deleted_at: new Date().toISOString() });
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Info' })));
    expect(
      within(details())
        .getAllByRole('term')
        .map((d) => d.textContent),
    ).toContain('In Trash');
  });
});

describe('the overlay’s title', () => {
  it('is edited where it is shown: click, type, Return saves; Escape puts it back', () => {
    const { account, onMove } = setup({}, [
      { id: 'i2', type: 'link', title: 'Next', deleted_at: null } as Row,
    ]);
    const title = within(details()).getByRole('textbox', { name: 'Title' });
    expect(title.closest('h2')).not.toBeNull();
    expect((title as HTMLTextAreaElement).value).toBe('Bleep');
    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: 'Bleep rooms' } });
    // Typing keeps the arrows for the caret: they do not switch the item.
    fireEvent.keyDown(title, { key: 'ArrowRight' });
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.keyDown(title, { key: 'Enter' });
    fireEvent.blur(title);
    expect(account.write).toHaveBeenCalledWith('items', 'i1', { title: 'Bleep rooms' });

    account.write.mockClear();
    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: '' } });
    fireEvent.blur(title);
    // A title is required: an empty one is not saved and the old one comes back.
    expect(account.write).not.toHaveBeenCalled();
    expect((title as HTMLTextAreaElement).value).toBe('Bleep');
  });

  // AU-9, round 2 review (2026-11-29): an untitled note whose first line is a heading was "Item"
  // (the dialog) and "Note" (the title's grey placeholder) beside that heading.
  it('of an untitled note is its first line: the dialog’s name and the field’s placeholder', () => {
    setup({
      type: 'note',
      title: null,
      source_url: null,
      source_domain: null,
      body_md: '# Groceries\n\n- eggs\n- milk',
    });
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Groceries');
    const title = within(details()).getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement;
    expect(title.value).toBe('');
    expect(title.placeholder).toBe('Groceries');
    cleanup();
    // In Trash, the heading says it.
    setup({
      type: 'note',
      title: null,
      source_url: null,
      source_domain: null,
      body_md: '# Groceries',
      deleted_at: new Date().toISOString(),
    });
    expect(within(details()).getByRole('heading', { name: 'Groceries', level: 2 })).toBeTruthy();
  });

  it('is plain text for an item in Trash', () => {
    setup({ deleted_at: new Date().toISOString() });
    expect(within(details()).queryByRole('textbox', { name: 'Title' })).toBeNull();
    expect(within(details()).getByRole('heading', { name: 'Bleep', level: 2 })).toBeTruthy();
  });
});

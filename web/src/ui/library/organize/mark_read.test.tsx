// @vitest-environment jsdom
// vitest:mark_read (WP-10.55; the user, 2026-11-13: "read later and mark as read"; "turn any of
// these off at any time"). A reading item (an article, or a bookmark made readable) has Mark as
// read in the open item's dock ("Mark as unread" on a filled tile while read), under the card's "•••" and in the grid's
// context menu (for the reading items of the selection). Each writes read_at (now, or null) and
// offers Undo, which puts back what each item had. A read card shows a quiet mark. Settings has
// the Reader view switch.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_ON } from '@/core/ai_features';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { AI_SWITCHES, AiSettings } from '@/ui/settings/AiSettings';
import { Card } from '../Card';
import { UiContext, type UiState } from '../ui-state';
import { ItemContextMenu } from './ItemContextMenu';
import { ItemDock } from './ItemDock';
import { PinsContext } from './pins';
import { libraryUndo } from '../undo';
import { markRead } from './read';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const READ_AT = '2026-11-12T08:00:00.000Z';

const row = (id: string, fields: Partial<Row> = {}): Row =>
  ({
    id,
    type: 'article',
    title: id,
    source_url: `https://example.com/${id}`,
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    ...fields,
  }) as Row;

function app(items: Row[], readable: string[] = []) {
  const organize = {
    setReadAt: vi.fn<(values: Record<string, string | null>) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    setFavorite: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    updateCollections: vi.fn(() => Promise.resolve()),
  };
  const notify = vi.fn();
  const state = {
    organize,
    notify,
    account: { write: vi.fn(() => Promise.resolve()) },
    prefs: { collections: {} },
    library: {
      assets: new Map(),
      products: new Map(),
      auctions: new Map(),
      stacks: { stackOf: () => null },
      ai: ALL_ON,
      index: {
        collections: [],
        memberships: new Map(),
        byId: new Map(items.map((i) => [i.id, i])),
        readable: new Set(readable),
      },
    },
  } as unknown as AppState;
  return { state, organize, notify };
}

function wrap(state: AppState, node: React.ReactNode) {
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  return (
    <AppContext.Provider value={state}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <PinsContext.Provider value={false}>{node}</PinsContext.Provider>
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>
  );
}

/** The toast's Undo, as the last notify call offered it. */
function undoOf(notify: ReturnType<typeof vi.fn>): () => void {
  const opts = notify.mock.calls.at(-1)?.[1] as { action?: { run(): void } } | undefined;
  if (!opts?.action) throw new Error('no Undo offered');
  return opts.action.run;
}

describe('Mark as read', () => {
  it('writes read_at for every item at one time, and Undo puts back what each had', async () => {
    const setReadAt = vi.fn(() => Promise.resolve());
    const notify = vi.fn();
    const now = new Date('2026-11-13T12:00:00Z');
    const items = [row('a'), row('b', { read_at: READ_AT })];
    expect(await markRead({ setReadAt }, notify, items, true, now)).toBe(true);
    expect(setReadAt).toHaveBeenCalledWith({
      a: '2026-11-13T12:00:00.000Z',
      b: '2026-11-13T12:00:00.000Z',
    });
    expect(notify).toHaveBeenLastCalledWith(
      'Marked 2 items as read',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
    );
    undoOf(notify)();
    expect(setReadAt).toHaveBeenLastCalledWith({ a: null, b: READ_AT });
  });

  // Integration check 2026-11-29 (e2e:web_read_later under load): the sync brings the row back
  // as the server writes it, read_at with +00:00, not toISOString's Z. The undo's check compared
  // the strings, so an Undo pressed after that sync did nothing, without a word.
  it('Undo puts it back after the sync brings read_at back in the server’s format', async () => {
    const setReadAt = vi.fn(() => Promise.resolve());
    const notify = vi.fn();
    const stored = new Map<string, Row>();
    libraryUndo.clear();
    libraryUndo.reader = {
      row: async (_entity: string, id: string) => stored.get(id) ?? null,
      rowsOfItem: async () => [],
    } as never;
    try {
      const now = new Date('2026-11-13T12:00:00.250Z');
      expect(await markRead({ setReadAt }, notify, [row('a'), row('b')], true, now)).toBe(true);
      stored.set('a', row('a', { read_at: '2026-11-13T12:00:00.25+00:00' }));
      stored.set('b', row('b', { read_at: '2026-11-13T12:00:00.250Z' }));
      undoOf(notify)();
      await vi.waitFor(() => expect(setReadAt).toHaveBeenLastCalledWith({ a: null, b: null }));

      // Read again at another time on another device: the Undo is dropped, as before.
      setReadAt.mockClear();
      expect(await markRead({ setReadAt }, notify, [row('a')], true, now)).toBe(true);
      stored.set('a', row('a', { read_at: '2026-11-13T13:00:00+00:00' }));
      undoOf(notify)();
      await new Promise((r) => setTimeout(r, 0));
      expect(setReadAt).toHaveBeenCalledTimes(1);
    } finally {
      libraryUndo.reader = null;
      libraryUndo.clear();
    }
  });

  it('says when the write failed, and offers no Undo', async () => {
    const notify = vi.fn();
    const setReadAt = vi.fn(() => Promise.reject(new Error('disk full')));
    expect(await markRead({ setReadAt }, notify, [row('a')], true)).toBe(false);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('disk full'), 'error');
    expect(await markRead({ setReadAt }, notify, [], true)).toBe(false);
  });

  it('is a tile of the open item’s dock for a reading item, Mark as unread while it is read', async () => {
    const item = row('a');
    const { state, organize, notify } = app([item]);
    const { rerender } = render(wrap(state, <ItemDock item={item} />));
    const tile = screen.getByRole('button', { name: 'Mark as read' });
    // Its name says what it does, so it is not also a pressed toggle.
    expect(tile.hasAttribute('aria-pressed')).toBe(false);
    expect(tile.hasAttribute('data-active')).toBe(false);
    await act(async () => {
      fireEvent.click(tile);
    });
    const written = organize.setReadAt.mock.calls[0][0];
    expect(Object.keys(written)).toEqual(['a']);
    expect(typeof written.a).toBe('string');
    expect(notify).toHaveBeenLastCalledWith('Marked as read', expect.anything());
    const read = { ...item, read_at: READ_AT };
    rerender(wrap(state, <ItemDock item={read} />));
    expect(screen.queryByRole('button', { name: 'Mark as read' })).toBeNull();
    const unread = screen.getByRole('button', { name: 'Mark as unread' });
    expect(unread.hasAttribute('data-active')).toBe(true);
    expect(unread.hasAttribute('aria-pressed')).toBe(false);
    await act(async () => {
      fireEvent.click(unread);
    });
    expect(organize.setReadAt).toHaveBeenLastCalledWith({ a: null });
    expect(notify).toHaveBeenLastCalledWith('Marked as unread', expect.anything());
  });

  it('is in the dock of a bookmark made readable, and not of a plain bookmark or an image', () => {
    const made = row('m', { type: 'bookmark' });
    const { state } = app([made], ['m']);
    render(wrap(state, <ItemDock item={made} />));
    expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeNull();
    cleanup();
    for (const other of [row('p', { type: 'bookmark' }), row('i', { type: 'image' })]) {
      render(wrap(app([other]).state, <ItemDock item={other} />));
      expect(screen.queryByRole('button', { name: 'Mark as read' })).toBeNull();
      cleanup();
    }
  });

  it('is in the dock of a saved page that says it is an article (review finding 1)', async () => {
    const page = row('pg', { type: 'bookmark', source_kind: 'article', source_kind_by: 'page' });
    const { state, organize } = app([page]);
    render(wrap(state, <ItemDock item={page} />));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    });
    expect(Object.keys(organize.setReadAt.mock.calls[0][0])).toEqual(['pg']);
    cleanup();
    const recipe = row('rc', { type: 'bookmark', source_kind: 'recipe' });
    render(wrap(app([recipe]).state, <ItemDock item={recipe} />));
    expect(screen.queryByRole('button', { name: 'Mark as read' })).toBeNull();
  });

  it('acts on the reading items of the selection from the grid’s context menu', async () => {
    const items = [row('a'), row('b', { read_at: READ_AT }), row('img', { type: 'image' })];
    const { state, organize } = app(items);
    render(
      wrap(
        state,
        <ItemContextMenu selectedIds={['a', 'b', 'img']} trash={false}>
          <div data-item="a">Card</div>
        </ItemContextMenu>,
      ),
    );
    fireEvent.contextMenu(screen.getByText('Card'));
    const entry = await screen.findByRole('menuitem', { name: 'Mark as read' });
    await act(async () => {
      fireEvent.click(entry);
    });
    expect(Object.keys(organize.setReadAt.mock.calls[0][0])).toEqual(['a', 'b']);
  });

  it('turns into Mark as unread when every reading item of the selection is read', async () => {
    const items = [row('b', { read_at: READ_AT })];
    const { state, organize } = app(items);
    render(
      wrap(
        state,
        <ItemContextMenu selectedIds={['b']} trash={false}>
          <div data-item="b">Card</div>
        </ItemContextMenu>,
      ),
    );
    fireEvent.contextMenu(screen.getByText('Card'));
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as unread' }));
    });
    expect(organize.setReadAt).toHaveBeenCalledWith({ b: null });
  });

  it('is not in the context menu of a selection with no reading item', async () => {
    const { state } = app([row('img', { type: 'image' })]);
    render(
      wrap(
        state,
        <ItemContextMenu selectedIds={['img']} trash={false}>
          <div data-item="img">Card</div>
        </ItemContextMenu>,
      ),
    );
    fireEvent.contextMenu(screen.getByText('Card'));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: /Mark as/ })).toBeNull();
  });

  it('is under a reading card’s "•••", and a read card wears a quiet mark', async () => {
    const item = row('a', { read_at: READ_AT });
    const { state, organize } = app([item]);
    const card = { onPointer: vi.fn(), onOpen: vi.fn(), onActivate: vi.fn() };
    render(wrap(state, <Card item={item} width={260} height={300} selected={false} {...card} />));
    const host = document.querySelector('[data-item="a"]')!;
    expect(host.hasAttribute('data-read')).toBe(true);
    expect(host.querySelector('[data-mark="read"] [aria-label="Read"]')).not.toBeNull();
    const bar = screen.getByRole('toolbar');
    await act(async () => {
      fireEvent.keyDown(within(bar).getByRole('button', { name: 'More' }), { key: 'Enter' });
    });
    const menu = await screen.findByRole('menu');
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Mark as unread' }));
    });
    expect(organize.setReadAt).toHaveBeenCalledWith({ a: null });
    expect(card.onOpen).not.toHaveBeenCalled();
  });

  it('leaves an unread card unmarked', () => {
    const item = row('a');
    const card = { onPointer: vi.fn(), onOpen: vi.fn(), onActivate: vi.fn() };
    render(
      wrap(
        app([item]).state,
        <Card item={item} width={260} height={300} selected={false} {...card} />,
      ),
    );
    expect(document.querySelector('[data-item="a"]')!.hasAttribute('data-read')).toBe(false);
    expect(document.querySelector('[data-mark="read"]')).toBeNull();
  });
});

describe('the Reader view switch', () => {
  it('is in Settings and writes ai_features.reader', async () => {
    expect(AI_SWITCHES).toContain('reader');
    const { state } = app([]);
    render(wrap(state, <AiSettings />));
    const toggle = screen.getByRole('switch', { name: 'Reader view' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(state.account.write).toHaveBeenCalledWith('user_settings', undefined, {
      ai_features: { reader: false },
    });
  });
});

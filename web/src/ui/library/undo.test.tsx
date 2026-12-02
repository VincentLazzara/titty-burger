// @vitest-environment jsdom
// vitest:undo (audit AU-4): ⌘Z and ⇧⌘Z undo and redo the last library action, the same step as
// its toast's Undo. Delete on a card, then ⌘Z, brings it back; a tag added, then ⌘Z from the
// emptied tag field, takes it off. A text field, the page's line editor, the notebook, the
// whiteboard and other dialogs keep ⌘Z; on a collection page the stack that changed last answers.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState, type NotifyOptions } from '@/ui/app/context';
import { useShortcuts } from './organize/shortcuts';
import { trashWithUndo } from './organize/trash';
import {
  answerUndoKey,
  handOnUndoKey,
  libraryKeyTarget,
  libraryUndo,
  LibraryUndo,
  offerUndo,
  rowsHold,
  tagHolds,
  undoKey,
  useLibraryUndoKeys,
} from './undo';

afterEach(cleanup);
beforeEach(() => libraryUndo.clear());

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

/** A real ⌘Z (or ⇧⌘Z) keydown on `target`, as the browser sends it. */
function cmdZ(target: Element = document.body, shift = false) {
  fireEvent.keyDown(target, { key: shift ? 'Z' : 'z', metaKey: true, shiftKey: shift });
}

function fakeOrganize() {
  return {
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    setFavorite: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    pin: vi.fn(() => Promise.resolve()),
    unpin: vi.fn(() => Promise.resolve()),
  };
}

describe('the library undo stack', () => {
  it('undoes and redoes a step once, whether by ⌘Z or by the toast', async () => {
    const stack = new LibraryUndo();
    const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
    const undo = vi.fn(() => Promise.resolve());
    const redo = vi.fn(() => Promise.resolve());
    offerUndo(notify, { message: 'Moved 1 item to Trash', key: 'k', undo, redo }, stack);
    const toast = notify.mock.calls[0][1] as NotifyOptions;
    expect(toast.action?.label).toBe('Undo');
    expect(await stack.undo()).toBe(true);
    expect(undo).toHaveBeenCalledTimes(1);
    // The toast's Undo after ⌘Z took the step does nothing more.
    toast.action!.run();
    await Promise.resolve();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith('Undone: Moved 1 item to Trash', { key: 'k' });
    expect(await stack.redo()).toBe(true);
    expect(redo).toHaveBeenCalledTimes(1);
    // Redone, it is undoable again, and its toast offers Undo again.
    expect(stack.canUndo).toBe(true);
    expect((notify.mock.lastCall![1] as NotifyOptions).action).toBeDefined();
  });

  // Round 2 (2026-11-29): an action with no key of its own (Archive from a card's menu or E) kept
  // its "Archived [Undo]" toast after ⌘Z, with "Undone: Archived" beside it and an Undo that
  // did nothing. Every toast with Undo has a key, so the undo's toast takes its place.
  it('puts the undo’s toast in the place of the action’s, with or without a key given', async () => {
    const stack = new LibraryUndo();
    const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
    const undo = vi.fn(() => Promise.resolve());
    const redo = vi.fn(() => Promise.resolve());
    offerUndo(notify, { message: 'Archived', undo, redo }, stack);
    offerUndo(notify, { message: 'Archived 2 items', undo }, stack);
    const [first, second] = notify.mock.calls.map((c) => (c[1] as NotifyOptions).key);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
    await stack.undo();
    expect(notify).toHaveBeenLastCalledWith('Undone: Archived 2 items', { key: second });
    await stack.undo();
    expect(notify).toHaveBeenLastCalledWith('Undone: Archived', { key: first });
    await stack.redo();
    expect(notify.mock.lastCall![0]).toBe('Archived');
    expect((notify.mock.lastCall![1] as NotifyOptions).key).toBe(first);
  });

  it('keeps a step whose undo failed, says why, and undoes it on the next try', async () => {
    const stack = new LibraryUndo();
    const notify = vi.fn();
    const undo = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    offerUndo(notify, { message: 'x', undo }, stack);
    expect(await stack.undo()).toBe(false);
    expect(notify).toHaveBeenLastCalledWith('That did not work: offline', 'error');
    expect(stack.canUndo).toBe(true);
    expect(await stack.undo()).toBe(true);
    expect(undo).toHaveBeenCalledTimes(2);
    expect(stack.canUndo).toBe(false);
  });

  it('takes turns with a collection page’s stack by the steps’ own times', () => {
    let clock = 1000;
    const stack = new LibraryUndo(100, () => clock);
    const page = { undoAt: null as number | null, redoAt: null as number | null };
    const stop = stack.watch(page);
    page.undoAt = 900; // a page edit before the library action
    stack.push({ undo: () => Promise.resolve() });
    expect(stack.wants('undo')).toBe(true);
    // A page edit after it: the page's ⌘Z.
    page.undoAt = 1500;
    expect(stack.wants('undo')).toBe(false);
    // Nothing left to undo on the page: the library's.
    page.undoAt = null;
    expect(stack.wants('undo')).toBe(true);
    // A redo goes to the stack that undid last.
    clock = 2000;
    return stack.undo().then(() => {
      expect(stack.wants('redo')).toBe(false); // no redo on a step without one
      stop();
    });
  });

  it('redoes by who undid last', async () => {
    let clock = 1000;
    const stack = new LibraryUndo(100, () => clock);
    const page = { undoAt: null as number | null, redoAt: null as number | null };
    stack.watch(page);
    stack.push({ undo: () => Promise.resolve(), redo: () => Promise.resolve() });
    clock = 2000;
    await stack.undo();
    page.redoAt = 2500; // the page undid after
    expect(stack.wants('redo')).toBe(false);
    page.redoAt = 1500; // before
    expect(stack.wants('redo')).toBe(true);
  });
});

describe('steps that changed, failed or overlap', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  // Round 2 review (2026-12-01): a step whose rows changed was dropped without a word, so ⌘Z did
  // nothing visible. It says so now, in its toast's place.
  it('drops a step whose rows changed since, and says so', async () => {
    const stack = new LibraryUndo();
    const rows = new Map<string, Row>([['i1', { id: 'i1', deleted_at: null } as Row]]);
    stack.reader = {
      row: async (_e: string, id: string) => rows.get(id) ?? null,
      rowsOfItem: async () => [],
    } as never;
    const notify = vi.fn();
    const undo = vi.fn(() => Promise.resolve());
    // Trashed here, then restored on another device before ⌘Z.
    offerUndo(
      notify,
      {
        message: 'Moved 1 item to Trash',
        quiet: true,
        undo,
        stillDone: rowsHold('items', ['i1'], (r) => r.deleted_at != null, stack),
      },
      stack,
    );
    expect(await stack.undo()).toBe(false);
    expect(undo).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', {
      key: expect.stringMatching(/^undo:/),
    });
    expect(stack.canUndo).toBe(false);
    // A row that is gone (deleted by a sync) drops it too.
    offerUndo(
      notify,
      {
        message: 'x',
        quiet: true,
        undo,
        stillDone: rowsHold('items', ['gone'], () => true, stack),
      },
      stack,
    );
    expect(await stack.undo()).toBe(false);
    expect(undo).not.toHaveBeenCalled();
  });

  // Round 2 review (2026-12-01): undone by hand or on another device, the step's toast kept its
  // Undo, and a press on it did nothing and closed the toast. The press says why in its place.
  it('says so in the toast’s place when its Undo or ⌘Z finds the rows changed', async () => {
    const stack = new LibraryUndo();
    const rows = new Map<string, Row>([['i1', { id: 'i1', archived: true } as Row]]);
    stack.reader = {
      row: async (_e: string, id: string) => rows.get(id) ?? null,
      rowsOfItem: async () => [],
    } as never;
    const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
    const undo = vi.fn(() => Promise.resolve());
    offerUndo(
      notify,
      {
        message: 'Archived',
        key: 'archive:i1',
        undo,
        stillDone: rowsHold('items', ['i1'], (r) => r.archived === true, stack),
      },
      stack,
    );
    const toast = notify.mock.calls[0][1] as NotifyOptions;
    // Unarchived on another device while the toast shows.
    rows.set('i1', { id: 'i1', archived: false } as Row);
    toast.action!.run();
    await vi.waitFor(() =>
      expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', {
        key: 'archive:i1',
      }),
    );
    expect(undo).not.toHaveBeenCalled();
    expect(stack.canUndo).toBe(false);
    // ⌘Z that lands on such a step says the same, on the step's own key.
    offerUndo(
      notify,
      {
        message: 'Archived',
        undo,
        stillDone: rowsHold('items', ['i1'], (r) => r.archived === true, stack),
      },
      stack,
    );
    const key = (notify.mock.lastCall![1] as NotifyOptions).key;
    const event = new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true });
    expect(answerUndoKey(event, stack)).toBe(true);
    await vi.waitFor(() =>
      expect(notify).toHaveBeenLastCalledWith('Changed since, so nothing to undo', { key }),
    );
    expect(undo).not.toHaveBeenCalled();
  });

  it('checks a tag is still there before taking it off', async () => {
    const stack = new LibraryUndo();
    let tags: Row[] = [{ id: 't1', tag: 'Lamp', deleted_at: null } as Row];
    stack.reader = { row: async () => null, rowsOfItem: async () => tags } as never;
    const lower = (s: string) => s.toLowerCase();
    expect(await tagHolds('i1', 'lamp', true, lower, stack)()).toBe(true);
    tags = [{ id: 't1', tag: 'Lamp', deleted_at: '2026-11-29T00:00:00Z' } as Row];
    expect(await tagHolds('i1', 'lamp', true, lower, stack)()).toBe(false);
    expect(await tagHolds('i1', 'lamp', false, lower, stack)()).toBe(true);
  });

  it('runs ⌘Z presses one at a time, in order', async () => {
    const stack = new LibraryUndo();
    const first = deferred();
    const order: string[] = [];
    stack.push({ undo: () => (order.push('a'), Promise.resolve()) });
    stack.push({ undo: () => (order.push('b'), first.promise) });
    const one = stack.undo();
    const two = stack.undo();
    await Promise.resolve();
    // The second waits for the first, then takes the next step down.
    expect(order).toEqual(['b']);
    first.resolve();
    expect(await one).toBe(true);
    expect(await two).toBe(true);
    expect(order).toEqual(['b', 'a']);
  });

  it('keeps a new action on top of a redo still in flight, and its toast’s Undo works at once', async () => {
    const stack = new LibraryUndo();
    const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
    const slow = deferred();
    const undo = vi.fn(() => Promise.resolve());
    offerUndo(notify, { message: 'A', quiet: true, undo, redo: () => slow.promise }, stack);
    await stack.undo();
    const redo = stack.redo();
    // A new action lands while the redo runs.
    const newer = vi.fn(() => Promise.resolve());
    stack.push({ undo: newer });
    slow.resolve();
    expect(await redo).toBe(true);
    // The redo's toast offered Undo; pressed at once, it finds its step.
    const toast = notify.mock.calls.findLast((c) => c[0] === 'A')!;
    (toast[1] as NotifyOptions).action!.run();
    await vi.waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    // The newer action is still the next ⌘Z.
    expect(await stack.undo()).toBe(true);
    expect(newer).toHaveBeenCalledTimes(1);
  });
});

describe('who answers ⌘Z', () => {
  const el = (html: string) => {
    document.body.innerHTML = html;
    return document.querySelector('[data-t]')!;
  };

  it('reads ⌘Z, ⇧⌘Z, Ctrl+Z and Ctrl+Y, and nothing else', () => {
    const k = (init: KeyboardEventInit) => undoKey(new KeyboardEvent('keydown', init));
    expect(k({ key: 'z', metaKey: true })).toBe('undo');
    expect(k({ key: 'Z', metaKey: true, shiftKey: true })).toBe('redo');
    expect(k({ key: 'z', ctrlKey: true })).toBe('undo');
    expect(k({ key: 'y', ctrlKey: true })).toBe('redo');
    expect(k({ key: 'z' })).toBeNull();
    expect(k({ key: 'z', metaKey: true, altKey: true })).toBeNull();
    // Mid-composition (an IME) the key is the composition's.
    expect(k({ key: 'z', metaKey: true, isComposing: true })).toBeNull();
    expect(k({ key: 'z', metaKey: true, keyCode: 229 })).toBeNull();
  });

  it('leaves it to text fields, the page editor, the notebook, the whiteboard and dialogs', () => {
    expect(libraryKeyTarget(el('<input data-t value="lamp">'))).toBe(false);
    expect(libraryKeyTarget(el('<textarea data-t></textarea>'))).toBe(false);
    expect(libraryKeyTarget(el('<div contenteditable="true"><p data-t>line</p></div>'))).toBe(
      false,
    );
    expect(libraryKeyTarget(el('<div data-notebook><span data-t></span></div>'))).toBe(false);
    expect(libraryKeyTarget(el('<div data-board><canvas data-t></canvas></div>'))).toBe(false);
    expect(libraryKeyTarget(el('<div role="dialog"><button data-t>OK</button></div>'))).toBe(false);
    expect(libraryKeyTarget(el('<div role="menu"><div data-t role="menuitem"></div></div>'))).toBe(
      false,
    );
    expect(libraryKeyTarget(el('<div contenteditable="plaintext-only"><b data-t></b></div>'))).toBe(
      false,
    );
    expect(
      libraryKeyTarget(
        el('<div data-radix-popper-content-wrapper><div role="listbox"><i data-t></i></div></div>'),
      ),
    ).toBe(false);
  });

  it('takes it on a card, a button, the body and in the item overlay', () => {
    expect(libraryKeyTarget(document.body)).toBe(true);
    expect(
      libraryKeyTarget(
        el('<div role="listbox" aria-multiselectable="true"><div data-item data-t></div></div>'),
      ),
    ).toBe(true);
    expect(libraryKeyTarget(el('<nav><button data-t>Home</button></nav>'))).toBe(true);
    expect(
      libraryKeyTarget(
        el('<div role="dialog" data-library-overlay><button data-t></button></div>'),
      ),
    ).toBe(true);
  });

  it('takes it from an emptied tag field, not from one with typing in it', () => {
    const field = el('<input data-t data-library-undo value="">') as HTMLInputElement;
    expect(libraryKeyTarget(field)).toBe(true);
    field.value = 'lam';
    expect(libraryKeyTarget(field)).toBe(false);
  });

  // Round 2 review (2026-11-29): a notebook page on a collection page, just made by "Move into
  // notebook", had the caret and nothing of its own to undo, and ⌘Z there did nothing. ProseMirror
  // prevents the key's default in its text either way, so the editor hands the key on with a mark.
  it('takes a key an editor handed on, though the editor prevented its default', () => {
    const stack = new LibraryUndo();
    stack.push({ undo: async () => undefined });
    const ed = el('<div contenteditable="true" data-t><p>x</p></div>');
    const press = (hand: boolean) => {
      const e = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
      ed.addEventListener(
        'keydown',
        (ev) => {
          ev.preventDefault();
          if (hand) handOnUndoKey(ev);
        },
        { once: true },
      );
      ed.dispatchEvent(e);
      return stack.takes(e);
    };
    expect(press(false)).toBe(false);
    expect(press(true)).toBe(true);
  });
});

const ITEM = { id: 'i1', favorite: false, archived: false, pin_key: null } as unknown as Row;

function Grid({ app }: { app: AppState }) {
  return (
    <AppContext.Provider value={app}>
      <Keys />
      <div role="listbox" aria-label="Grid" tabIndex={-1}>
        <div role="option" aria-selected data-item="i1" tabIndex={-1}>
          Card
        </div>
      </div>
      <input aria-label="Note" defaultValue="typing" />
      <div data-board="" tabIndex={-1}>
        Board
      </div>
    </AppContext.Provider>
  );
}

function Keys() {
  useLibraryUndoKeys();
  useShortcuts({
    enabled: true,
    items: [ITEM],
    selectedIds: ['i1'],
    selectAll: vi.fn(),
    clear: vi.fn(),
    move: vi.fn(),
    open: vi.fn(),
    trash: false,
  });
  return null;
}

function grid() {
  const organize = fakeOrganize();
  const notify = vi.fn();
  const app = {
    organize,
    notify,
    library: { index: { byId: new Map([['i1', ITEM]]) } },
  } as unknown as AppState;
  render(<Grid app={app} />);
  return { organize, notify, card: screen.getByRole('option') };
}

describe('⌘Z in the library', () => {
  it('brings back a card trashed with Delete, and ⇧⌘Z trashes it again', async () => {
    const { organize, notify, card } = grid();
    fireEvent.keyDown(card, { key: 'Delete' });
    await flush();
    expect(organize.moveToTrash).toHaveBeenCalledWith(['i1']);
    // The Delete key's toast offers Undo now, as the context menu's does.
    const toast = notify.mock.calls.find((c) => c[0] === 'Moved 1 item to Trash')!;
    expect((toast[1] as NotifyOptions).action?.label).toBe('Undo');
    cmdZ(card);
    await flush();
    expect(organize.restoreFromTrash).toHaveBeenCalledWith(['i1']);
    expect(notify).toHaveBeenCalledWith('Restored 1 item', expect.anything());
    cmdZ(card, true);
    await flush();
    expect(organize.moveToTrash).toHaveBeenCalledTimes(2);
  });

  it('undoes F (favorite) from the body', async () => {
    const { organize, card } = grid();
    fireEvent.keyDown(card, { key: 'f' });
    await flush();
    expect(organize.setFavorite).toHaveBeenCalledWith(true, ['i1']);
    cmdZ(document.body);
    await flush();
    expect(organize.setFavorite).toHaveBeenLastCalledWith(false, ['i1']);
  });

  it('leaves ⌘Z to a text field and the whiteboard', async () => {
    const { organize } = grid();
    await act(() => trashWithUndo(organize, vi.fn(), ['i1']));
    cmdZ(screen.getByRole('textbox', { name: 'Note' }));
    cmdZ(document.querySelector('[data-board]')!);
    await flush();
    expect(organize.restoreFromTrash).not.toHaveBeenCalled();
    // A key another handler used (Tiptap, Excalidraw, the sketch pad) is left alone too.
    const used = new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true });
    used.preventDefault();
    window.dispatchEvent(used);
    await flush();
    expect(organize.restoreFromTrash).not.toHaveBeenCalled();
    cmdZ(document.body);
    await flush();
    expect(organize.restoreFromTrash).toHaveBeenCalledTimes(1);
  });
});

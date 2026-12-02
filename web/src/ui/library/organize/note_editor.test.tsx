// @vitest-environment jsdom
// vitest:note_editor (WP-10.5, WP-10.25; Direction A): the note of an item in the details column
// is the notebook's compact editor on its own sheet, "Your note", with "Open as notebook"; typing during a save is kept, a pending edit
// is saved to its own item when the overlay pages to the next one, and a failed save leaves the
// typed text on screen.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { mountNotebook, noteItem, pause, posOf, stubLayout, type } from '@/ui/notebook/test_kit';
import { NoteEditor } from './NoteEditor';

const A = 'item-a';
const B = 'item-b';
const item = (id: string, body: string) => noteItem(id, body, { type: 'image' });

beforeEach(() => {
  stubLayout();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Puts the caret at the end of the text and types. */
function typeAtEnd(ed: ReturnType<ReturnType<typeof mountNotebook>['editor']>, text: string) {
  act(() => void ed.commands.setTextSelection(posOf(ed, ed.getText().length)));
  type(ed, text);
}

describe('note editor', () => {
  it('is the compact notebook, with Open as notebook', () => {
    const onOpen = vi.fn();
    const app = {
      account: { editNote: vi.fn() },
      cache: {},
      library: { assets: new Map(), devices: new Map() },
      notify: vi.fn(),
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <TipProvider>
          <NoteEditor item={item(A, '**Seen** in Porto')} revisions={[]} onOpen={onOpen} />
        </TipProvider>
      </AppContext.Provider>,
    );
    expect(document.querySelector('[data-notebook="compact"]')).toBeTruthy();
    expect(document.querySelector('[data-notebook-editor] strong')?.textContent).toBe('Seen');
    fireEvent.click(screen.getByRole('button', { name: 'Open as notebook' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('is the user’s own note on its sheet: "Your note", Open as notebook, and the idea prompt', () => {
    const app = {
      account: { editNote: vi.fn() },
      cache: {},
      library: { assets: new Map(), devices: new Map() },
      notify: vi.fn(),
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <TipProvider>
          <NoteEditor item={item(A, '')} revisions={[]} onOpen={() => {}}>
            <p data-under-sheet="">Tidied</p>
          </NoteEditor>
        </TipProvider>
      </AppContext.Provider>,
    );
    const sheet = screen.getByRole('region', { name: 'Your note' });
    expect(sheet.getAttribute('data-note-editor-section')).toBe('');
    // The header names it in the warm mono label, with the pencil and Open as notebook.
    const label = within(sheet).getByRole('heading', { name: 'Your note', level: 3 });
    expect(label.classList.contains('nb-compact-label')).toBe(true);
    expect(label.querySelector('svg')).not.toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Open as notebook' })).toBeTruthy();
    // The paper sheet itself, with the prompt in its empty first line.
    expect(sheet.querySelector('.nb.nb-is-compact')).not.toBeNull();
    expect(sheet.querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toBe(
      t('note.sheetPlaceholder'),
    );
    // What the host puts under the sheet stays with it (the note pass's Tidied line).
    expect(sheet.querySelector('[data-under-sheet]')).not.toBeNull();
  });

  it('keeps what was typed while the previous pause was saving', async () => {
    let finish!: () => void;
    const nb = mountNotebook(item(A, ''), { variant: 'compact' });
    nb.editNote.mockImplementation(() => new Promise((r) => (finish = () => r('rev'))));
    type(nb.editor(), 'ab');
    await pause();
    expect(nb.editNote).toHaveBeenLastCalledWith(A, 'ab');
    typeAtEnd(nb.editor(), 'c');
    await act(async () => finish());
    nb.rerender(item(A, 'ab')); // the saved revision comes back from the database
    expect(nb.editor().getText()).toBe('abc');
    await pause();
    expect(nb.editNote).toHaveBeenLastCalledWith(A, 'abc');
  });

  it('saves a pending edit to its own item when the overlay moves to the next one', async () => {
    const nb = mountNotebook(item(A, 'alpha'), { variant: 'compact' });
    typeAtEnd(nb.editor(), '!');
    nb.rerender(item(B, 'beta'));
    expect(nb.editor().getText()).toBe('beta');
    await act(async () => undefined);
    expect(nb.editNote).toHaveBeenCalledWith(A, 'alpha!');
    typeAtEnd(nb.editor(), '?');
    await pause();
    expect(nb.editNote).toHaveBeenLastCalledWith(B, 'beta?');
    expect(nb.editNote).not.toHaveBeenCalledWith(B, expect.stringContaining('alpha'));
  });

  it('keeps the typed text when the save fails', async () => {
    const nb = mountNotebook(item(A, 'old'), { variant: 'compact' });
    nb.editNote.mockImplementation(async () => {
      throw new Error('disk full');
    });
    typeAtEnd(nb.editor(), ' new');
    await pause();
    expect(nb.notify).toHaveBeenCalledWith(expect.stringContaining('disk full'), 'error');
    nb.rerender(item(A, 'old'));
    expect(nb.editor().getText()).toBe('old new');
  });
});

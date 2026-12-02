// @vitest-environment jsdom
// vitest:notebook_one_editor (review 2026-11-29): a note open in two editors of one tab (a page's
// notebook block under the note's full-screen sheet) is edited in the newest only. The older one
// saves what it had at once, shows the note read-only and says where it is edited; it edits again
// once the newer one closes, so neither saves over the other.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, render } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Notebook } from './Notebook';
import { noteItem, pause, stubLayout, type } from './test_kit';

beforeEach(() => {
  stubLayout();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mountBoth() {
  const editNote = vi.fn<(id: string, body: string) => Promise<string>>(async () => 'rev');
  const app = {
    account: { editNote, resolveConflict: vi.fn(), write: vi.fn(async () => undefined) },
    cache: { blob: vi.fn(async () => new Blob()) },
    library: { assets: new Map(), devices: new Map() },
    notify: vi.fn(),
  } as unknown as AppState;
  const editors: Record<'block' | 'sheet', Editor | null> = { block: null, sheet: null };
  const view = (row: Row, sheet: boolean) => (
    <AppContext.Provider value={app}>
      <TipProvider>
        <div data-testid="block">
          <Notebook
            item={row}
            revisions={[]}
            variant="embed"
            onEditor={(e) => (editors.block = e)}
          />
        </div>
        {sheet && (
          <Notebook
            item={row}
            revisions={[]}
            variant="sheet"
            onEditor={(e) => (editors.sheet = e)}
          />
        )}
      </TipProvider>
    </AppContext.Provider>
  );
  const row = noteItem('n1', 'Trip');
  const utils = render(view(row, false));
  return {
    ...utils,
    editNote,
    editors,
    show: (sheet: boolean) => utils.rerender(view(row, sheet)),
  };
}

describe('one live editor per note', () => {
  it('edits in the newest only; the older saves first and edits again when it closes', async () => {
    const { editNote, editors, show, container } = mountBoth();
    const block = () => editors.block!;
    act(() => void block().commands.setTextSelection(block().state.doc.content.size - 1));
    type(block(), ' plan');
    expect(editNote).not.toHaveBeenCalled();

    // The full-screen sheet opens on the same note: the block saves at once and goes read-only.
    show(true);
    await act(async () => {});
    expect(editNote).toHaveBeenLastCalledWith('n1', 'Trip plan');
    expect(block().isEditable).toBe(false);
    expect(editors.sheet!.isEditable).toBe(true);
    const banner = container.querySelector('[data-testid="block"] [data-notebook-elsewhere]');
    expect(banner?.textContent).toBe(t('notebook.elsewhere'));
    expect(container.querySelectorAll('[data-notebook-elsewhere]')).toHaveLength(1);

    // The sheet closes: the block edits again.
    show(false);
    await pause();
    expect(block().isEditable).toBe(true);
    expect(container.querySelector('[data-notebook-elsewhere]')).toBeNull();
  });
});

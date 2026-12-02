// Test code only: a notebook mounted over a stub app, with its editor in hand and the ways a user
// types, presses keys and pastes into it.
import type { Row } from '@saver/extension/sync/merge';
import { act, fireEvent, render } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { Slice } from '@tiptap/pm/model';
import { vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Notebook, type NotebookVariant } from './Notebook';

/** jsdom has no layout: the calls ProseMirror and the menus make. */
export function stubLayout() {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.elementFromPoint ??= () => null;
  Element.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => setTimeout(() => f(0), 0));
}

export const noteItem = (id: string, body: string, extra: Record<string, unknown> = {}): Row =>
  ({ id, type: 'note', title: null, body_md: body, ...extra }) as unknown as Row;

export function mountNotebook(
  first: Row,
  opts: {
    app?: Partial<Record<keyof AppState, unknown>>;
    revisions?: Row[];
    variant?: NotebookVariant;
  } = {},
) {
  const editNote = vi.fn<(id: string, body: string) => Promise<string>>(async () => 'rev');
  const notify = vi.fn();
  const app = {
    account: { editNote, resolveConflict: vi.fn(), write: vi.fn(async () => undefined) },
    cache: { blob: vi.fn(async () => new Blob()) },
    library: { assets: new Map(), devices: new Map() },
    notify,
    ...opts.app,
  } as unknown as AppState;
  let editor: Editor | null = null;
  const view = (row: Row, revisions = opts.revisions ?? []) => (
    <AppContext.Provider value={app}>
      <TipProvider>
        <Notebook
          item={row}
          revisions={revisions}
          variant={opts.variant ?? 'sheet'}
          onEditor={(e) => (editor = e)}
        />
      </TipProvider>
    </AppContext.Provider>
  );
  const utils = render(view(first));
  return {
    ...utils,
    app,
    editNote,
    notify,
    editor: () => editor!,
    rerender: (row: Row, revisions?: Row[]) => utils.rerender(view(row, revisions)),
  };
}

/** Types as a user does, so input rules and the slash menu see it. */
export function type(editor: Editor, text: string) {
  const view = editor.view;
  act(() => {
    for (const ch of text) {
      const { from, to } = view.state.selection;
      const handled = view.someProp('handleTextInput', (f) =>
        f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)),
      );
      if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to));
    }
  });
}

export const key = (editor: Editor, k: string, extra: Record<string, unknown> = {}) =>
  act(() => {
    fireEvent.keyDown(editor.view.dom, { key: k, ...extra });
  });

/** Pastes files as the browser hands them to ProseMirror. */
export function pasteFiles(editor: Editor, files: File[]) {
  const view = editor.view;
  const event = { clipboardData: { files }, preventDefault() {} } as unknown as ClipboardEvent;
  let handled = false;
  act(() => {
    handled = Boolean(view.someProp('handlePaste', (f) => f(view, event, Slice.empty)));
  });
  return handled;
}

/** The document position of a character of the text the user sees. */
export function posOf(editor: Editor, offset: number): number {
  let seen = 0;
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.isText) {
      const len = node.text!.length;
      if (offset <= seen + len) {
        found = pos + (offset - seen);
        return false;
      }
      seen += len;
    }
    return true;
  });
  if (found !== null) return found;
  // An empty document or the end of the text.
  return Math.max(1, editor.state.doc.content.size - 1);
}

/** Waits out the note saver's pause and its save. */
export async function pause(ms = 450) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

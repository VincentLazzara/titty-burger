// @vitest-environment jsdom
// vitest:page_text (WP-10.15, ADR-0013 §3 "Text (Tiptap, one editor per block)"): a text block's
// editor writes its doc once the typing rests, shows a doc from elsewhere unless the user typed
// since, splits on Enter and merges on Backspace through the page editor, turns Markdown markers
// into styles, opens the slash menu on "/" and inserts what it picks, and sends ⌘Z to the page.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { StrictMode, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { PageEditError, type PageEditor } from '@/core/page/editor';
import type { Block, Page } from '@/core/page/model';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { TextBlock } from '../blocks/TextBlock';
import { PageContext, type PageContextValue } from '../context';
import { clearFocusRequests } from './focus';
import { RETRY_MS, SAVE_DELAY_MS } from './RichText';

beforeEach(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.elementFromPoint ??= () => null;
  Element.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => setTimeout(() => f(0), 0));
});
afterEach(() => {
  cleanup();
  clearFocusRequests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const C = 'c1';
const para = (text: string) => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});

const textBlock = (id: string, props: Record<string, unknown>): Block => ({
  id,
  kind: 'text',
  parent: null,
  key: id,
  props,
  row: { id } as Row,
  children: [],
});

function mockEditor() {
  const tx = {
    updateBlock: vi.fn(() => Promise.resolve()),
    addBlock: vi.fn(() => Promise.resolve('new')),
    addBlocks: vi.fn((items: unknown[]) => Promise.resolve(items.map((_, n) => `new${n}`))),
    deleteBlock: vi.fn(() => Promise.resolve()),
    mergeText: vi.fn(() => Promise.resolve(null as { into: string; offset: number } | null)),
  };
  return {
    tx,
    updateBlock: vi.fn(() => Promise.resolve()),
    addBlock: vi.fn(() => Promise.resolve('above')),
    deleteBlock: vi.fn(() => Promise.resolve()),
    splitText: vi.fn(() => Promise.resolve('split')),
    mergeText: vi.fn(() => Promise.resolve(null as { into: string; offset: number } | null)),
    undo: vi.fn(() => Promise.resolve(true)),
    redo: vi.fn(() => Promise.resolve(true)),
    transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
}

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(
  first: Block,
  more: Block[] = [],
  { strict = false, page }: { strict?: boolean; page?: Record<string, string> } = {},
) {
  const ed = mockEditor();
  const editors = new Map<string, Editor>();
  let setBlocks: (b: Block[]) => void = () => {};
  const insert = vi.fn(() => Promise.resolve('tab1'));
  const markFresh = vi.fn();
  const notify = vi.fn();
  // The page as last drawn, and the waiters for a page that passes a test (as CollectionPage's).
  let current: Page | null = null;
  const waiters = new Set<() => void>();
  const whenPage = (test: (p: Page) => boolean) =>
    new Promise<boolean>((resolve) => {
      if (current && test(current)) return resolve(true);
      const check = () => {
        if (current && test(current)) {
          waiters.delete(check);
          resolve(true);
        }
      };
      waiters.add(check);
    });
  function Harness() {
    const [blocks, set] = useState<Block[]>([first, ...more]);
    setBlocks = set;
    const page = {
      byId: new Map(blocks.map((b) => [b.id, b])),
      numbers: new Map(),
      blocks,
      tabs: [],
    } as unknown as Page;
    current = page;
    useEffect(() => {
      for (const w of [...waiters]) w();
    }, [page]);
    const value = {
      collectionId: C,
      page,
      blocks,
      activeTabId: null,
      focusedBlockId: null,
      setFocusedBlockId: vi.fn(),
      registerTextEditor: (id: string, e: Editor | null) =>
        e ? editors.set(id, e) : editors.delete(id),
      // As the page's run: a failure shows in the toast line and resolves to undefined.
      run: <T,>(fn: (e: PageEditor) => Promise<T>) =>
        fn(ed as unknown as PageEditor).catch(() => {
          notify();
          return undefined;
        }),
      insert,
      whenPage,
      fresh: null,
      markFresh,
      clearFresh: vi.fn(),
    } as unknown as PageContextValue;
    return (
      <PageContext.Provider value={value}>
        {blocks.map((b, i) => (
          <TextBlock
            key={b.id}
            block={b}
            page={page}
            editor={ed as unknown as PageEditor}
            index={i}
            parent={null}
          />
        ))}
      </PageContext.Provider>
    );
  }
  const appNotify = vi.fn();
  const app = {
    library: { index: { children: () => [{ id: 'c2', name: 'Cafés' }] } },
    notify: appNotify,
  } as unknown as AppState;
  const tree = (
    <AppContext.Provider value={app}>
      <TipProvider>
        {page ? (
          // A styled page: its document carries its colors (CollectionPage's .page-doc).
          <article
            className="page-doc"
            data-colors={page.colors}
            data-text={page.text ? '' : undefined}
            style={{ '--page-doc': page.doc, '--page-text': page.text } as React.CSSProperties}
          >
            <Harness />
          </article>
        ) : (
          <Harness />
        )}
      </TipProvider>
    </AppContext.Provider>
  );
  // StrictMode mounts, cleans up and mounts each effect again, as `pnpm dev` does.
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  const editorOf = (id: string) => editors.get(id)!;
  return {
    ed,
    appNotify,
    insert,
    markFresh,
    notify,
    editorOf,
    rerender: (blocks: Block[]) => act(() => setBlocks(blocks)),
  };
}

/** Types as a user does, so input rules and the slash menu see it. */
function type(editor: Editor, text: string) {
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

const key = (editor: Editor, k: string, extra: Record<string, unknown> = {}) =>
  act(() => {
    fireEvent.keyDown(editor.view.dom, { key: k, ...extra });
  });

const caret = (editor: Editor, pos: number) =>
  act(() => {
    editor.commands.setTextSelection(pos);
  });

describe('a text block', () => {
  it('writes its doc once the typing rests, as one coalesced write', async () => {
    vi.useFakeTimers();
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    type(editor, 'Hi');
    type(editor, '!');
    expect(ed.updateBlock).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DELAY_MS + 10);
    });
    expect(ed.updateBlock).toHaveBeenCalledTimes(1);
    expect(ed.updateBlock).toHaveBeenCalledWith('t1', { doc: para('Hi!') }, { coalesce: true });
  });

  it('shows a doc from elsewhere, but not over typing that is not written yet', async () => {
    vi.useFakeTimers();
    const { editorOf, rerender } = setup(textBlock('t1', { doc: para('Tram') }));
    const editor = editorOf('t1');
    expect(editor.getText()).toBe('Tram');
    rerender([textBlock('t1', { doc: para('Tram 28') })]);
    expect(editor.getText()).toBe('Tram 28');
    caret(editor, 8);
    type(editor, '!');
    rerender([textBlock('t1', { doc: para('Something else') })]);
    expect(editor.getText()).toBe('Tram 28!');
  });

  it('splits on Enter with the text on each side of the caret', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('Alfama Baixa') }));
    const editor = editorOf('t1');
    caret(editor, 7);
    key(editor, 'Enter');
    await waitFor(() =>
      expect(ed.splitText).toHaveBeenCalledWith('t1', para('Alfama'), para(' Baixa')),
    );
    expect(editor.getText()).toBe('Alfama');
  });

  it('opens a line above on Enter at the start, and leaves a list on Enter in an empty item', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { style: 'bullet', doc: para('Tiles') }), [
      textBlock('t2', { style: 'bullet', doc: para('') }),
    ]);
    caret(editorOf('t1'), 1);
    key(editorOf('t1'), 'Enter');
    await waitFor(() =>
      expect(ed.addBlock).toHaveBeenCalledWith(
        'text',
        { doc: { type: 'paragraph', content: [] }, style: 'bullet' },
        { parent: null, index: 0, before: 't1' },
      ),
    );
    key(editorOf('t2'), 'Enter');
    await waitFor(() =>
      expect(ed.updateBlock).toHaveBeenCalledWith(
        't2',
        { style: null, checked: null, indent: null },
        {},
      ),
    );
    expect(ed.splitText).not.toHaveBeenCalled();
  });

  it('merges with the block above on Backspace at the start', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('Lisbon') }), [
      textBlock('t2', { doc: para('trip') }),
    ]);
    ed.tx.mergeText.mockResolvedValueOnce({ into: 't1', offset: 6 });
    caret(editorOf('t2'), 1);
    key(editorOf('t2'), 'Backspace');
    await waitFor(() => expect(ed.tx.mergeText).toHaveBeenCalledWith('t2'));
    // Nothing was typed, so nothing is written first.
    expect(ed.tx.updateBlock).not.toHaveBeenCalled();
  });

  it('writes the typing first when Backspace merges right after it', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    type(editor, 'ab');
    caret(editor, 1);
    key(editor, 'Backspace');
    await waitFor(() => expect(ed.tx.updateBlock).toHaveBeenCalledWith('t1', { doc: para('ab') }));
    expect(ed.tx.mergeText).toHaveBeenCalledWith('t1');
  });

  it('turns a Markdown marker into its style and drops the marker', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    type(editorOf('t1'), '## ');
    await waitFor(() =>
      expect(ed.updateBlock).toHaveBeenCalledWith(
        't1',
        { doc: para(''), style: 'subtitle', checked: null },
        {},
      ),
    );
    type(editorOf('t1'), '[x] ');
    await waitFor(() =>
      expect(ed.updateBlock).toHaveBeenLastCalledWith(
        't1',
        { doc: para(''), style: 'todo', checked: true },
        {},
      ),
    );
  });

  it('puts a divider above for three dashes', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    type(editorOf('t1'), '---');
    await waitFor(() =>
      expect(ed.tx.addBlock).toHaveBeenCalledWith(
        'divider',
        {},
        { parent: null, index: 0, before: 't1' },
      ),
    );
    expect(ed.tx.updateBlock).toHaveBeenCalledWith('t1', { doc: para('') });
  });

  it('opens the slash menu on "/", filters it, and replaces an empty line with the pick', async () => {
    const { ed, editorOf, markFresh } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    act(() => {
      editor.commands.focus();
    });
    type(editor, '/');
    await waitFor(() => expect(screen.getByRole('listbox', { name: 'Blocks' })).toBeTruthy());
    type(editor, 'film');
    await waitFor(() => expect(screen.getAllByRole('option')[0].textContent).toContain('Film'));
    key(editor, 'Enter');
    await waitFor(() =>
      expect(ed.tx.addBlock).toHaveBeenCalledWith(
        'row',
        { layout: 'film' },
        { parent: null, index: 0, before: 't1' },
      ),
    );
    expect(ed.tx.deleteBlock).toHaveBeenCalledWith('t1');
    await waitFor(() => expect(markFresh).toHaveBeenCalledWith('new'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('lists a subcollection’s names when "/" picks Subcollection, and links the one picked', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    act(() => {
      editor.commands.focus();
    });
    type(editor, '/subc');
    await waitFor(() => expect(screen.getAllByRole('option')[0].textContent).toBe('Subcollection'));
    key(editor, 'Enter');
    // The menu stays, with the names: the row's word is now what "/" filters by.
    await waitFor(() => expect(editor.getText()).toBe('/Subcollection '));
    await waitFor(() =>
      expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
        'CafésSubcollection',
      ]),
    );
    expect(ed.tx.addBlock).not.toHaveBeenCalled();
    key(editor, 'Enter');
    await waitFor(() =>
      expect(ed.tx.addBlock).toHaveBeenCalledWith(
        'link',
        { collection: 'c2' },
        { parent: null, index: 0, before: 't1' },
      ),
    );
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('turns the block into a style picked with the arrows, keeping the text before the "/"', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    act(() => {
      editor.commands.focus();
    });
    type(editor, 'Days /');
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    // Basic comes first (round 3): Text, then Heading.
    key(editor, 'ArrowDown');
    key(editor, 'Enter');
    await waitFor(() =>
      expect(ed.updateBlock).toHaveBeenCalledWith(
        't1',
        { doc: para('Days '), style: 'heading', checked: null },
        {},
      ),
    );
    expect(editor.getText()).toBe('Days ');
  });

  it('closes the slash menu on Escape and keeps the text', async () => {
    const { editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    act(() => {
      editor.commands.focus();
    });
    type(editor, '/x');
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    key(editor, 'Escape');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(editor.getText()).toBe('/x');
  });

  it('sends ⌘Z and ⇧⌘Z to the page, writing the typing first', async () => {
    vi.useFakeTimers();
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    type(editor, 'ok');
    key(editor, 'z', { ctrlKey: true });
    await act(async () => {});
    expect(ed.updateBlock).toHaveBeenCalledWith('t1', { doc: para('ok') }, { coalesce: true });
    expect(ed.undo).toHaveBeenCalledTimes(1);
    key(editor, 'Z', { ctrlKey: true, shiftKey: true, keyCode: 90 });
    await act(async () => {});
    expect(ed.redo).toHaveBeenCalledTimes(1);
  });

  it('pastes lines as blocks after this one, a short line above a list as its heading', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    act(() => {
      const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, 'clipboardData', {
        value: { getData: (k: string) => (k === 'text/plain' ? 'Plan\n- tram\n- tiles' : '') },
      });
      editor.view.dom.dispatchEvent(event);
    });
    await waitFor(() => expect(ed.tx.addBlocks).toHaveBeenCalledTimes(1));
    expect(ed.tx.updateBlock).toHaveBeenCalledWith('t1', {
      doc: para('Plan'),
      style: 'heading',
      checked: null,
      indent: null,
    });
    // Both lines in one go, right after this block (by its id).
    expect(ed.tx.addBlocks).toHaveBeenCalledWith(
      [
        { kind: 'text', props: { doc: para('tram'), style: 'bullet' } },
        { kind: 'text', props: { doc: para('tiles'), style: 'bullet' } },
      ],
      { parent: null, index: 1, after: 't1' },
    );
    expect(ed.tx.addBlock).not.toHaveBeenCalled();
  });

  it('pastes at most 2,000 blocks and says what it left out', async () => {
    const { ed, editorOf, appNotify } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    const text = Array.from({ length: 2_005 }, (_, n) => `line ${n}`).join('\n');
    act(() => {
      const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, 'clipboardData', {
        value: { getData: (k: string) => (k === 'text/plain' ? text : '') },
      });
      editor.view.dom.dispatchEvent(event);
    });
    await waitFor(() => expect(ed.tx.addBlocks).toHaveBeenCalledTimes(1));
    // The first line goes in this block, 1,999 after it: 2,000 in all.
    expect((ed.tx.addBlocks.mock.calls[0][0] as unknown[]).length).toBe(1_999);
    expect(appNotify).toHaveBeenCalledWith(
      t('page.paste.truncated', { max: (2000).toLocaleString(), count: 5 }),
    );
  });

  it('keeps its editor (and the caret) when the block changes style', () => {
    const { editorOf, rerender } = setup(textBlock('t1', { style: 'bullet', doc: para('Tram') }));
    const before = editorOf('t1');
    rerender([textBlock('t1', { doc: para('Tram') })]);
    rerender([textBlock('t1', { style: 'todo', checked: false, doc: para('Tram') })]);
    expect(editorOf('t1')).toBe(before);
    expect(before.isDestroyed).toBe(false);
  });

  it('puts a divider picked from the slash menu above an empty line and keeps the line', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    act(() => {
      editor.commands.focus();
    });
    type(editor, '/dots');
    await waitFor(() => expect(screen.getAllByRole('option')[0].textContent).toContain('Dots'));
    key(editor, 'Enter');
    await waitFor(() =>
      expect(ed.tx.addBlock).toHaveBeenCalledWith(
        'divider',
        { style: 'dots' },
        { parent: null, index: 0, before: 't1' },
      ),
    );
    expect(ed.tx.deleteBlock).not.toHaveBeenCalled();
  });

  it('keeps marks in what it writes', async () => {
    vi.useFakeTimers();
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('bold move') }));
    const editor = editorOf('t1');
    act(() => {
      editor.chain().setTextSelection({ from: 1, to: 5 }).toggleBold().run();
    });
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DELAY_MS + 10);
    });
    expect(ed.updateBlock).toHaveBeenCalledWith(
      't1',
      {
        doc: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' move' },
          ],
        },
      },
      { coalesce: true },
    );
  });

  it('keeps a selection for the Format panel, not for other page controls', () => {
    const { editorOf } = setup(textBlock('t1', { doc: para('Tram 28') }));
    const editor = editorOf('t1');
    // The page root carries data-inspector while the inspector is open; only its panel keeps it.
    const root = document.createElement('div');
    root.setAttribute('data-inspector', '');
    const header = document.createElement('button');
    const panel = document.createElement('aside');
    panel.setAttribute('data-inspector-panel', '');
    const field = document.createElement('input');
    panel.append(field);
    root.append(header, panel);
    document.body.append(root);
    const select = () =>
      act(() => {
        editor.chain().focus().setTextSelection({ from: 1, to: 5 }).run();
      });
    select();
    act(() => {
      fireEvent.blur(editor.view.dom, { relatedTarget: field });
    });
    expect(editor.state.selection.empty).toBe(false);
    select();
    act(() => {
      fireEvent.blur(editor.view.dom, { relatedTarget: header });
    });
    expect(editor.state.selection.empty).toBe(true);
    root.remove();
  });

  it('draws the format toolbar in the colors of its page, not the app theme', async () => {
    const { editorOf } = setup(textBlock('t1', { doc: para('Tram 28') }), [], {
      page: { colors: 'dark', doc: '#1d1b19', text: '#efe6da' },
    });
    const editor = editorOf('t1');
    act(() => {
      editor.chain().focus().setTextSelection({ from: 1, to: 5 }).run();
    });
    const bar = await screen.findByRole('toolbar', { name: 'Text formatting' });
    // A portal in document.body: the page's variables reach it only through its own attributes.
    expect(bar.closest('.page-doc')).toBeNull();
    const themed = bar.closest<HTMLElement>('[data-page-theme]');
    expect(themed).not.toBeNull();
    expect(themed!.getAttribute('data-colors')).toBe('dark');
    expect(themed!.hasAttribute('data-text')).toBe(true);
    expect(themed!.style.getPropertyValue('--page-doc')).toBe('#1d1b19');
    expect(themed!.style.getPropertyValue('--page-text')).toBe('#efe6da');
  });

  it('ties the slash menu to the editor for screen readers', async () => {
    const { editorOf } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    const dom = editor.view.dom;
    act(() => {
      editor.commands.focus();
    });
    expect(dom.getAttribute('aria-expanded')).toBeNull();
    type(editor, '/');
    const list = await screen.findByRole('listbox', { name: 'Blocks' });
    expect(dom.getAttribute('aria-expanded')).toBe('true');
    expect(dom.getAttribute('aria-controls')).toBe(list.id);
    expect(list.id).toBeTruthy();
    const options = screen.getAllByRole('option');
    expect(dom.getAttribute('aria-activedescendant')).toBe(options[0].id);
    key(editor, 'ArrowDown');
    await waitFor(() => expect(dom.getAttribute('aria-activedescendant')).toBe(options[1].id));
    expect(new Set(options.map((o) => o.id)).size).toBe(options.length);
    key(editor, 'Escape');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(dom.getAttribute('aria-expanded')).toBeNull();
    expect(dom.getAttribute('aria-controls')).toBeNull();
    expect(dom.getAttribute('aria-activedescendant')).toBeNull();
  });

  it('types keys pressed while Backspace joins the block above into that block', async () => {
    const { ed, editorOf, rerender, notify } = setup(textBlock('t1', { doc: para('Lisbon') }), [
      textBlock('t2', { doc: para('trip') }),
    ]);
    const merge = deferred<{ into: string; offset: number } | null>();
    ed.tx.mergeText.mockReturnValueOnce(merge.promise);
    const t2 = editorOf('t2');
    act(() => {
      t2.commands.focus();
    });
    caret(t2, 1);
    key(t2, 'Backspace');
    type(t2, 'xy');
    key(t2, 'Backspace');
    expect(t2.getText()).toBe('trip');
    await act(async () => {
      merge.resolve({ into: 't1', offset: 6 });
    });
    rerender([textBlock('t1', { doc: para('Lisbontrip') })]);
    // The Backspace pressed meanwhile is replayed after the "xy".
    await waitFor(() => expect(editorOf('t1').getText()).toBe('Lisbonxtrip'));
    expect(ed.tx.mergeText).toHaveBeenCalledTimes(1);
    expect(ed.updateBlock).not.toHaveBeenCalledWith('t2', expect.anything(), expect.anything());
    expect(notify).not.toHaveBeenCalled();
  });

  it('picks from the slash menu when a replayed "/" is followed by a replayed Enter', async () => {
    const { ed, editorOf } = setup(textBlock('t1', { doc: para('Lisbon') }), [
      textBlock('t2', { doc: para('trip') }),
    ]);
    const merge = deferred<{ into: string; offset: number } | null>();
    ed.tx.mergeText.mockReturnValueOnce(merge.promise);
    const t2 = editorOf('t2');
    act(() => {
      t2.commands.focus();
    });
    caret(t2, 1);
    key(t2, 'Backspace');
    type(t2, '/film');
    key(t2, 'Enter');
    // Nothing merged: the held keys are typed back into this block, in one go.
    await act(async () => {
      merge.resolve(null);
    });
    await waitFor(() =>
      expect([...ed.addBlock.mock.calls, ...ed.tx.addBlock.mock.calls]).toContainEqual([
        'row',
        { layout: 'film' },
        expect.anything(),
      ]),
    );
    expect(ed.splitText).not.toHaveBeenCalled();
  });

  it('types keys pressed while Enter splits the block into the new block', async () => {
    const { ed, editorOf, rerender } = setup(textBlock('t1', { doc: para('Alfama Baixa') }));
    const split = deferred<string>();
    ed.splitText.mockReturnValueOnce(split.promise);
    const t1 = editorOf('t1');
    act(() => {
      t1.commands.focus();
    });
    caret(t1, 7);
    key(t1, 'Enter');
    type(t1, 'z');
    expect(t1.getText()).toBe('Alfama');
    await act(async () => {
      split.resolve('split');
    });
    rerender([
      textBlock('t1', { doc: para('Alfama') }),
      textBlock('split', { doc: para(' Baixa') }),
    ]);
    await waitFor(() => expect(editorOf('split').getText()).toBe('z Baixa'));
    expect(t1.getText()).toBe('Alfama');
  });

  it('shows the whole text again when a split fails', async () => {
    const { ed, editorOf, notify } = setup(textBlock('t1', { doc: para('Alfama Baixa') }));
    ed.splitText.mockRejectedValueOnce(new Error('offline'));
    const t1 = editorOf('t1');
    caret(t1, 7);
    key(t1, 'Enter');
    await waitFor(() => expect(notify).toHaveBeenCalled());
    await waitFor(() => expect(t1.getText()).toBe('Alfama Baixa'));
  });

  it('does not write a line the slash menu replaced, nor keys typed meanwhile', async () => {
    const { ed, editorOf, rerender, notify } = setup(textBlock('t1', { doc: para('') }));
    const added = deferred<string>();
    ed.tx.addBlock.mockReturnValueOnce(added.promise);
    const editor = editorOf('t1');
    act(() => {
      editor.commands.focus();
    });
    type(editor, '/film');
    await waitFor(() => expect(screen.getAllByRole('option')[0].textContent).toContain('Film'));
    key(editor, 'Enter');
    type(editor, 'q');
    await act(async () => {
      added.resolve('new');
    });
    rerender([]);
    await act(async () => {});
    expect(ed.tx.deleteBlock).toHaveBeenCalledWith('t1');
    expect(ed.updateBlock).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('writes the typing again after a failed write', async () => {
    vi.useFakeTimers();
    const { ed, editorOf, notify } = setup(textBlock('t1', { doc: para('') }));
    ed.updateBlock.mockRejectedValueOnce(new Error('offline'));
    type(editorOf('t1'), 'Hi');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    });
    expect(ed.updateBlock).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS[0] + 10);
    });
    expect(ed.updateBlock).toHaveBeenCalledTimes(2);
    expect(ed.updateBlock).toHaveBeenLastCalledWith('t1', { doc: para('Hi') }, { coalesce: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS[RETRY_MS.length - 1] * 2);
    });
    expect(ed.updateBlock).toHaveBeenCalledTimes(2);
  });

  it('still retries a failed write after StrictMode remounts its effects', async () => {
    vi.useFakeTimers();
    const { ed, editorOf, notify } = setup(textBlock('t1', { doc: para('') }), [], {
      strict: true,
    });
    ed.updateBlock.mockRejectedValueOnce(new Error('offline'));
    type(editorOf('t1'), 'Hi');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    });
    expect(notify).toHaveBeenCalledTimes(1);
    const before = ed.updateBlock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS[0] + 10);
    });
    expect(ed.updateBlock.mock.calls.length).toBe(before + 1);
    expect(ed.updateBlock).toHaveBeenLastCalledWith('t1', { doc: para('Hi') }, { coalesce: true });
  });

  it('does not retry or warn when the block is gone as it unmounts', async () => {
    const { ed, editorOf, rerender, notify } = setup(textBlock('t1', { doc: para('') }));
    ed.updateBlock.mockRejectedValueOnce(new PageEditError('not_found'));
    type(editorOf('t1'), 'x');
    rerender([]);
    await act(async () => {});
    expect(ed.updateBlock).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('shows an undo to a doc it wrote lately once its later write came back', async () => {
    vi.useFakeTimers();
    const { editorOf, rerender } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    type(editor, 'a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    });
    rerender([textBlock('t1', { doc: para('a') })]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    type(editor, 'b');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    });
    rerender([textBlock('t1', { doc: para('ab') })]);
    // The page's undo, less than two seconds after "a" was written.
    rerender([textBlock('t1', { doc: para('a') })]);
    expect(editor.getText()).toBe('a');
  });

  it('ignores a late echo of an older write', async () => {
    vi.useFakeTimers();
    const { editorOf, rerender } = setup(textBlock('t1', { doc: para('') }));
    const editor = editorOf('t1');
    type(editor, 'a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    });
    type(editor, 'b');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 10);
    });
    rerender([textBlock('t1', { doc: para('a') })]);
    expect(editor.getText()).toBe('ab');
    rerender([textBlock('t1', { doc: para('ab') })]);
    expect(editor.getText()).toBe('ab');
  });
});

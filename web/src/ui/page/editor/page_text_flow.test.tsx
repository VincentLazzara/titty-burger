// @vitest-environment jsdom
// vitest:page_text_flow (E1–E4, docs/quality/2026-11-29-first-use.md): a page's text blocks as
// the user works them, through the real page editor on an offline account, with the page drawn
// again from the stored rows a moment after each edit (as the app's live rows do). The fixtures
// are the shape of the user's Notes tab: a list, an empty line, a heading and the list under it,
// so an ordering bug has blocks after the paste point to land among (the first-use review: the
// old tests pasted into a page of one block, with nothing after it).
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { offlineAccount, seed } from '@/test/account';
import { PageEditor } from '@/core/page/editor';
import { buildPage, type Page } from '@/core/page/model';
import { tabLayout } from '@/core/page/tabs';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { BlockList } from '../BlockList';
import { PageContext, placeAt, type PageContextValue } from '../context';
import { clearFocusRequests } from './focus';

// Each case builds a page and draws it with the real editors: slower than a unit test.
vi.setConfig({ testTimeout: 20_000 });

// Not under test here: the whiteboard (Excalidraw) and the notebook block are left out.
// The whiteboard stands in as a surface with two elements of its own (its pointer is its own).
vi.mock('../blocks/BoardBlock', async () => {
  const { createElement: h } = await import('react');
  return {
    BoardBlock: () =>
      h(
        'div',
        { 'data-block-kind': 'board', 'data-board': '' },
        h('div', { 'data-el': 'one' }, 'one'),
        h('div', { 'data-el': 'two' }, 'two'),
      ),
  };
});
vi.mock('../blocks/NotebookBlock', () => ({ NotebookBlock: () => null }));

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
});

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const para = (text: string) => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});

/** The user's notes as they pasted them into the Notes tab (2026-11-29). */
const CLOSET = [
  'Closet',
  '- Closet as the charging spot (for the vacuum (?)). Downstairs closet probably has no outlet',
  '- Downstairs: big broom plus a handheld broom',
  '- Maybe a second corded one (vacuum?) downstairs',
  '- Easy to grab, but not mounted on the doors',
  '- Use the open-door space for storage',
  '- Inside of door: something fun to see when it opens.',
  '- Maybe a bar theme inside with bar wallpaper',
  '- Candy jars: clear, not airtight, easy to open, filled with Skittles',
].join('\n');

interface Seeded {
  tab: string;
  ids: Record<string, string>;
}

/**
 * A page with tabs Overview and Notes; Notes holds "Under the Sink" and its three items, an
 * empty line, "Pantry" and its three items, the shape of the user's Notes tab.
 */
async function setup() {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    {
      entity: 'collections',
      row: { id: C, name: 'Organization', deleted_at: null, field_versions: {} },
    },
  ]);
  let current: Page = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  const editor = new PageEditor(account, C, () => current);
  const rebuild = async () => {
    current = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: [],
      members: [],
    });
    return current;
  };
  const ids: Record<string, string> = {};
  const overview = await editor.addBlock('tab', { name: 'Overview' }, {});
  await rebuild();
  const tab = await editor.addBlock('tab', { name: 'Notes' }, {});
  await rebuild();
  const lines: [string, Record<string, unknown>][] = [
    ['sink', { doc: para('Under the Sink') }],
    ['s1', { style: 'bullet', doc: para('Archive area: tools') }],
    ['s2', { style: 'bullet', doc: para('Everything there was forgotten') }],
    ['s3', { style: 'bullet', doc: para('Only needs: trash can') }],
    ['empty', { doc: para('') }],
    ['pantry', { doc: para('Pantry') }],
    ['p1', { style: 'bullet', doc: para('Two systems: Active and Refill') }],
    ['p2', { style: 'bullet', doc: para('Name: Refill, not Archive') }],
    ['p3', { style: 'bullet', doc: para('Active: oatmeal, macaroni, soups') }],
  ];
  for (const [name, props] of lines) {
    ids[name] = await editor.addBlock('text', props, { parent: tab });
    await rebuild();
  }
  await editor.addBlock('text', { doc: para('On the overview') }, { parent: overview });
  await rebuild();
  editor.history.clear();
  return { account, editor, rebuild, seeded: { tab, ids } as Seeded, page: () => current };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Draws the Notes tab with the real block list, the page drawn again after each edit. */
function draw(s: Setup) {
  const editors = new Map<string, Editor>();
  const notify = vi.fn();
  let setPageOut: (p: Page) => void = () => {};
  function Harness() {
    const [page, setPage] = useState(s.page());
    setPageOut = setPage;
    const chain = useRef<Promise<unknown>>(Promise.resolve());
    const waiters = useRef(new Set<() => void>());
    const pageRef = useRef(page);
    pageRef.current = page;
    const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
    const [fresh, setFresh] = useState<string | null>(null);
    useEffect(() => {
      for (const w of [...waiters.current]) w();
    }, [page]);
    const value = useMemo(() => {
      const blocks = page.byId.get(s.seeded.tab)?.children ?? [];
      return {
        collectionId: C,
        collection: null,
        page,
        editor: s.editor,
        blocks,
        tabs: tabLayout(page),
        cardsHere: false,
        activeTabId: s.seeded.tab,
        focusedBlockId,
        setFocusedBlockId,
        registerTextEditor: (id: string, e: Editor | null) =>
          e ? editors.set(id, e) : editors.delete(id),
        run: <T,>(fn: (e: PageEditor) => Promise<T>) => {
          const next = chain.current.then(() => fn(s.editor));
          chain.current = next.catch(() => undefined);
          // The live rows come back a moment after the write commits.
          void next.finally(() => setTimeout(() => void s.rebuild().then(setPage), 15));
          return next.catch(() => {
            notify();
            return undefined;
          });
        },
        insert: vi.fn(),
        whenPage: (test: (p: Page) => boolean) =>
          new Promise<boolean>((resolve) => {
            if (test(pageRef.current)) return resolve(true);
            const check = () => {
              if (test(pageRef.current)) {
                waiters.current.delete(check);
                resolve(true);
              }
            };
            waiters.current.add(check);
          }),
        fresh,
        markFresh: setFresh,
        clearFresh: () => setFresh(null),
        inspector: { show: vi.fn() },
      } as unknown as PageContextValue;
    }, [page, focusedBlockId, fresh]);
    return (
      <PageContext.Provider value={value}>
        <div className="page-doc">
          <BlockList />
        </div>
      </PageContext.Provider>
    );
  }
  const app = {
    library: { index: { children: () => [] } },
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <TipProvider>
        <Harness />
      </TipProvider>
    </AppContext.Provider>,
  );
  return {
    editorOf: (id: string) => editors.get(id)!,
    notify,
    /** Draws the page again from the stored rows (after an edit made outside the UI). */
    redraw: () => act(async () => setPageOut(await s.rebuild())),
  };
}

/** A paste as the browser sends it: a paste event whose clipboard holds `text` (and `html`). */
function paste(editor: Editor, text: string, html = '') {
  act(() => {
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (k: string) => (k === 'text/plain' ? text : k === 'text/html' ? html : ''),
      },
    });
    editor.view.dom.dispatchEvent(event);
  });
}

/** The Notes tab's blocks as stored, as [style, text]. */
async function notes(s: Setup) {
  const page = await s.rebuild();
  return (page.byId.get(s.seeded.tab)?.children ?? []).map((b) => {
    const doc = b.props.doc as { content?: { text?: string }[] } | undefined;
    return [
      (b.props.style as string | undefined) ?? 'body',
      (doc?.content ?? []).map((n) => n.text ?? '').join(''),
    ];
  });
}

/** Types as a user does: each character through the editor's text input, as typing reaches it. */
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

/** Focuses an editor as a click does; Tiptap focuses on the next animation frame. */
const focusIn = async (editor: Editor) => {
  act(() => void editor.commands.focus());
  await act(() => new Promise((r) => setTimeout(r, 5)));
};

const caretAt = (editor: Editor, pos: number) =>
  act(() => void editor.commands.setTextSelection(pos));

describe('pasting notes into a page with lists below (E1, E2)', () => {
  it('puts the user’s pasted notes, in order and together, in the empty line between two lists', async () => {
    const s = await setup();
    const ui = draw(s);
    await waitFor(() => expect(ui.editorOf(s.seeded.ids.empty)).toBeDefined());
    const empty = ui.editorOf(s.seeded.ids.empty);
    act(() => void empty.commands.focus());
    caretAt(empty, 1);
    paste(empty, CLOSET);
    await waitFor(async () => expect(await notes(s)).toHaveLength(17), { timeout: 3000 });
    expect(await notes(s)).toEqual([
      ['body', 'Under the Sink'],
      ['bullet', 'Archive area: tools'],
      ['bullet', 'Everything there was forgotten'],
      ['bullet', 'Only needs: trash can'],
      ['heading', 'Closet'],
      ...CLOSET.split('\n')
        .slice(1)
        .map((l) => ['bullet', l.slice(2)]),
      ['body', 'Pantry'],
      ['bullet', 'Two systems: Active and Refill'],
      ['bullet', 'Name: Refill, not Archive'],
      ['bullet', 'Active: oatmeal, macaroni, soups'],
    ]);
    // Every block of the tab has its own key: none ties (a tie sorts by id, not by the paste).
    const keys = (s.page().byId.get(s.seeded.tab)?.children ?? []).map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(ui.notify).not.toHaveBeenCalled();
    // One undo takes the whole paste back.
    await act(async () => void (await s.editor.undo()));
    expect((await notes(s)).map(([, t]) => t)).toEqual([
      'Under the Sink',
      'Archive area: tools',
      'Everything there was forgotten',
      'Only needs: trash can',
      '',
      'Pantry',
      'Two systems: Active and Refill',
      'Name: Refill, not Archive',
      'Active: oatmeal, macaroni, soups',
    ]);
  });

  it('splits a line pasted into mid-text: the text after the caret ends the last pasted line', async () => {
    const s = await setup();
    const ui = draw(s);
    await waitFor(() => expect(ui.editorOf(s.seeded.ids.pantry)).toBeDefined());
    const pantry = ui.editorOf(s.seeded.ids.pantry);
    act(() => void pantry.commands.focus());
    caretAt(pantry, 4); // "Pan|try"
    paste(
      pantry,
      'ic\n- oats\n- rice\nthe ',
      '<p>ic</p><ul><li>oats</li><li><strong>rice</strong></li></ul><p>the </p>',
    );
    await waitFor(async () => expect(await notes(s)).toHaveLength(12), { timeout: 3000 });
    const after = await notes(s);
    expect(after.slice(5, 10)).toEqual([
      ['body', 'Panic'],
      ['bullet', 'oats'],
      ['bullet', 'rice'],
      ['body', 'the try'],
      ['bullet', 'Two systems: Active and Refill'],
    ]);
    const rice = s.page().byId.get(s.seeded.tab)!.children[7];
    expect((rice.props.doc as { content: { marks?: unknown }[] }).content[0].marks).toEqual([
      { type: 'bold' },
    ]);
  });
});

describe('Enter and Backspace in lists (E3)', () => {
  it('leaves the list on Enter in an empty item, and Backspace deletes an empty line in one press', async () => {
    const s = await setup();
    const ui = draw(s);
    await waitFor(() => expect(ui.editorOf(s.seeded.ids.s3)).toBeDefined());
    const s3 = ui.editorOf(s.seeded.ids.s3);
    act(() => void s3.commands.focus());
    caretAt(s3, s3.state.doc.content.size - 1);
    // Enter at the end of an item: a new empty item of the same list.
    act(() => void fireEvent.keyDown(s3.view.dom, { key: 'Enter' }));
    await waitFor(async () => expect(await notes(s)).toHaveLength(10));
    expect((await notes(s))[4]).toEqual(['bullet', '']);
    // Enter in that empty item leaves the list: it is an empty line, not another bullet.
    const fresh = s.page().byId.get(s.seeded.tab)!.children[4].id;
    await waitFor(() => expect(ui.editorOf(fresh)).toBeDefined());
    act(() => void fireEvent.keyDown(ui.editorOf(fresh).view.dom, { key: 'Enter' }));
    await waitFor(async () => expect((await notes(s))[4]).toEqual(['body', '']));
    expect(await notes(s)).toHaveLength(10);
    // Backspace in the empty line deletes it, in one press, and the caret ends the item above.
    await waitFor(() => expect(ui.editorOf(fresh)).toBeDefined());
    const line = ui.editorOf(fresh);
    caretAt(line, 1);
    act(() => void fireEvent.keyDown(line.view.dom, { key: 'Backspace' }));
    await waitFor(async () => expect(await notes(s)).toHaveLength(9));
    await waitFor(() => expect(s3.isFocused).toBe(true));
    expect(s3.state.selection.from).toBe(s3.state.doc.content.size - 1);
  });

  it('deletes an empty list item on Backspace in one press, not two', async () => {
    const s = await setup();
    const ui = draw(s);
    const id = await s.editor.addBlock(
      'text',
      { style: 'bullet', doc: para('') },
      {
        parent: s.seeded.tab,
        index: 4,
      },
    );
    await ui.redraw();
    await waitFor(() => expect(ui.editorOf(id)).toBeDefined(), { timeout: 3000 });
    const item = ui.editorOf(id);
    act(() => void item.commands.focus());
    caretAt(item, 1);
    act(() => void fireEvent.keyDown(item.view.dom, { key: 'Backspace' }));
    await waitFor(async () => expect(s.page().byId.has(id)).toBe(false));
    expect(await notes(s)).toHaveLength(9);
  });

  // Round 2: Backspace in an empty nested item deleted it; it moves out a level first.
  it('moves an empty nested item out a level on Backspace, keeping the caret in it', async () => {
    const s = await setup();
    const ui = draw(s);
    const id = await s.editor.addBlock(
      'text',
      { style: 'bullet', indent: 1, doc: para('') },
      { parent: s.seeded.tab, index: 4 },
    );
    await ui.redraw();
    await waitFor(() => expect(ui.editorOf(id)).toBeDefined(), { timeout: 3000 });
    const item = ui.editorOf(id);
    act(() => void item.commands.focus());
    caretAt(item, 1);
    act(() => void fireEvent.keyDown(item.view.dom, { key: 'Backspace' }));
    await waitFor(() => expect(s.page().byId.get(id)?.props.indent).toBeUndefined());
    expect(s.page().byId.get(id)?.props.style).toBe('bullet');
    expect(await notes(s)).toHaveLength(10);
    expect(item.isFocused).toBe(true);
  });

  it('nests a list item with Tab under the item above, and Shift-Tab brings it back', async () => {
    const s = await setup();
    const ui = draw(s);
    await waitFor(() => expect(ui.editorOf(s.seeded.ids.s2)).toBeDefined());
    const s2 = ui.editorOf(s.seeded.ids.s2);
    act(() => void s2.commands.focus());
    act(() => void fireEvent.keyDown(s2.view.dom, { key: 'Tab' }));
    await waitFor(async () => expect(s.page().byId.get(s.seeded.ids.s2)?.props.indent).toBe(1));
    // Not deeper than one level under the item above.
    act(() => void fireEvent.keyDown(s2.view.dom, { key: 'Tab' }));
    await new Promise((r) => setTimeout(r, 60));
    expect(s.page().byId.get(s.seeded.ids.s2)?.props.indent).toBe(1);
    act(() => void fireEvent.keyDown(s2.view.dom, { key: 'Tab', shiftKey: true }));
    await waitFor(async () => {
      await s.rebuild();
      expect(s.page().byId.get(s.seeded.ids.s2)?.props.indent).toBeUndefined();
    });
  });
});

describe('selecting several blocks (E4)', () => {
  const selected = () =>
    [...document.querySelectorAll<HTMLElement>('[data-block][data-selected]')].map(
      (el) => el.dataset.block,
    );
  const field = () => document.querySelector<HTMLTextAreaElement>('[data-block-selection]')!;

  it('grows a selection with Shift-arrows at a block’s edge and deletes it in one undo step', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.s1)).toBeDefined());
    const s1 = ui.editorOf(ids.s1);
    await focusIn(s1);
    caretAt(s1, s1.state.doc.content.size - 1);
    act(() => void fireEvent.keyDown(s1.view.dom, { key: 'ArrowDown', shiftKey: true }));
    await waitFor(() => expect(selected()).toEqual([ids.s1, ids.s2]));
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().getAttribute('aria-label')).toBe('2 blocks selected');
    fireEvent.keyDown(field(), { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(selected()).toEqual([ids.s1, ids.s2, ids.s3]));
    fireEvent.keyDown(field(), { key: 'Backspace' });
    await waitFor(async () => expect(await notes(s)).toHaveLength(6));
    expect((await notes(s)).map(([, t]) => t).slice(0, 2)).toEqual(['Under the Sink', '']);
    // The caret ends the text above.
    await waitFor(() => expect(ui.editorOf(ids.sink).isFocused).toBe(true));
    await act(async () => void (await s.editor.undo()));
    expect(await notes(s)).toHaveLength(9);
  });

  it('selects every block on ⌘A twice and copies them as Markdown', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.pantry)).toBeDefined());
    const pantry = ui.editorOf(ids.pantry);
    await focusIn(pantry);
    caretAt(pantry, 2);
    // The first ⌘A selects the block's text, the second every block.
    act(() => void fireEvent.keyDown(pantry.view.dom, { key: 'a', ctrlKey: true }));
    expect(selected()).toEqual([]);
    act(() => void fireEvent.keyDown(pantry.view.dom, { key: 'a', ctrlKey: true }));
    await waitFor(() => expect(selected()).toHaveLength(9));
    const data = new Map<string, string>();
    fireEvent.copy(field(), {
      clipboardData: { setData: (k: string, v: string) => data.set(k, v), getData: () => '' },
    });
    expect(data.get('text/plain')).toBe(
      [
        'Under the Sink',
        '- Archive area: tools',
        '- Everything there was forgotten',
        '- Only needs: trash can',
        '',
        'Pantry',
        '- Two systems: Active and Refill',
        '- Name: Refill, not Archive',
        '- Active: oatmeal, macaroni, soups',
      ].join('\n'),
    );
    expect(data.get('text/html')).toContain('<ul><li>Archive area: tools</li>');
  });

  it('selects blocks with a drag from one into another, and typing replaces them', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.p1)).toBeDefined());
    const at = (id: string) => document.querySelector(`[data-block="${id}"] .page-rich`)!;
    let over: Element = at(ids.p1);
    document.elementFromPoint = () => over;
    fireEvent.pointerDown(at(ids.p1), { button: 0, buttons: 1, pointerType: 'mouse' });
    over = at(ids.p3);
    fireEvent.pointerMove(document, { buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(document);
    await waitFor(() => expect(selected()).toEqual([ids.p1, ids.p2, ids.p3]));
    fireEvent.keyDown(field(), { key: 'R' });
    await waitFor(async () => expect(await notes(s)).toHaveLength(7));
    expect((await notes(s)).slice(5)).toEqual([
      ['body', 'Pantry'],
      ['body', 'R'],
    ]);
  });

  it('selects from the block with the caret to a Shift-clicked one, and a paste replaces them', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.s2)).toBeDefined());
    const at = (id: string) => document.querySelector(`[data-block="${id}"] .page-rich`)!;
    fireEvent.pointerDown(at(ids.s2), { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(document);
    await waitFor(() =>
      expect(document.querySelector(`[data-block="${ids.s2}"][data-focused]`)).not.toBeNull(),
    );
    fireEvent.pointerDown(at(ids.s3), { button: 0, shiftKey: true, pointerType: 'mouse' });
    await waitFor(() => expect(selected()).toEqual([ids.s2, ids.s3]));
    fireEvent.paste(field(), {
      clipboardData: {
        getData: (k: string) => (k === 'text/plain' ? '- one\n- two\n- three' : ''),
      },
    });
    await waitFor(async () => expect(await notes(s)).toHaveLength(10));
    expect((await notes(s)).slice(1, 5)).toEqual([
      ['bullet', 'Archive area: tools'],
      ['bullet', 'one'],
      ['bullet', 'two'],
      ['bullet', 'three'],
    ]);
  });

  it('ends the selection on Escape or a click, and nests list items together with Tab', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.p2)).toBeDefined());
    const at = (id: string) => document.querySelector(`[data-block="${id}"] .page-rich`)!;
    fireEvent.pointerDown(at(ids.p2), { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(document);
    await waitFor(() =>
      expect(document.querySelector(`[data-block="${ids.p2}"][data-focused]`)).not.toBeNull(),
    );
    fireEvent.pointerDown(at(ids.p3), { button: 0, shiftKey: true, pointerType: 'mouse' });
    await waitFor(() => expect(selected()).toEqual([ids.p2, ids.p3]));
    fireEvent.keyDown(field(), { key: 'Tab' });
    await waitFor(async () => {
      const page = await s.rebuild();
      expect(page.byId.get(ids.p2)?.props.indent).toBe(1);
      expect(page.byId.get(ids.p3)?.props.indent).toBe(1);
    });
    fireEvent.keyDown(field(), { key: 'Escape' });
    await waitFor(() => expect(selected()).toEqual([]));
  });
});

describe('to-do and numbered lists, and keys typed while a line saves (E1, AU-5)', () => {
  /** Adds a list after the Pantry items and draws it; returns its ids. */
  async function list(s: Setup, ui: ReturnType<typeof draw>, style: string, texts: string[]) {
    const out: string[] = [];
    for (const t of texts) {
      out.push(
        await s.editor.addBlock(
          'text',
          { style, doc: para(t), ...(style === 'todo' ? { checked: false } : {}) },
          { parent: s.seeded.tab },
        ),
      );
    }
    await ui.redraw();
    await waitFor(() => expect(ui.editorOf(out[0])).toBeDefined());
    return out;
  }

  it.each(['todo', 'number'])(
    'pastes lines at the start of the first %s item as items of that list, in order',
    async (style) => {
      // The audit's case: "x1\nx2\nx3" at the start of the first of several to-dos gave x1, x2,
      // t, x3one, with their styles mixed.
      const s = await setup();
      const ui = draw(s);
      const ids = await list(s, ui, style, ['one', 'two', 'three']);
      const first = ui.editorOf(ids[0]);
      await focusIn(first);
      caretAt(first, 1);
      paste(first, 'x1\nx2\nx3');
      await waitFor(async () => expect(await notes(s)).toHaveLength(14));
      expect((await notes(s)).slice(9)).toEqual([
        [style, 'x1'],
        [style, 'x2'],
        [style, 'x3one'],
        [style, 'two'],
        [style, 'three'],
      ]);
      // The caret is where the paste ends, before "one".
      const x3 = s.page().byId.get(s.seeded.tab)!.children[11].id;
      await waitFor(() => expect(ui.editorOf(x3)?.isFocused).toBe(true));
      expect(ui.editorOf(x3).state.selection.from).toBe(3);
    },
  );

  it('keeps a Tab and the letters typed right after Enter, while the split saves', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.s3)).toBeDefined());
    const s3 = ui.editorOf(ids.s3);
    await focusIn(s3);
    caretAt(s3, s3.state.doc.content.size - 1);
    // Enter, Tab and "child" before the split has saved.
    act(() => void fireEvent.keyDown(s3.view.dom, { key: 'Enter' }));
    act(() => void fireEvent.keyDown(s3.view.dom, { key: 'Tab' }));
    type(s3, 'child');
    await waitFor(async () => expect((await notes(s))[4]).toEqual(['bullet', 'child']));
    await waitFor(async () => {
      const page = await s.rebuild();
      expect(page.byId.get(s.seeded.tab)!.children[4].props.indent).toBe(1);
    });
    expect((await notes(s))[3]).toEqual(['bullet', 'Only needs: trash can']);
  });

  it('keeps a paste made right after Enter, while the split saves', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.s3)).toBeDefined());
    const s3 = ui.editorOf(ids.s3);
    await focusIn(s3);
    caretAt(s3, s3.state.doc.content.size - 1);
    act(() => void fireEvent.keyDown(s3.view.dom, { key: 'Enter' }));
    paste(s3, 'Hooks\nBins');
    await waitFor(async () => expect(await notes(s)).toHaveLength(11));
    expect((await notes(s)).slice(3, 7)).toEqual([
      ['bullet', 'Only needs: trash can'],
      ['bullet', 'Hooks'],
      ['bullet', 'Bins'],
      ['body', ''],
    ]);
  });

  it('keeps Tab in a plain line: the focus stays and nothing is lost', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.pantry)).toBeDefined());
    const pantry = ui.editorOf(ids.pantry);
    await focusIn(pantry);
    let kept = true;
    act(() => {
      kept = fireEvent.keyDown(pantry.view.dom, { key: 'Tab' });
    });
    // The browser's own Tab (to the block's buttons) is prevented.
    expect(kept).toBe(false);
    expect(pantry.isFocused).toBe(true);
    caretAt(pantry, pantry.state.doc.content.size - 1);
    type(pantry, ' closet');
    expect(pantry.getText()).toBe('Pantry closet');
  });
});

describe('review checks (2026-11-29)', () => {
  const selected = () =>
    [...document.querySelectorAll<HTMLElement>('[data-block][data-selected]')].map(
      (el) => el.dataset.block,
    );
  const rich = (id: string) => document.querySelector(`[data-block="${id}"] .page-rich`)!;

  it('leaves a drag from a block’s handle to dnd-kit, and a selection inside one block to the text', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.p1)).toBeDefined());
    // From the handle over another block: a block move, not a selection.
    const handle = document.querySelector(`[data-block="${ids.p1}"] [data-drag-handle]`)!;
    let over: Element = rich(ids.p3);
    document.elementFromPoint = () => over;
    fireEvent.pointerDown(handle, { button: 0, buttons: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(document, { buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(document);
    expect(selected()).toEqual([]);
    // Within one block: the text's own selection.
    over = rich(ids.p2);
    fireEvent.pointerDown(rich(ids.p2), { button: 0, buttons: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(document, { buttons: 1, clientX: 9, clientY: 5 });
    fireEvent.pointerUp(document);
    await new Promise((r) => setTimeout(r, 30));
    expect(selected()).toEqual([]);
  });

  it('types keys pressed during two quick splits once each, each in its own new line', async () => {
    const s = await setup();
    const ui = draw(s);
    const { ids } = s.seeded;
    await waitFor(() => expect(ui.editorOf(ids.s3)).toBeDefined());
    const s3 = ui.editorOf(ids.s3);
    await focusIn(s3);
    caretAt(s3, s3.state.doc.content.size - 1);
    act(() => void fireEvent.keyDown(s3.view.dom, { key: 'Enter' }));
    type(s3, 'abc');
    act(() => void fireEvent.keyDown(s3.view.dom, { key: 'Enter' }));
    type(s3, 'de');
    // The typing is written 400 ms after it rests.
    await waitFor(async () => expect((await notes(s))[5]?.[1]).toBe('de'), { timeout: 3000 });
    expect(await notes(s)).toHaveLength(11);
    const texts = (await notes(s)).map(([, t]) => t);
    expect(texts.slice(3, 6)).toEqual(['Only needs: trash can', 'abc', 'de']);
    expect(texts.filter((t) => t.includes('abc') || (t.includes('de') && t.length === 2))).toEqual([
      'abc',
      'de',
    ]);
  });

  it('turns an index in the blocks shown into a place by neighbour ids', () => {
    const shown = [{ id: 'a' }, { id: 'b' }];
    expect(placeAt(shown, 't', 0)).toEqual({ parent: 't', index: 0, before: 'a' });
    expect(placeAt(shown, 't', 2)).toEqual({ parent: 't', index: 2, after: 'b' });
    expect(placeAt([], null, 0)).toEqual({ parent: null, index: 0 });
  });
});

describe('surfaces that own their pointer (the whiteboard agent, 2026-11-29)', () => {
  const selected = () =>
    [...document.querySelectorAll<HTMLElement>('[data-block][data-selected]')].map(
      (el) => el.dataset.block,
    );
  const field = () => document.querySelector<HTMLTextAreaElement>('[data-block-selection]')!;

  async function withBoard() {
    const s = await setup();
    const ui = draw(s);
    const board = await s.editor.addBlock(
      'board',
      { title: 'Plan' },
      {
        parent: s.seeded.tab,
        after: s.seeded.ids.p3,
      },
    );
    await ui.redraw();
    await waitFor(() => expect(document.querySelector(`[data-block="${board}"]`)).not.toBeNull());
    const el = (name: string) =>
      document.querySelector(`[data-block="${board}"] [data-el="${name}"]`)!;
    return { s, ui, board, el };
  }

  it('leaves a Shift-click on a board’s elements to the board: no block range, no focus taken', async () => {
    const { s, el } = await withBoard();
    const p3 = document.querySelector(`[data-block="${s.seeded.ids.p3}"] .page-rich`)!;
    fireEvent.pointerDown(p3, { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(document);
    fireEvent.pointerDown(el('one'), { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(document);
    const kept = fireEvent.pointerDown(el('two'), {
      button: 0,
      shiftKey: true,
      pointerType: 'mouse',
    });
    fireEvent.pointerUp(document);
    await new Promise((r) => setTimeout(r, 30));
    // Not prevented: the board gets its Shift-click and adds the element to its selection.
    expect(kept).toBe(true);
    expect(selected()).toEqual([]);
    expect(document.activeElement).not.toBe(field());
  });

  it('leaves a marquee that starts on the board and leaves it to the board', async () => {
    const { s, el } = await withBoard();
    const p2 = document.querySelector(`[data-block="${s.seeded.ids.p2}"] .page-rich`)!;
    document.elementFromPoint = () => p2;
    fireEvent.pointerDown(el('one'), { button: 0, buttons: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(document, { buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(document);
    await new Promise((r) => setTimeout(r, 30));
    expect(selected()).toEqual([]);
  });

  it('still grows a range on a Shift-click at a block’s handle, the board’s too', async () => {
    const { s, board } = await withBoard();
    const p3 = document.querySelector(`[data-block="${s.seeded.ids.p3}"] .page-rich`)!;
    fireEvent.pointerDown(p3, { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(document);
    await waitFor(() =>
      expect(
        document.querySelector(`[data-block="${s.seeded.ids.p3}"][data-focused]`),
      ).not.toBeNull(),
    );
    const handle = document.querySelector(`[data-block="${board}"] [data-drag-handle]`)!;
    fireEvent.pointerDown(handle, { button: 0, shiftKey: true, pointerType: 'mouse' });
    await waitFor(() => expect(selected()).toEqual([s.seeded.ids.p3, board]));
  });
});

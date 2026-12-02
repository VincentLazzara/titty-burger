// @vitest-environment jsdom
// vitest:notebook_editor (WP-10.25, R-29 to R-32, 07 §4.7, ADR-0017): the notebook's slash menu
// offers only Markdown-backed blocks; Markdown shortcuts make headings, lists and to-dos; each
// formatting operation of tools/fixtures/note-format-cases.json writes SaverCore's markers; opening
// and closing a note writes nothing and an edit leaves the other blocks byte for byte; a pasted
// picture is saved as a `note_image` asset and its reference written; the header says "Saving…"
// then "Saved", which fades after 1.2 s; a conflict shows both versions with Keep and Combine.
import 'fake-indexeddb/auto';
import { File as NodeFile } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { offlineAccount } from '@/test/account';
import { undoKeyHandedOn } from '@/ui/library/undo';
import { applyStyle, currentStyle, notebookSlashItems } from './blocks';
import { SAVED_SHOWN_MS } from './Notebook';
import {
  key,
  mountNotebook,
  noteItem,
  pasteFiles,
  pause,
  posOf,
  stubLayout,
  type,
} from './test_kit';

beforeEach(() => {
  stubLayout();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const lastBody = (editNote: ReturnType<typeof mountNotebook>['editNote']) =>
  editNote.mock.calls.at(-1)?.[1];

describe('the slash menu', () => {
  it('offers only what Markdown holds', () => {
    const ids = notebookSlashItems().map((i) => i.id);
    expect(ids).toEqual([
      'style-title',
      'style-subtitle',
      'style-heading',
      'style-strong',
      'style-body',
      'style-todo',
      'style-bullet',
      'style-number',
      'style-quote',
      'insert-code',
      'insert-divider',
      'insert-image',
      'insert-sketch',
    ]);
    for (const banned of ['caption', 'callout', 'color', 'row', 'board', 'tab', 'link-'])
      expect(ids.some((id) => id.includes(banned))).toBe(false);
  });

  it('opens on "/" and inserts the picked block', async () => {
    const { editor, editNote } = mountNotebook(noteItem('n1', 'Trip'));
    const ed = editor();
    act(() => void ed.commands.setTextSelection(ed.state.doc.content.size - 1));
    act(() => void ed.commands.splitBlock());
    type(ed, '/divi');
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(screen.getAllByRole('option')[0].textContent).toContain('Divider');
    key(ed, 'Enter');
    expect(screen.queryByRole('listbox')).toBeNull();
    await pause();
    expect(lastBody(editNote)).toBe('Trip\n\n---');
  });
});

describe('Markdown shortcuts', () => {
  it('make headings, lists and to-dos, written as SaverCore writes them', async () => {
    const { editor, editNote } = mountNotebook(noteItem('n1', ''));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    type(ed, '# Packing');
    act(() => void ed.commands.splitBlock());
    type(ed, '- socks');
    act(() => void ed.commands.splitListItem('listItem'));
    act(() => void ed.commands.liftListItem('listItem'));
    type(ed, '[] call the framer');
    await pause();
    // A to-do right under a bullet is the next line of the list, as the Mac writes it.
    expect(lastBody(editNote)).toBe('# Packing\n\n- socks\n- [ ] call the framer');
    expect(currentStyle(ed)).toBe('todo');
  });
});

interface FormatCase {
  id: string;
  text: string;
  web?: { op: string; from: number; to: number; level?: number; href?: string }[];
  expected: string;
}

const HEADING = ['body', 'title', 'subtitle', 'heading', 'strong'] as const;

/** One toolbar or menu operation, on offsets of the text the user sees. */
function apply(ed: Editor, op: NonNullable<FormatCase['web']>[number]) {
  const from = posOf(ed, op.from);
  const to = posOf(ed, op.to);
  act(() => void ed.commands.setTextSelection({ from, to }));
  const toggle = (style: Parameters<typeof applyStyle>[1]) =>
    act(() => void applyStyle(ed, currentStyle(ed) === style ? 'body' : style));
  const c = () => ed.chain().focus();
  switch (op.op) {
    case 'bold':
      return act(() => void c().toggleBold().run());
    case 'italic':
      return act(() => void c().toggleItalic().run());
    case 'strike':
      return act(() => void c().toggleStrike().run());
    case 'code':
      return act(() => void c().toggleCode().run());
    case 'link':
      return act(() => void c().setMark('link', { href: op.href }).run());
    case 'heading':
      return toggle(HEADING[op.level!]);
    case 'bullets':
      return toggle('bullet');
    case 'numbers':
      return toggle('number');
    case 'todo':
      return toggle('todo');
    case 'quote':
      return toggle('quote');
    case 'code_block':
      return act(() => void c().toggleCodeBlock().run());
    case 'divider':
      return act(() => void c().setHorizontalRule().run());
    case 'check': {
      let at = -1;
      ed.state.doc.descendants((n, pos) => {
        if (n.type.name === 'taskItem' && at < 0) at = pos;
      });
      return act(() =>
        ed.view.dispatch(ed.state.tr.setNodeMarkup(at, undefined, { checked: true })),
      );
    }
    default:
      throw new Error(`unknown op ${op.op}`);
  }
}

describe('formatting writes the fixture markers', () => {
  // jsdom's import.meta.url is not a file URL: the fixture is found from the package (web/).
  const fixture = resolve(process.cwd(), '../tools/fixtures/note-format-cases.json');
  const cases = (JSON.parse(readFileSync(fixture, 'utf8')) as { cases: FormatCase[] }).cases.filter(
    (c) => c.web,
  );
  it('has cases', () => expect(cases.length).toBeGreaterThanOrEqual(20));
  for (const c of cases) {
    it(c.id, async () => {
      const { editor, editNote, unmount } = mountNotebook(noteItem('n1', c.text));
      for (const op of c.web!) apply(editor(), op);
      await pause();
      expect(lastBody(editNote)).toBe(c.expected);
      unmount();
    });
  }
});

describe('untouched text', () => {
  const MAC = 'Groceries\n* eggs\n*  milk\n\nCall Ana\nabout Sunday\n\n\nend  ';

  it('is not written when a note is opened and closed', async () => {
    const { editNote, unmount } = mountNotebook(noteItem('n1', MAC));
    await pause();
    unmount();
    await pause();
    expect(editNote).not.toHaveBeenCalled();
  });

  it('stays byte for byte when another block is edited, lines and all', async () => {
    const { editor, editNote } = mountNotebook(noteItem('n1', MAC));
    const ed = editor();
    // "about Sunday" is the second line of the "Call Ana" paragraph.
    act(
      () =>
        void ed.commands.setTextSelection(
          posOf(ed, 'Groceries'.length + 'eggs'.length + 'milk'.length + 'Call Ana'.length),
        ),
    );
    type(ed, '!');
    await pause();
    expect(lastBody(editNote)).toBe(MAC.replace('Call Ana', 'Call Ana!'));
  });

  it('becomes the base after its own save, so the next save writes only the change', async () => {
    const { editor, editNote, rerender } = mountNotebook(noteItem('n1', 'one\n\ntwo'));
    const ed = editor();
    act(() => void ed.commands.setTextSelection(posOf(ed, 3)));
    type(ed, '!');
    await pause();
    expect(lastBody(editNote)).toBe('one!\n\ntwo');
    rerender(noteItem('n1', 'one!\n\ntwo'));
    act(() => void ed.commands.setTextSelection(posOf(ed, 7)));
    type(ed, '?');
    await pause();
    expect(lastBody(editNote)).toBe('one!\n\ntwo?');
  });

  it("shows another device's change when nothing is waiting here", () => {
    const { editor, rerender } = mountNotebook(noteItem('n1', 'from here'));
    rerender(noteItem('n1', '# from the Mac'));
    expect(editor().getText()).toBe('from the Mac');
    expect(editor().state.doc.firstChild?.type.name).toBe('heading');
  });
});

describe('pictures', () => {
  it('a pasted picture is saved as a note_image of the item and its line is written', async () => {
    // IndexedDB (fake-indexeddb) runs on real timers.
    vi.useRealTimers();
    const { account } = await offlineAccount(uuid7());
    const id = uuid7();
    const editNote = vi.fn(async (_id: string, body: string) => {
      void body;
      return 'rev';
    });
    const { editor } = mountNotebook(noteItem(id, 'Trip'), {
      app: { account: Object.assign(account, { editNote }) },
    });
    const ed = editor();
    act(() => void ed.commands.setTextSelection(ed.state.doc.content.size - 1));
    const png = new NodeFile([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], 'beach.png', {
      type: 'image/png',
    }) as unknown as File;
    expect(pasteFiles(ed, [png])).toBe(true);
    await vi.waitFor(async () => {
      const rows = (await account.store.rows('assets')).filter((a) => a.item_id === id);
      expect(rows).toHaveLength(1);
    });
    const [asset] = (await account.store.rows('assets')).filter((a) => a.item_id === id);
    expect(asset).toMatchObject({ role: 'note_image', bucket: 'originals', mime: 'image/png' });
    expect([...((await account.store.getBytes(asset.id)) ?? [])]).toEqual([
      137, 80, 78, 71, 1, 2, 3,
    ]);
    await vi.waitFor(() =>
      expect(editNote).toHaveBeenLastCalledWith(id, `Trip\n\n![Photo](saver-asset:${asset.id})`),
    );
  });

  it('shows a labelled placeholder, never another picture, for an asset the item does not have', () => {
    mountNotebook(noteItem('n1', '![Photo](saver-asset:0190f0a0-1c2d-7e3f-8a4b-5c6d7e8f9a01)'));
    expect(screen.getByRole('img', { name: 'Loading picture' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(4000));
    expect(screen.getByRole('img', { name: 'Picture not available' })).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });
});

// AU-9 (audit 2026-11-29, round 2): a note whose first line is a heading opened with an empty
// "Untitled" title above that heading. The heading is the title.
describe('the title', () => {
  const titleField = (c: HTMLElement) =>
    c.querySelector<HTMLTextAreaElement>('[data-notebook-title]');

  it('is the first line when that is a heading and the note has no title of its own', () => {
    const { container, editor } = mountNotebook(noteItem('n1', '# Groceries\n\n- eggs\n- milk'));
    expect(titleField(container)).toBeNull();
    const first = editor().view.dom.firstElementChild!;
    expect([first.tagName, first.textContent]).toEqual(['H1', 'Groceries']);
    cleanup();
    const sub = mountNotebook(noteItem('n2', '## Week 2\n\nPlan'));
    expect(titleField(sub.container)).toBeNull();
  });

  it('is the note’s own title when it has one, heading or not', () => {
    const { container } = mountNotebook(noteItem('n3', '# Groceries', { title: 'Shopping' }));
    expect(titleField(container)?.value).toBe('Shopping');
  });

  it('is an empty field to name the note when its first line is not a heading', () => {
    const { container } = mountNotebook(noteItem('n4', 'socks\nchargers'));
    expect(titleField(container)?.value).toBe('');
    expect(titleField(container)?.placeholder).toBe('Untitled');
    cleanup();
    const blank = mountNotebook(noteItem('n5', '   ', { title: '  ' }));
    expect(titleField(blank.container)).not.toBeNull();
  });

  it('stays put while a heading is typed into an untitled note (nothing jumps)', () => {
    const { container, editor } = mountNotebook(noteItem('n6', ''));
    const ed = editor();
    act(() => void ed.commands.focus());
    type(ed, '# Plan');
    expect(ed.view.dom.querySelector('h1')?.textContent).toBe('Plan');
    expect(titleField(container)).not.toBeNull();
  });

  // Round 2 review (2026-11-29): the choice was made once, as the note opened, so a title given
  // on another device stayed hidden, and a note whose heading was taken away had no field to name
  // it until it was opened again.
  it('shows a title given since, on another device', () => {
    const { container, rerender } = mountNotebook(noteItem('n7', '# Groceries\n\n- eggs'));
    expect(titleField(container)).toBeNull();
    rerender(noteItem('n7', '# Groceries\n\n- eggs', { title: 'Shopping' }));
    expect(titleField(container)?.value).toBe('Shopping');
  });

  it('comes back once the heading is gone and the text is left, not while typing', () => {
    const { container, editor } = mountNotebook(noteItem('n8', '# Groceries\n\n- eggs'));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    act(() => void ed.commands.setParagraph());
    expect(ed.view.dom.firstElementChild?.tagName).toBe('P');
    expect(titleField(container)).toBeNull();
    act(() => void fireEvent.blur(ed.view.dom));
    expect(titleField(container)?.placeholder).toBe('Untitled');
    // Once there it stays, heading or not (nothing jumps away).
    act(() => void ed.commands.setHeading({ level: 1 }));
    act(() => void fireEvent.blur(ed.view.dom));
    expect(titleField(container)).not.toBeNull();
  });

  it('stays hidden when the text is left with its heading still first', () => {
    const { container, editor } = mountNotebook(noteItem('n9', '# Groceries\n\n- eggs'));
    const ed = editor();
    act(() => void ed.commands.focus('end'));
    type(ed, ' too');
    act(() => void fireEvent.blur(ed.view.dom));
    expect(titleField(container)).toBeNull();
  });
});

// Round 2 review (2026-11-29): "Move into notebook" leaves the caret in the new notebook page of a
// collection page. Its own history is empty, so ⌘Z there did nothing while the toast offered
// Undo. ProseMirror prevents ⌘Z's default in its text whether or not it undid anything (it keeps
// the browser's own undo out), so a page's editor (`embed`) hands on a key its history has no step
// for with a mark (handOnUndoKey), and the page's ⌘Z takes it (CollectionPage, undo.ts rule 1).
describe('⌘Z in a notebook page of a collection page', () => {
  // As the browser sends it, with its key code, so ProseMirror's own guard runs as in Firefox.
  const ctrlZ = (ed: Editor) => {
    let handed: boolean | null = null;
    const hear = (e: Event) => void (handed = undoKeyHandedOn(e));
    window.addEventListener('keydown', hear);
    fireEvent.keyDown(ed.view.dom, { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true });
    window.removeEventListener('keydown', hear);
    return handed;
  };

  it('hands on a ⌘Z it has no step for, and keeps one it undoes', () => {
    const { editor } = mountNotebook(noteItem('u1', 'Wine bar'), { variant: 'embed' });
    const ed = editor();
    expect(ctrlZ(ed)).toBe(true);
    act(() => void ed.commands.focus('end'));
    type(ed, '!');
    expect(ed.getText()).toBe('Wine bar!');
    expect(ctrlZ(ed)).toBe(false);
    expect(ed.getText()).toBe('Wine bar');
    expect(ctrlZ(ed)).toBe(true);
  });

  // Its text arriving from the store (a page just moved in lands after the editor opens; another
  // device's change) was a step of its own history: ⌘Z undid that load, invisibly or, after
  // another device's change, by putting the old text back and saving it. It is no step now.
  it('has no step for text that arrived from the store: ⌘Z there neither takes it back nor is kept', () => {
    const { editor, rerender } = mountNotebook(noteItem('u2', 'Wine bar'), { variant: 'embed' });
    act(() => void rerender(noteItem('u2', 'Wine bar on Rua da Rosa')));
    const ed = editor();
    expect(ed.getText()).toBe('Wine bar on Rua da Rosa');
    expect(ctrlZ(ed)).toBe(true);
    expect(ed.getText()).toBe('Wine bar on Rua da Rosa');
  });

  it('is the overlay’s sheet’s and the details note’s own, which hand nothing on', () => {
    for (const variant of ['sheet', 'compact'] as const) {
      const { editor } = mountNotebook(noteItem(`u-${variant}`, 'Wine bar'), { variant });
      expect(ctrlZ(editor())).toBe(false);
      cleanup();
    }
  });
});

describe('the save line', () => {
  it('says Saving…, then Saved, which fades after 1.2 s', async () => {
    let finish!: () => void;
    const { editor, editNote, container } = mountNotebook(noteItem('n1', 'a'));
    editNote.mockImplementation(() => new Promise((r) => (finish = () => r('rev'))));
    const line = () => container.querySelector('[data-save-state]')!;
    expect(line().getAttribute('data-save-state')).toBe('idle');
    const ed = editor();
    act(() => void ed.commands.setTextSelection(2));
    type(ed, 'b');
    expect(line().getAttribute('data-save-state')).toBe('saving');
    expect(line().textContent).toBe('Saving…');
    await pause();
    await act(async () => finish());
    expect(line().getAttribute('data-save-state')).toBe('saved');
    await act(async () => void vi.advanceTimersByTime(SAVED_SHOWN_MS - 10));
    expect(line().getAttribute('data-save-state')).toBe('saved');
    await act(async () => void vi.advanceTimersByTime(20));
    expect(line().getAttribute('data-save-state')).toBe('idle');
  });
});

describe('conflicts', () => {
  it('show both versions with Keep and Combine', () => {
    const rev = (id: string, body: string, device: string) =>
      ({
        id,
        item_id: 'n1',
        body_md: body,
        device_id: device,
        parent_rev_id: 'r0',
        resolves: [],
      }) as unknown as Row;
    const revisions = [
      {
        id: 'r0',
        item_id: 'n1',
        body_md: 'base',
        parent_rev_id: null,
        resolves: [],
      } as unknown as Row,
      rev('r1', 'from the web', 'd1'),
      rev('r2', 'from the Mac', 'd2'),
    ];
    mountNotebook(noteItem('n1', 'from the web', { conflict: true }), { revisions });
    expect(screen.getByRole('alert').textContent).toContain('2 versions of this note');
    expect(screen.getByText('from the web')).toBeTruthy();
    expect(screen.getByText('from the Mac')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Keep this version' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Combine' })).toBeTruthy();
    expect(document.querySelector('[data-notebook-editor]')).toBeNull();
  });
});

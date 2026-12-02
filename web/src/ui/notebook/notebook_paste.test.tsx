// @vitest-environment jsdom
// vitest:notebook_paste (the user, 2026-11-29: "Text box SINGLE where I can paste markdown have it
// formatted ... Why is everything a new line"): Markdown pasted as plain text arrives in the
// notebook as one formatted document (headings, nested and numbered lists, to-dos, quotes, code,
// bold, italic, links, rules), lines of a paragraph stay one paragraph, rich HTML is read as
// HTML, text pasted into code stays text, and the note is written back with SaverCore's markers.
import { act, cleanup } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { looksLikeMarkdown, MAX_PASTE, plainHtml } from './paste';
import { mountNotebook, noteItem, pause, stubLayout } from './test_kit';

beforeEach(() => {
  stubLayout();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A paste as the browser delivers it: a `paste` event whose clipboardData holds the types. */
function paste(editor: Editor, data: Record<string, string>) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      types: Object.keys(data),
      files: [],
      items: [],
      getData: (type: string) => data[type] ?? '',
    },
  });
  act(() => {
    editor.view.dom.dispatchEvent(event);
  });
  return event;
}

const MD = [
  '# Trip plan',
  '',
  'Pack **light** and _early_, see [the map](https://maps.example).',
  'A second line of the same paragraph.',
  '',
  '## Bring',
  '',
  '- Socks',
  '  - Wool ones',
  '- Charger',
  '',
  '1. Wake up',
  '2. Go',
  '',
  '- [ ] Book train',
  '- [x] Pay',
  '',
  '> Go slow',
  '',
  '```',
  'npm run trip',
  '```',
  '',
  '---',
  '',
  'Done.',
].join('\n');

const names = (editor: Editor) => {
  const out: string[] = [];
  editor.state.doc.forEach((n) => out.push(n.type.name));
  return out;
};

describe('Markdown pasted as plain text', () => {
  it('arrives as one formatted document', async () => {
    const { editor, editNote } = mountNotebook(noteItem('n1', ''));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    const event = paste(ed, { 'text/plain': MD });
    expect(event.defaultPrevented).toBe(true);
    expect(names(ed)).toEqual([
      'heading',
      'paragraph',
      'heading',
      'bulletList',
      'orderedList',
      'taskList',
      'blockquote',
      'codeBlock',
      'horizontalRule',
      'paragraph',
    ]);
    const json = JSON.stringify(ed.getJSON());
    expect(json).toContain('"type":"bold"');
    expect(json).toContain('"type":"italic"');
    expect(json).toContain('"href":"https://maps.example"');
    expect(json).toContain('"type":"hardBreak"');
    // The nested list sits inside its item.
    const bullets = ed.state.doc.child(3);
    expect(bullets.child(0).childCount).toBe(2);
    expect(bullets.child(0).child(1).type.name).toBe('bulletList');
    // To-dos keep their boxes.
    const todos = ed.state.doc.child(5);
    expect(todos.child(1).attrs.checked).toBe(true);
    await pause();
    const body = editNote.mock.calls.at(-1)?.[1] ?? '';
    for (const line of [
      '# Trip plan',
      'Pack **light** and _early_, see [the map](https://maps.example).',
      '## Bring',
      '- Socks',
      '- Wool ones',
      '1. Wake up',
      '- [ ] Book train',
      '- [x] Pay',
      '> Go slow',
      'npm run trip',
      '---',
      'Done.',
    ]) {
      expect(body).toContain(line);
    }
  });

  it('joins the paragraph at the caret and keeps the text after it', () => {
    const { editor } = mountNotebook(noteItem('n1', 'Before after'));
    const ed = editor();
    act(() => void ed.commands.setTextSelection(8));
    paste(ed, { 'text/plain': '**bold** middle\n\n- one\n- two\n\nend ' });
    expect(names(ed)).toEqual(['paragraph', 'bulletList', 'paragraph']);
    expect(ed.state.doc.child(0).textContent).toBe('Before bold middle');
    expect(ed.state.doc.child(2).textContent).toBe('end after');
  });

  it('keeps the lines of plain text as one paragraph, not a block per line', () => {
    const { editor } = mountNotebook(noteItem('n1', ''));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    paste(ed, { 'text/plain': 'one\ntwo\nthree' });
    expect(names(ed)).toEqual(['paragraph']);
    expect(ed.getText({ blockSeparator: '|' })).toContain('one');
    expect(JSON.stringify(ed.getJSON()).match(/hardBreak/g)).toHaveLength(2);
  });

  it('reads Markdown copied from a code editor (plain HTML spans) as Markdown', () => {
    const { editor } = mountNotebook(noteItem('n1', ''));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    paste(ed, {
      'text/plain': '## Notes\n\n- a\n- b',
      'text/html':
        '<meta charset="utf-8"><div style="font-family: Menlo"><div><span>## Notes</span></div><div><br></div><div><span>- a</span></div><div><span>- b</span></div></div>',
    });
    expect(names(ed)).toEqual(['heading', 'bulletList']);
  });

  it('leaves rich HTML to the editor, which keeps its structure', () => {
    const { editor } = mountNotebook(noteItem('n1', ''));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    paste(ed, {
      'text/plain': 'Title\none\ntwo',
      'text/html': '<h2>Title</h2><ul><li><p>one</p></li><li><p><strong>two</strong></p></li></ul>',
    });
    expect(names(ed)).toEqual(['heading', 'bulletList']);
    expect(JSON.stringify(ed.getJSON())).toContain('"type":"bold"');
  });

  it('stays text inside a code block', () => {
    const { editor } = mountNotebook(noteItem('n1', '```\nx\n```'));
    const ed = editor();
    act(() => void ed.commands.setTextSelection(2));
    paste(ed, { 'text/plain': '# not a heading\n- nor a list' });
    expect(names(ed)).toEqual(['codeBlock']);
    expect(ed.state.doc.child(0).textContent).toContain('# not a heading');
  });
});

/** The document as a list of its blocks: a list as its items' text, other blocks as their text. */
function outline(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.forEach((n) => {
    if (n.type.name.endsWith('List')) {
      const items: string[] = [];
      n.forEach((li) => items.push(li.firstChild?.textContent ?? ''));
      out.push(`${n.type.name}[${items.join(', ')}]`);
    } else out.push(`${n.type.name}:${n.textContent}`);
  });
  return out;
}

/** The caret at the end of the given text of the note. */
function caretAfter(editor: Editor, text: string) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text))
      at = pos + node.text!.indexOf(text) + text.length;
  });
  act(() => void editor.commands.setTextSelection(at));
}

describe('a paste among the note’s blocks (audit AU-3)', () => {
  const LIST = '- eggs\n- milk';

  it('puts a pasted heading, list and table after the line, never into it', () => {
    const { editor } = mountNotebook(noteItem('n1', LIST));
    const ed = editor();
    caretAfter(ed, 'eggs');
    paste(ed, {
      'text/plain': 'Sub heading\nbread\nbutter\na b',
      'text/html':
        '<h2>Sub heading</h2><ul><li>bread</li><li>butter</li></ul><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>',
    });
    expect(outline(ed)).toEqual([
      'bulletList[eggs]',
      'heading:Sub heading',
      'bulletList[bread, butter]',
      'paragraph:| a | b || --- | --- || 1 | 2 |',
      'bulletList[milk]',
    ]);
    // The table is readable text, one row a line (a Markdown table the Mac shows as text).
    expect(JSON.stringify(ed.getJSON()).match(/hardBreak/g)).toHaveLength(2);
  });

  it('formats Markdown copied as plain text, and its lines join the list', () => {
    const { editor } = mountNotebook(noteItem('n1', LIST));
    const ed = editor();
    caretAfter(ed, 'eggs');
    paste(ed, { 'text/plain': '\nbread\nbutter\n# Not a heading?' });
    expect(outline(ed)).toEqual([
      'bulletList[eggs, bread, butter]',
      'heading:Not a heading?',
      'bulletList[milk]',
    ]);
  });

  it('merges a pasted list into the list: its items, not children of the line', () => {
    const { editor } = mountNotebook(noteItem('n1', LIST));
    const ed = editor();
    caretAfter(ed, 'eggs');
    paste(ed, { 'text/plain': '- bread\n- [x] butter' });
    expect(outline(ed)).toEqual(['bulletList[eggs, bread, butter, milk]']);
    paste(ed, {
      'text/plain': 'jam',
      'text/html': '<ul><li><p>jam</p></li></ul>',
    });
    expect(outline(ed)).toEqual(['bulletList[eggs, bread, butter, jam, milk]']);
  });

  it('splits the line at the caret for a heading pasted mid-line', () => {
    const { editor } = mountNotebook(noteItem('n1', 'eggs and ham'));
    const ed = editor();
    caretAfter(ed, 'eggs ');
    paste(ed, { 'text/plain': 'Sub', 'text/html': '<h2>Sub</h2>' });
    expect(outline(ed)).toEqual(['paragraph:eggs ', 'heading:Sub', 'paragraph:and ham']);
  });

  it('replaces an empty list item with what does not fit a list', () => {
    const { editor } = mountNotebook(noteItem('n1', '- eggs\n- milk'));
    const ed = editor();
    caretAfter(ed, 'milk');
    act(() => void ed.commands.splitListItem('listItem'));
    paste(ed, { 'text/plain': '## Later\n\nAfter the list.' });
    expect(outline(ed)).toEqual([
      'bulletList[eggs, milk]',
      'heading:Later',
      'paragraph:After the list.',
    ]);
  });

  it('keeps pasted lines in a to-do list as to-dos', () => {
    const { editor } = mountNotebook(noteItem('n1', '- [ ] call Ana\n- [ ] pay'));
    const ed = editor();
    caretAfter(ed, 'call Ana');
    paste(ed, { 'text/plain': '\nbook train\nbuy card' });
    expect(outline(ed)).toEqual(['taskList[call Ana, book train, buy card, pay]']);
  });
});

describe('a paste too large to format (review 2026-11-29)', () => {
  it('goes in as ProseMirror pastes plain text, and the toast says so', () => {
    const { editor, notify } = mountNotebook(noteItem('n1', ''));
    const ed = editor();
    act(() => void ed.commands.focus('start'));
    paste(ed, { 'text/plain': `# big\n${'x'.repeat(MAX_PASTE)}` });
    expect(ed.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(ed.state.doc.firstChild?.textContent).toBe('# big');
    expect(notify).toHaveBeenCalledWith(t('notebook.paste.large'));
  });
});

describe('plainHtml', () => {
  it.each([
    ['<div><span>## Notes</span></div><div><br></div>', true],
    ['<!-- <h1>x</h1> --><span>x</span>', true],
    ['<span title="<b>bold</b>">x</span>', true],
    ['<a name="top">x</a>', true],
    ['<p><b>x</b></p>', false],
    ['<a href="https://x.example">x</a>', false],
    ['<table><tr><td>a</td></tr></table>', false],
  ])('%j → %s', (html, want) => {
    expect(plainHtml(html)).toBe(want);
  });
});

describe('looksLikeMarkdown', () => {
  it.each([
    ['# Heading', true],
    ['- item', true],
    ['1. first', true],
    ['- [ ] to-do', true],
    ['> quote', true],
    ['```\ncode\n```', true],
    ['---', true],
    ['some **bold** text', true],
    ['see [a link](https://x.example)', true],
    ['just words', false],
    ['3.14 is pi', false],
    ['email me at a_b_c@example.com', false],
  ])('%j → %s', (text, want) => {
    expect(looksLikeMarkdown(text)).toBe(want);
  });
});

// What is pasted into the notebook (the user, 2026-11-29: "Text box SINGLE where I can paste
// markdown have it formatted ... Why is everything a new line"; audit AU-3). ProseMirror's own
// paste reads plain text as one paragraph per line and shows Markdown as its markers, merges a
// pasted heading into the line at the caret ("eggsSub heading"), nests a pasted list under the
// list item at the caret, and runs a table's cells together ("ab"). Here:
//   - plain text with several lines or with Markdown in it is read as the note itself is read
//     (core/notes/markdown.ts): headings, nested and numbered lists, to-dos, quotes, fenced code,
//     dividers, bold, italic, strike, code and links; the lines of a paragraph stay one paragraph
//     (with line breaks, as Mac notes keep them);
//   - HTML with structure (a web page, another app) is read by the editor, a table as readable
//     text (its rows as lines of a Markdown table, which the note keeps as text); HTML that only
//     wraps lines in spans and divs (a code editor's copy of Markdown source) is read as Markdown;
//   - the pasted blocks are placed, not merged: a first pasted paragraph continues the line at
//     the caret (unless the text starts on a new line) and a last one takes the text after it;
//     anything else goes after the line, splitting it at the caret. In a list, pasted lines and
//     list items become items of that list after the caret's item (not its children), and what
//     is not a line (a heading, a quote, code, a divider, a table) leaves the list there;
//   - Shift (paste as plain text), a caret in code, and a copy from an editor of this app (its own
//     open slice, data-pm-slice) keep ProseMirror's paste.
import { Fragment, Slice, type Node as PMNode, type NodeType, type Schema } from '@tiptap/pm/model';
import { TextSelection, type Transaction, type EditorState } from '@tiptap/pm/state';
import { canSplit } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { noteDoc, parseNote } from '@/core/notes/markdown';

/** Markdown that starts a line: a heading, list item, to-do, quote, fence or divider. */
const BLOCK =
  /^ {0,3}(?:#{1,6}[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t]|>|`{3}|~{3}|([-*_])[ \t]*(?:\1[ \t]*){2,}$)/m;
/** Inline Markdown: strong, strike, code, a link, or emphasis that opens and closes on a word. */
const INLINE =
  /\*\*\S(?:[^*\n]*\S)?\*\*|__\S(?:[^_\n]*\S)?__|~~\S(?:[^~\n]*\S)?~~|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|(?:^|[\s(])\*[^*\s](?:[^*\n]*[^*\s])?\*(?=$|[\s).,!?:;])|(?:^|[\s(])_[^_\s](?:[^_\n]*[^_\s])?_(?=$|[\s).,!?:;])/m;
/** HTML elements that carry structure the editor reads itself. */
const RICH =
  'h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, pre, code, strong, b, em, i, s, del, a[href], table, img, hr';
/** Above this much text a paste is ProseMirror's plain one (the reading here is not built for it). */
export const MAX_PASTE = 1_000_000;

const LISTS: ReadonlySet<string> = new Set(['bulletList', 'orderedList', 'taskList']);
const ITEMS: ReadonlySet<string> = new Set(['listItem', 'taskItem']);

export function looksLikeMarkdown(text: string): boolean {
  return BLOCK.test(text) || INLINE.test(text);
}

/**
 * True when the HTML on the clipboard is only lines (spans, divs, paragraphs, line breaks): its
 * elements, not its text, are looked at, so a tag named in an attribute or a comment is not one.
 */
export function plainHtml(html: string): boolean {
  if (typeof DOMParser === 'undefined') return true;
  return new DOMParser().parseFromString(html, 'text/html').body.querySelector(RICH) === null;
}

/** True when a paste is too large to read as Markdown or to place (MAX_PASTE). */
export function pasteTooLarge(event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data) return false;
  return data.getData('text/plain').length + data.getData('text/html').length > MAX_PASTE;
}

const cellText = (cell: Element) =>
  (cell.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');

/**
 * A pasted table as readable text (the note has no tables, R-30): a paragraph of its rows as the
 * lines of a Markdown table, a separator under the first.
 */
export function tablesAsText(html: string): string {
  if (!/<table[\s>]/i.test(html) || typeof DOMParser === 'undefined') return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const table of [...doc.querySelectorAll('table')]) {
    const rows = [...table.querySelectorAll('tr')].map((tr) =>
      [...tr.querySelectorAll('th, td')].map(cellText),
    );
    const lines = rows.filter((cells) => cells.length).map((cells) => `| ${cells.join(' | ')} |`);
    if (lines.length) {
      const width = rows[0].length;
      lines.splice(1, 0, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
    }
    const p = doc.createElement('p');
    lines.forEach((line, i) => {
      if (i) p.append(doc.createElement('br'));
      p.append(doc.createTextNode(line));
    });
    table.replaceWith(p);
  }
  return doc.body.innerHTML;
}

/** The notebook's blocks for `text`, read as a note. */
export function markdownBlocks(schema: Schema, text: string): PMNode[] | null {
  try {
    const doc = schema.nodeFromJSON(noteDoc(parseNote(text.replace(/\r\n?/g, '\n'))));
    const out: PMNode[] = [];
    doc.forEach((n) => out.push(n));
    return out;
  } catch {
    return null;
  }
}

/** The notebook's slice for `text` (open at both ends). */
export function markdownSlice(schema: Schema, text: string): Slice | null {
  const blocks = markdownBlocks(schema, text);
  return blocks ? Slice.maxOpen(Fragment.from(blocks)) : null;
}

/** The blocks of a slice ProseMirror read from HTML; inline content is one paragraph. */
function sliceBlocks(schema: Schema, slice: Slice): PMNode[] {
  const first = slice.content.firstChild;
  if (!first) return [];
  if (first.isInline) return [schema.nodes.paragraph.create(null, slice.content)];
  const out: PMNode[] = [];
  slice.content.forEach((n) => out.push(n));
  return out;
}

const size = (nodes: readonly PMNode[]) => nodes.reduce((n, b) => n + b.nodeSize, 0);
const isLine = (n: PMNode) => n.type.name === 'paragraph' || LISTS.has(n.type.name);

/** Paragraphs split at their line breaks: in a list, each pasted line is an item. */
function splitLines(blocks: readonly PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const b of blocks) {
    if (b.type.name !== 'paragraph') {
      out.push(b);
      continue;
    }
    let run: PMNode[] = [];
    b.forEach((c) => {
      if (c.type.name === 'hardBreak') {
        out.push(b.type.create(b.attrs, run));
        run = [];
      } else run.push(c);
    });
    out.push(b.type.create(b.attrs, run));
  }
  return out.filter((b) => b.type.name !== 'paragraph' || b.content.size > 0);
}

/** Lines and list items as items of a list whose items are `itemType`. */
function asItems(run: readonly PMNode[], itemType: NodeType): PMNode[] {
  const make = (content: Fragment, checked: boolean) =>
    itemType.createChecked(itemType.name === 'taskItem' ? { checked } : null, content);
  const out: PMNode[] = [];
  for (const b of run) {
    if (b.type.name === 'paragraph') out.push(make(Fragment.from(b), false));
    else b.forEach((li) => out.push(make(li.content, li.attrs.checked === true)));
  }
  return out;
}

const caretAt = (tr: Transaction, pos: number) =>
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), -1));

/** Blocks pasted at a caret in a paragraph or heading (not in a list). */
function intoText(tr: Transaction, pasted: PMNode[], fresh: boolean): Transaction {
  const blocks = [...pasted];
  let pos = tr.selection.from;
  // The first pasted paragraph continues the caret's line.
  if (!fresh && blocks[0].type.name === 'paragraph') {
    const first = blocks.shift()!.content;
    tr.insert(pos, first);
    pos += first.size;
  }
  if (!blocks.length) return caretAt(tr, pos);
  const $p = tr.doc.resolve(pos);
  const d = $p.depth;
  const before = $p.parentOffset > 0;
  const after = $p.parentOffset < $p.parent.content.size;
  // The last pasted paragraph takes the text after the caret.
  const tail =
    after && blocks.length > 1 && blocks[blocks.length - 1].type.name === 'paragraph'
      ? blocks.pop()!
      : null;
  let at: number;
  if (!before && !after) {
    at = $p.before(d);
    tr.replaceWith(at, $p.after(d), blocks);
    return caretAt(tr, at + size(blocks));
  }
  if (!after) at = $p.after(d);
  else if (!before) at = $p.before(d);
  else {
    tr.split(pos, 1);
    at = pos + 1;
  }
  tr.insert(at, blocks);
  const end = at + size(blocks);
  if (!tail) return caretAt(tr, end);
  tr.insert(end + 1, tail.content);
  return caretAt(tr, end + 1 + tail.content.size);
}

/** Blocks pasted at a caret in a list item. */
function intoItem(tr: Transaction, pasted: PMNode[], fresh: boolean): Transaction | null {
  // The lines up to the first block that is not one become items; the rest leaves the list.
  const k = pasted.findIndex((b) => !isLine(b));
  const run = splitLines(k < 0 ? pasted : pasted.slice(0, k));
  const rest = k < 0 ? [] : pasted.slice(k);
  if (!run.length && !rest.length) return null;
  let pos = tr.selection.from;
  // The first pasted line continues the caret's line.
  if (!fresh && run[0]?.type.name === 'paragraph') {
    const first = run.shift()!.content;
    tr.insert(pos, first);
    pos += first.size;
  }
  if (!run.length && !rest.length) return caretAt(tr, pos);
  const $p = tr.doc.resolve(pos);
  const itemDepth = $p.depth - 1;
  const listDepth = itemDepth - 1;
  const list = $p.node(listDepth);
  const item = $p.node(itemDepth);
  const before = $p.parentOffset > 0;
  const after = $p.parentOffset < $p.parent.content.size;
  // The last pasted line takes the text after the caret, when nothing leaves the list.
  const tail =
    after && !rest.length && run.length && run[run.length - 1].type.name === 'paragraph'
      ? run.pop()!
      : null;
  const items = asItems(run, item.type);

  // Where the items go: a place between the items of the list.
  let at: number;
  if (!before && !after && item.childCount === 1) {
    // An empty item gives its place to what is pasted.
    if (list.childCount === 1) {
      at = $p.before(listDepth);
      tr.delete(at, $p.after(listDepth));
      const blocks = items.length ? [list.type.create(list.attrs, items), ...rest] : rest;
      tr.insert(at, blocks);
      return caretAt(tr, at + size(blocks));
    }
    at = $p.before(itemDepth);
    tr.delete(at, $p.after(itemDepth));
  } else if (!after) at = $p.after(itemDepth);
  else if (!before && !tail) at = $p.before(itemDepth);
  else {
    tr.split(pos, 2);
    at = pos + 2;
  }
  tr.insert(at, items);
  let end = at + size(items);
  if (tail) {
    tr.insert(end + 2, tail.content);
    return caretAt(tr, end + 2 + tail.content.size);
  }
  if (!rest.length) return caretAt(tr, end);

  // What is not a line leaves the list here, at the level of its outermost list.
  const $e = tr.doc.resolve(end);
  let top = 1;
  while (top < $e.depth && !LISTS.has($e.node(top).type.name)) top += 1;
  const levels = $e.depth - top;
  let into: number;
  if ($e.end(top) === end + levels) into = $e.after(top);
  else if ($e.start(top) === end - levels) into = $e.before(top);
  else if (canSplit(tr.doc, end, levels + 1)) {
    tr.split(end, levels + 1);
    into = end + levels + 1;
  } else into = $e.after(top);
  tr.insert(into, rest);
  end = into + size(rest);
  return caretAt(tr, end);
}

/** The transaction that places pasted blocks at the selection, or null to leave it to ProseMirror. */
export function placeBlocks(
  state: EditorState,
  blocks: PMNode[],
  fresh: boolean,
): Transaction | null {
  try {
    const tr = state.tr;
    if (!tr.selection.empty) tr.deleteSelection();
    const $from = tr.selection.$from;
    if (!$from.parent.isTextblock) {
      // Between blocks (a selected picture was replaced).
      tr.insert($from.pos, blocks);
      return caretAt(tr, $from.pos + size(blocks));
    }
    // One line of text and marks: in place.
    if (blocks.length === 1 && blocks[0].type.name === 'paragraph') {
      const inItem = $from.depth >= 2 && ITEMS.has($from.node($from.depth - 1).type.name);
      const breaks = blocks[0].content.content.some((c) => c.type.name === 'hardBreak');
      if (!fresh && !(inItem && breaks)) {
        tr.replaceSelectionWith(blocks[0], false);
        return tr;
      }
    }
    const inItem = $from.depth >= 2 && ITEMS.has($from.node($from.depth - 1).type.name);
    return inItem ? intoItem(tr, blocks, fresh) : intoText(tr, blocks, fresh);
  } catch {
    return null;
  }
}

/** Handles a paste of text or HTML; false leaves it to ProseMirror. */
export function pasteText(view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  const data = event.clipboardData;
  const text = data?.getData('text/plain') ?? '';
  const html = data?.getData('text/html') ?? '';
  // Shift pastes as plain text; code takes text as it is; a copy from this app's editors is
  // ProseMirror's own open slice.
  const shift = (view as unknown as { input?: { shiftKey?: boolean } }).input?.shiftKey === true;
  if (shift || view.state.selection.$from.parent.type.spec.code) return false;
  if (/data-pm-slice/.test(html)) return false;
  const { schema } = view.state;
  let blocks: PMNode[] | null = null;
  let fresh = false;
  if (html && !plainHtml(html)) {
    blocks = sliceBlocks(schema, slice);
  } else if (text.trim() && (text.includes('\n') || looksLikeMarkdown(text))) {
    blocks = markdownBlocks(schema, text);
    // Text that starts on a new line does not continue the caret's line.
    fresh = /^[ \t]*\r?\n/.test(text);
  }
  if (!blocks?.length) return false;
  const tr = placeBlocks(view.state, blocks, fresh);
  if (!tr) return false;
  view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
  return true;
}

// A notebook on a collection page (the user, 2026-11-29: "Why cant we have notebooks / GROUPED
// notes. Text box SINGLE where I can paste markdown have it formatted. Have pages. Name pages. Add
// images ... This should be wrapped in a block"): one block that holds named pages, each page one
// note item of the collection (its title is the page's name, its body_md the page), edited as one
// document by the notebook editor (ui/notebook), so pages sync, are found by search, keep their
// revisions and open on the Mac as the notes they are.
//
// No new table or block kind: the block is a `row` whose `layout` is `notebook`, and its pages are
// the row's places (collection_places, block_id = the block), as a row holds its items. So pages
// keep their order with the same fractional keys, a page moved on one device and another added on
// a second both survive, a page never shows again as a loose card in "Everything else", deleting
// the block puts its pages back there, and an older build shows the notebook as a row of its notes
// (an unknown layout reads as One row). Only notes are pages: anything else placed in a notebook
// counts as placed nowhere (model.ts).
//
// Every operation here is one undo step of the page editor: a page made in it goes to Trash on
// Undo and comes back on Redo; a deleted page goes to Trash and Undo restores it.
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { displayTitle } from '../text';
import { parseNote, writeNote, type DocJSON } from '../notes/markdown';
import type { Organizer } from '../organize';
import type { PageEditor, PageTx, Position } from './editor';
import type { Block, Page } from './model';

/** The `layout` of a row that is a notebook. */
export const NOTEBOOK_LAYOUT = 'notebook';
/** The item types a notebook shows as pages (the ones that open as notebooks). */
const PAGE_TYPES: ReadonlySet<string> = new Set(['note', 'text']);

export const isNotebook = (b: Pick<Block, 'kind' | 'props'>): boolean =>
  b.kind === 'row' && b.props.layout === NOTEBOOK_LAYOUT;

export const isPageItem = (item: Row): boolean => PAGE_TYPES.has(item.type as string);

/** A new notebook's props. */
export const notebookProps = (): Record<string, unknown> => ({ layout: NOTEBOOK_LAYOUT });

/** The notebook's pages, in order. */
export function notebookPages(page: Pick<Page, 'rows'>, blockId: string): Row[] {
  return page.rows.get(blockId) ?? [];
}

export interface NotebookDeps {
  editor: PageEditor;
  account: Account;
  organize: Pick<Organizer, 'saveNoteDraft'>;
  collectionId: string;
  /** The page as shown now: a new page lands in the order the user sees. */
  page(): Page;
  newId?(): string;
  /** Waits until the page shows the edit (the UI's live rows; tests rebuild the page). */
  settle?(): Promise<void>;
}

export interface PageText {
  /** The page's name; empty or missing leaves it untitled. */
  title?: string | null;
  /** The page as Markdown. */
  body?: string;
}

const cleanTitle = (title: string | null | undefined) => title?.replace(/\s+/g, ' ').trim() || null;

/** How long a page's name made from its first line may be. */
const NAME_LENGTH = 40;
const LEAD = /^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,9}[.)]\s+|>\s*)+/;

/** A page's name: its title, else its first line of text without Markdown, else null. */
export function pageName(item: Row): string | null {
  const title = cleanTitle(item.title as string | null);
  if (title) return title;
  for (const raw of String(item.body_md ?? '').split('\n')) {
    if (/^\s*(?:!\[|`{3}|~{3}|([-*_])\s*(?:\1\s*){2,}$)/.test(raw)) continue;
    const line = cleanTitle(
      raw
        .replace(LEAD, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_~`]/g, ''),
    );
    if (line) return line.length > NAME_LENGTH ? `${line.slice(0, NAME_LENGTH - 1)}…` : line;
  }
  return null;
}

/**
 * What an item is called where its name shows (a card's label, the overlay's name, its title's
 * placeholder): its title as shown, else, for a note, its first line of text (AU-9, round 2
 * review: an untitled note headed "Groceries" was "Note" and "Item" beside that heading). Null
 * when it has neither, for the caller's own word.
 */
export function itemLabel(item: Row): string | null {
  return displayTitle(item) ?? (item.type === 'note' ? pageName({ ...item, title: null }) : null);
}

/** A note of the collection placed in the notebook at `index` of `order`, made inside `tx`. */
async function makePage(
  deps: NotebookDeps,
  tx: PageTx,
  block: string,
  text: PageText,
  index: number,
  order: readonly string[],
): Promise<string> {
  const id = (deps.newId ?? uuid7)();
  await deps.organize.saveNoteDraft(id, text.body ?? '', deps.collectionId);
  const title = cleanTitle(text.title);
  if (title) await deps.account.write('items', id, { title });
  await tx.madeItem(id);
  await tx.placeItems([id], { block, index }, order);
  return id;
}

async function done<T>(deps: NotebookDeps, out: T): Promise<T> {
  await deps.settle?.();
  return out;
}

/** A new notebook at `at` with its first page. */
export async function insertNotebook(
  deps: NotebookDeps,
  at: Position,
  first: PageText = {},
  props: Record<string, unknown> = {},
): Promise<{ blockId: string; pageId: string }> {
  const out = await deps.editor.transaction(async (tx) => {
    const blockId = await tx.addBlock('row', { ...props, ...notebookProps() }, at);
    const pageId = await makePage(deps, tx, blockId, first, 0, []);
    return { blockId, pageId };
  });
  return done(deps, out);
}

/** A new page at `index` of the notebook's pages (default: last). Returns its item id. */
export async function addPage(
  deps: NotebookDeps,
  notebookId: string,
  text: PageText = {},
  index?: number,
): Promise<string> {
  const order = notebookPages(deps.page(), notebookId).map((r) => r.id);
  const at = Math.max(0, Math.min(index ?? order.length, order.length));
  const id = await deps.editor.transaction((tx) => makePage(deps, tx, notebookId, text, at, order));
  return done(deps, id);
}

/** The page's name (the note's title); blank clears it. Not an undo step: it is typing. */
export async function renamePage(deps: NotebookDeps, itemId: string, name: string): Promise<void> {
  const title = cleanTitle(name);
  const row = await deps.account.store.row('items', itemId);
  if ((row?.title ?? null) !== title) await deps.account.write('items', itemId, { title });
  return done(deps, undefined);
}

/**
 * The page goes to Trash (Restore in Trash brings it back to its place too). Returns the edit's
 * tag for `undoDeletePage`: the toast's Undo and ⌘Z undo the same history entry, once.
 */
export async function deletePage(deps: NotebookDeps, itemId: string): Promise<string> {
  const tag = `notebook-trash:${itemId}:${(deps.newId ?? uuid7)()}`;
  await deps.editor.transaction((tx) => tx.trashItem(itemId), tag);
  return done(deps, tag);
}

/** The toast's Undo of `deletePage`; false when ⌘Z undid it already. */
export async function undoDeletePage(deps: NotebookDeps, tag: string): Promise<boolean> {
  const undone = await deps.editor.undoTagged(tag);
  return done(deps, undone);
}

/** Moves a page to `index` of the other pages. */
export async function movePage(
  deps: NotebookDeps,
  notebookId: string,
  itemId: string,
  index: number,
): Promise<void> {
  const order = notebookPages(deps.page(), notebookId)
    .map((r) => r.id)
    .filter((id) => id !== itemId);
  await deps.editor.moveItems([itemId], { block: notebookId, index }, order);
  return done(deps, undefined);
}

/**
 * Loose text blocks become pages, as Markdown in their page order, and leave the page, in one undo
 * step: a new notebook where the first of them was, or (`notebookId`) the last pages of that one.
 * With two section labels or more (labelOf: a heading, or a short bold line over a list, as the
 * user's own notes are written), each section is a page named by its label, and what comes
 * before the first label a page named after the tab (or `fallbackName`); with one label or none,
 * one page named by the label (which leaves the body when it is the first line) or after the tab.
 * `tag` names the undo step, for its toast (ui/page/undo_toast.ts).
 */
export async function moveTextIntoNotebook(
  deps: NotebookDeps,
  blockIds: readonly string[],
  notebookId?: string,
  fallbackName?: string | null,
  tag?: string,
): Promise<{ blockId: string; pageId: string; pageIds: string[] }> {
  const page = deps.page();
  const picked = new Set(blockIds);
  const first = blockIds.map((id) => page.byId.get(id)).find((b) => b != null);
  if (!first) throw new Error('moveTextIntoNotebook: no such block');
  const siblings = first.parent ? (page.byId.get(first.parent)?.children ?? []) : page.blocks;
  const moving = siblings.filter((b) => picked.has(b.id) && MOVABLE.has(b.kind));
  if (!moving.length) throw new Error('moveTextIntoNotebook: no text to move');
  const tabName = first.parent ? page.byId.get(first.parent)?.props.name : null;
  const fallback =
    cleanTitle(typeof tabName === 'string' ? tabName : null) ?? cleanTitle(fallbackName);
  const texts = textSections(moving, fallback);
  const head = moving[0];
  const out = await deps.editor.transaction(async (tx) => {
    let blockId = notebookId;
    let order: string[] = [];
    if (blockId) order = notebookPages(page, blockId).map((r) => r.id);
    else {
      const index = siblings.findIndex((b) => b.id === head.id);
      blockId = await tx.addBlock(
        'row',
        notebookProps(),
        { parent: first.parent, index },
        siblings.map((b) => b.id),
      );
    }
    const pageIds: string[] = [];
    for (const text of texts) {
      const id = await makePage(deps, tx, blockId, text, order.length, order);
      pageIds.push(id);
      order = [...order, id];
    }
    for (const b of moving) await tx.deleteBlock(b.id);
    return { blockId, pageId: pageIds[0], pageIds };
  }, tag);
  return done(deps, out);
}

/** A section label's longest name (a longer bold line is text, not a label). */
const LABEL_LENGTH = 60;
const LIST_STYLE: ReadonlySet<string> = new Set(['bullet', 'number', 'todo']);
const MARKER = /^\s*(?:[-*+•]|\d{1,9}[.)])\s/;

const styleOf = (b: Lite) => (typeof b.props.style === 'string' ? b.props.style : 'body');
const blank = (b: Lite) =>
  b.kind === 'text' && !inlineOf(b.props.doc).some((c) => c.type === 'text' && c.text!.trim());

/**
 * The name a block gives a section, or null: a heading-style line; or, as the user writes notes
 * on a page, a short body line that is bold all through and not a list marker, with list items
 * under it (the next line that is not empty).
 */
export function labelOf(blocks: readonly Lite[], i: number): string | null {
  const b = blocks[i];
  if (b.kind !== 'text') return null;
  const style = styleOf(b);
  const text = docPlain(b.props.doc);
  if (!text) return null;
  if (HEADINGS[style]) return text;
  if (style !== 'body' || text.length > LABEL_LENGTH || MARKER.test(text)) return null;
  const content = inlineOf(b.props.doc);
  if (content.some((c) => c.type === 'hardBreak')) return null;
  const allBold = content.every(
    (c) => !c.text!.trim() || (c.marks ?? []).some((m) => m.type === 'bold'),
  );
  if (!allBold) return null;
  for (let j = i + 1; j < blocks.length; j++) {
    if (blank(blocks[j])) continue;
    return blocks[j].kind === 'text' && LIST_STYLE.has(styleOf(blocks[j])) ? text : null;
  }
  return null;
}

/** The pages loose text makes (see moveTextIntoNotebook). */
export function textSections(blocks: readonly Lite[], fallback: string | null): PageText[] {
  const labels = blocks.map((_, i) => labelOf(blocks, i));
  const at = labels.flatMap((l, i) => (l ? [i] : []));
  if (at.length < 2) {
    const i = at[0];
    const title = i === undefined ? fallback : labels[i];
    // A label on the first line names the page instead of being its first line.
    const body = textBlocksMarkdown(i === 0 ? blocks.slice(1) : blocks);
    return [{ title, body }];
  }
  const out: PageText[] = [];
  const lead = blocks.slice(0, at[0]);
  if (lead.some((b) => !blank(b))) out.push({ title: fallback, body: textBlocksMarkdown(lead) });
  at.forEach((i, k) => {
    out.push({
      title: labels[i],
      body: textBlocksMarkdown(blocks.slice(i + 1, at[k + 1] ?? blocks.length)),
    });
  });
  return out;
}

/**
 * The loose lines around a text block: it and the text blocks next to it in its container, up
 * to the first block that is not text (what "Move into notebook" in its menu takes).
 */
export function textRunAround<B extends Pick<Block, 'id' | 'kind'>>(
  siblings: readonly B[],
  id: string,
): B[] {
  const at = siblings.findIndex((b) => b.id === id);
  if (at < 0 || siblings[at].kind !== 'text') return [];
  let from = at;
  let to = at;
  while (from > 0 && siblings[from - 1].kind === 'text') from -= 1;
  while (to < siblings.length - 1 && siblings[to + 1].kind === 'text') to += 1;
  return siblings.slice(from, to + 1);
}

// -- text blocks as Markdown ---------------------------------------------------------------------

/** What "Move into notebook" takes: text, and the dividers between it. */
const MOVABLE: ReadonlySet<string> = new Set(['text', 'divider']);
const HEADINGS: Record<string, number> = { title: 1, subtitle: 2, heading: 3, strong: 4 };
const LISTS: Record<string, string> = {
  bullet: 'bulletList',
  number: 'orderedList',
  todo: 'taskList',
};

type Lite = Pick<Block, 'kind' | 'props'>;

/** A text block's inline content (text and line breaks) as the notebook's JSON. */
function inlineOf(doc: unknown): DocJSON[] {
  const content = (doc as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return [];
  const out: DocJSON[] = [];
  for (const c of content as DocJSON[]) {
    if (c?.type === 'text' && typeof c.text === 'string' && c.text !== '') {
      out.push({ type: 'text', text: c.text, ...(c.marks ? { marks: c.marks } : {}) });
    } else if (c?.type === 'hardBreak') out.push({ type: 'hardBreak' });
  }
  return out;
}

function docPlain(doc: unknown): string | null {
  const text = inlineOf(doc)
    .map((c) => c.text ?? ' ')
    .join('');
  return cleanTitle(text);
}

const italic = (nodes: DocJSON[]): DocJSON[] =>
  nodes.map((n) =>
    n.type === 'text' ? { ...n, marks: [...(n.marks ?? []), { type: 'italic' }] } : n,
  );

/**
 * Text blocks (and dividers) as one Markdown document, with SaverCore's markers: title, subtitle,
 * heading and strong are headings 1 to 4, list styles are lists (a run of one style is one list),
 * quotes and callouts are quotes (a callout keeps its emoji), a caption is italic. Colors and
 * highlights have no Markdown and are left out (R-30); empty lines are left out.
 */
export function textBlocksMarkdown(blocks: readonly Lite[]): string {
  const nodes: DocJSON[] = [];
  // The lists open at each nesting level and their last items (a list item's `indent`).
  let lists: DocJSON[] = [];
  let items: DocJSON[] = [];
  for (const b of blocks) {
    const style = b.kind === 'text' && typeof b.props.style === 'string' ? b.props.style : 'body';
    const list = b.kind === 'text' ? LISTS[style] : undefined;
    if (!list) {
      lists = [];
      items = [];
    }
    if (b.kind === 'divider') {
      nodes.push({ type: 'horizontalRule' });
      continue;
    }
    if (b.kind !== 'text') continue;
    const content = inlineOf(b.props.doc);
    if (!content.some((c) => c.type === 'text')) continue;
    const paragraph: DocJSON = { type: 'paragraph', content };
    if (list) {
      const item: DocJSON =
        style === 'todo'
          ? { type: 'taskItem', attrs: { checked: b.props.checked === true }, content: [paragraph] }
          : { type: 'listItem', content: [paragraph] };
      const raw = Math.floor(Number(b.props.indent));
      // Never deeper than one level under the item before it.
      const level = Math.min(Number.isFinite(raw) ? Math.max(0, raw) : 0, items.length);
      const into = level === 0 ? nodes : items[level - 1].content!;
      const open = lists[level];
      if (open && open.type === list && into.at(-1) === open) open.content!.push(item);
      else {
        const fresh: DocJSON = { type: list, content: [item] };
        into.push(fresh);
        lists[level] = fresh;
      }
      lists.length = level + 1;
      items.length = level;
      items[level] = item;
    } else if (HEADINGS[style]) {
      nodes.push({ type: 'heading', attrs: { level: HEADINGS[style] }, content });
    } else if (style === 'quote' || style === 'callout') {
      const emoji = style === 'callout' && typeof b.props.emoji === 'string' ? b.props.emoji : '';
      const inner = emoji ? [{ type: 'text', text: `${emoji} ` }, ...content] : content;
      nodes.push({ type: 'blockquote', content: [{ type: 'paragraph', content: inner }] });
    } else if (style === 'caption') {
      nodes.push({ type: 'paragraph', content: italic(content) });
    } else {
      nodes.push(paragraph);
    }
  }
  return writeNote({ type: 'doc', content: nodes }, parseNote(''));
}

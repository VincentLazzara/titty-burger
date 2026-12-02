// A collection's page from its synced rows (WP-10.14, ADR-0013 §3; the user, 2026-11-07: "rows
// instead [of months]: arranged by the user, pinned to the top, with a header ... items in no row
// are listed under the rows"). Pure: `page_blocks` and `collection_places` rows plus the
// collection's live items in, a tree of blocks and the items of every row and of "Everything
// else" out. Nothing here writes; the editor (editor.ts) does.
//
// Containers: the page body, each tab (any block but a tab or node), each board (nodes only). A
// block whose container is gone, deleted or of the wrong kind shows at the top level; a node
// without its board shows nowhere. Order among siblings: sort key bytewise, ties by id, a block
// without a key first. Order of items in a row or in "Everything else": items without a key
// first, newest first (the members' order), then keyed ones by key, ties by item id.
import type { Row } from '@saver/extension/sync/merge';
import { compareKeys } from '../sortKey';
import { pageBlockId, placeId } from './ids';
import { isNotebook, isPageItem } from './notebook';
import { normalizePageStyle, propsObject, type PageStyle } from './style';

export const BLOCK_KINDS = [
  'page',
  'tab',
  'row',
  'text',
  'divider',
  'link',
  'board',
  'node',
  'collection',
] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
const KINDS: ReadonlySet<string> = new Set(BLOCK_KINDS);

/** At most this many chips in a smart row's rule; more is not a rule. */
const MAX_RULE_CHIPS = 32;

/** The deepest a text list item nests (`indent`, 0 at the top; E2, 2026-11-29). */
export const MAX_TEXT_INDENT = 4;

export interface Block {
  id: string;
  kind: BlockKind;
  /** The container it shows in: a tab or a board, or null for the page body (tabs: null). */
  parent: string | null;
  /** Its sort key among its siblings; null when it has none. */
  key: string | null;
  /** `block_props` as an object; values are validated where they are read. */
  props: Record<string, unknown>;
  /** The stored row. */
  row: Row;
  /** The blocks shown inside it, in order: a tab's blocks, a board's nodes. */
  children: Block[];
}

export interface BlockTree {
  /** The collection's `page` block (it holds the style), or null before the first edit. */
  page: Row | null;
  /** The page body, in order (tabs are not part of it). */
  blocks: Block[];
  /** Every tab, in order; a tab inside another shows as a tab of the page. */
  tabs: Block[];
  /** Every block shown, by id (not the page block). */
  byId: Map<string, Block>;
  /** The nodes of each live board, in order (z-order). */
  boards: Map<string, Block[]>;
}

export interface Page extends BlockTree {
  style: PageStyle;
  /** The tab shown first: null shows the body; the first tab when the body is empty. */
  activeTab: string | null;
  /** The items of every live row, in order. */
  rows: Map<string, Row[]>;
  /** "Everything else": the members in no live row, in order. */
  rest: Row[];
  /** The row of every member, null for "Everything else". */
  rowOf: Map<string, string | null>;
  /** The key that orders a member inside its container; null when it has none there. */
  keyOf: Map<string, string | null>;
  /** The place row that counts for each member, when it has one. */
  places: Map<string, Row>;
  /** The rows that fill themselves from a rule, with their chips. */
  smart: Map<string, string[]>;
  /** The number shown on each numbered text block (1, 2, ... per run in its container). */
  numbers: Map<string, number>;
}

export interface PageInput {
  collectionId: string;
  blocks: Row[];
  places: Row[];
  /** The collection's live items in scope, newest first. */
  members: Row[];
  /** True when the item matches a smart row's chips; built by the UI from core/chips. */
  matchRule?: (item: Row, chips: readonly string[]) => boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const live = (row: Row) => row.deleted_at == null;

function byKeyThenId(a: Block, b: Block): number {
  return compareKeys(a.key ?? '', b.key ?? '') || compareKeys(a.id, b.id);
}

/** The block part of a page: the tree, tabs and boards. */
export function blockTree(collectionId: string, rows: Row[]): BlockTree {
  const pageId = pageBlockId(collectionId);
  let page: Row | null = null;
  const all = new Map<string, Block>();
  for (const row of rows) {
    if (!live(row) || row.collection_id !== collectionId) continue;
    const kind = String(row.kind ?? '');
    if (!KINDS.has(kind)) continue;
    if (kind === 'page') {
      if (row.id === pageId) page = row;
      continue;
    }
    if (row.id === pageId) continue;
    all.set(row.id, {
      id: row.id,
      kind: kind as BlockKind,
      parent: null,
      key: str(row.sort_key),
      props: propsObject(row.block_props),
      row,
      children: [],
    });
  }

  const blocks: Block[] = [];
  const tabs: Block[] = [];
  const boards = new Map<string, Block[]>();
  for (const b of all.values()) if (b.kind === 'board') boards.set(b.id, b.children);
  const byId = new Map<string, Block>();
  for (const b of all.values()) {
    const parentId = str(b.row.parent_id);
    const parent = parentId ? all.get(parentId) : undefined;
    if (b.kind === 'tab') {
      tabs.push(b);
    } else if (b.kind === 'node') {
      // A node lives on its board or nowhere.
      if (parent?.kind !== 'board') continue;
      b.parent = parent.id;
      parent.children.push(b);
    } else if (parent?.kind === 'tab') {
      b.parent = parent.id;
      parent.children.push(b);
    } else {
      blocks.push(b);
    }
    byId.set(b.id, b);
  }
  blocks.sort(byKeyThenId);
  tabs.sort(byKeyThenId);
  for (const b of byId.values()) b.children.sort(byKeyThenId);
  return { page, blocks, tabs, byId, boards };
}

/** Rows in page order: the body first, then each tab's blocks. */
function rowsInPageOrder(tree: BlockTree): Block[] {
  const out: Block[] = [];
  for (const b of tree.blocks) if (b.kind === 'row') out.push(b);
  for (const tab of tree.tabs) for (const b of tab.children) if (b.kind === 'row') out.push(b);
  return out;
}

/** A smart row's chips: a non-empty list of non-empty strings, else null. */
export function ruleChips(props: Record<string, unknown>): string[] | null {
  const rule = props.rule;
  if (!Array.isArray(rule) || !rule.length || rule.length > MAX_RULE_CHIPS) return null;
  const chips = rule.filter((c): c is string => typeof c === 'string' && c.trim() !== '');
  return chips.length === rule.length ? chips : null;
}

/**
 * Numbers per run and per nesting level (a list item's `indent`, E2 2026-11-29): an item nested
 * under a numbered item does not restart its parent's count, and a nested numbered list counts
 * on its own; anything that is not a nested list item ends every run.
 */
function numberRuns(list: Block[], out: Map<string, number>): void {
  const counts: number[] = [];
  for (const b of list) {
    const style = b.kind === 'text' ? b.props.style : undefined;
    const listItem = style === 'number' || style === 'bullet' || style === 'todo';
    const raw = Math.floor(Number(b.props.indent));
    const level =
      listItem && Number.isFinite(raw) ? Math.max(0, Math.min(MAX_TEXT_INDENT, raw)) : 0;
    if (style === 'number') {
      counts.length = level + 1;
      counts[level] = (counts[level] ?? 0) + 1;
      out.set(b.id, counts[level]);
    } else if (listItem && level > 0) {
      counts.length = level;
    } else {
      counts.length = 0;
    }
  }
}

export function buildPage(input: PageInput): Page {
  const { collectionId, members, matchRule } = input;
  const tree = blockTree(collectionId, input.blocks);
  const style = normalizePageStyle(tree.page?.block_props);
  const rowBlocks = rowsInPageOrder(tree);
  const isRow = new Set(rowBlocks.map((b) => b.id));
  // A notebook is a row of notes (notebook.ts): anything else placed there counts as unplaced.
  const notebooks = new Set(rowBlocks.filter(isNotebook).map((b) => b.id));

  // The place that counts for each member: the canonical id first, else the lowest id.
  const memberIds = new Set(members.map((m) => m.id));
  const places = new Map<string, Row>();
  for (const p of input.places) {
    const itemId = str(p.item_id);
    if (!itemId || !live(p) || p.collection_id !== collectionId || !memberIds.has(itemId)) continue;
    const have = places.get(itemId);
    const canonical = placeId(collectionId, itemId);
    if (
      !have ||
      (p.id === canonical && have.id !== canonical) ||
      (have.id !== canonical && compareKeys(p.id, have.id) < 0)
    ) {
      places.set(itemId, p);
    }
  }

  // Manual places: in a live row (keyed or not), or in "Everything else" with a key. A place in
  // "Everything else" without a key, or in a row that is gone, counts as no place at all.
  const rowOf = new Map<string, string | null>();
  const keyOf = new Map<string, string | null>();
  const unplaced: Row[] = [];
  for (const m of members) {
    const p = places.get(m.id);
    const blockId = p ? str(p.block_id) : null;
    const key = p ? str(p.sort_key) : null;
    if (blockId && isRow.has(blockId) && (!notebooks.has(blockId) || isPageItem(m))) {
      rowOf.set(m.id, blockId);
      keyOf.set(m.id, key);
    } else if (p && !blockId && key) {
      rowOf.set(m.id, null);
      keyOf.set(m.id, key);
    } else {
      unplaced.push(m);
    }
  }

  // Smart rows take the unplaced members that match, the first in page order winning.
  const smart = new Map<string, string[]>();
  for (const b of rowBlocks) {
    const chips = notebooks.has(b.id) ? null : ruleChips(b.props);
    if (chips) smart.set(b.id, chips);
  }
  for (const m of unplaced) {
    let row: string | null = null;
    if (matchRule) {
      for (const [id, chips] of smart) {
        if (matchRule(m, chips)) {
          row = id;
          break;
        }
      }
    }
    rowOf.set(m.id, row);
    keyOf.set(m.id, null);
  }

  const lists = new Map<string | null, Row[]>([[null, []]]);
  for (const b of rowBlocks) lists.set(b.id, []);
  for (const m of members) lists.get(rowOf.get(m.id) ?? null)!.push(m);
  const position = new Map(members.map((m, i) => [m.id, i]));
  const byPlace = (a: Row, b: Row): number => {
    const ka = keyOf.get(a.id) ?? null;
    const kb = keyOf.get(b.id) ?? null;
    if (ka === null || kb === null) {
      if (ka !== kb) return ka === null ? -1 : 1;
      return position.get(a.id)! - position.get(b.id)!;
    }
    return compareKeys(ka, kb) || compareKeys(a.id, b.id);
  };
  for (const list of lists.values()) list.sort(byPlace);
  const rest = lists.get(null)!;
  lists.delete(null);

  const numbers = new Map<string, number>();
  numberRuns(tree.blocks, numbers);
  for (const tab of tree.tabs) numberRuns(tab.children, numbers);

  return {
    ...tree,
    style,
    activeTab: tree.blocks.length === 0 && tree.tabs.length ? tree.tabs[0].id : null,
    rows: lists as Map<string, Row[]>,
    rest,
    rowOf,
    keyOf,
    places,
    smart,
    numbers,
  };
}

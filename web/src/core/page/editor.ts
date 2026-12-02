// The collection page editor (WP-10.14, ADR-0013 §3; the user, 2026-11-07: "drag to order them
// however you want", "a Notion editor inside it"). Every change goes through `Account.write` and
// `Account.delete`, one database transaction per operation, so its outbox ops push together. Each
// operation records its inverse writes on an undo stack (⌘Z, ⇧⌘Z): the previous values of the
// fields and props keys it touched, and a block it deleted written again.
//
// Keys come from the order the user sees (the UI passes it), never from every live row, so an
// item hidden by a filter does not decide where a drop lands (lesson of the WP-10.10 review). A
// container is renumbered with spread() when keys tie or a key would pass 64 characters.
//
// Blocks cannot be restored (02 §7: restore is for items), so undoing a delete writes the block
// again under a new id; later steps that name the old id follow it (`resolve`).
//
// Edits run one at a time, in the order they were started: an edit that starts while another is
// saving (typing during a move) waits for it and is its own undo step. Only `transaction(fn)`
// joins edits, through the `tx` it hands to `fn` (phase-1 review: an editor-wide "inside an edit"
// flag let a concurrent edit join the wrong one).
import { Dexie, type Transaction } from 'dexie';
import type { Account } from '@saver/extension/sync/engine';
import { sha256Hex } from '@saver/extension/blob/sha256';
import { fmt, parse, uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { between, compareKeys, sequence, spread } from '../sortKey';
import {
  freshNodeId,
  nodeCreateFields,
  nodeElement,
  nodeId,
  sceneToWrites,
  type BoardElement,
  type SceneWrites,
} from './board';
import { mediaFields } from './cover_upload';
import { pageBlockId, placeId } from './ids';
import { jsonbBytes } from './jsonb';
import { blockTree, type Block, type BlockKind, type BlockTree, type Page } from './model';
import { propsObject, styleValue } from './style';
import { ROW_LAYOUTS, ROW_SIZES } from './layouts';

export type PageEntity = 'page_blocks' | 'collection_places';

export type PageEditErrorCode =
  'not_found' | 'wrong_kind' | 'wrong_parent' | 'not_a_row' | 'too_large';

export class PageEditError extends Error {
  override name = 'PageEditError';
  constructor(readonly code: PageEditErrorCode) {
    super(code);
  }
}

/** The browser's old local style of the collection (prefs CollectionStyle), read on first edit. */
export interface PageSeed {
  cover?: string | null;
  accent?: string | null;
  view?: string | null;
  density?: number | null;
}

export interface PageEditorOptions {
  /** The old local style; read once, when the page block is first written. */
  seed?: () => PageSeed | null | undefined;
  now?: () => number;
  newId?: () => string;
  /** Undo steps kept (default 200). */
  limit?: number;
}

/**
 * The server's limits (0024): keys of at most 64 characters, props of at most 64 KiB of their
 * jsonb text (measured as the server does: jsonb.ts).
 */
export const MAX_KEY_LENGTH = 64;
export const MAX_PROPS_BYTES = 65_536;
/** Edits of one block's same keys closer than this make one undo step (typing). */
export const COALESCE_MS = 1_500;

const KEY = /^[0-9A-Za-z]{1,64}$/;
const ADDABLE: ReadonlySet<string> = new Set(['tab', 'row', 'text', 'divider', 'link', 'board']);
/** Enter at the end of these continues the list; any other style starts body text. */
const LIST_STYLES: ReadonlySet<unknown> = new Set(['bullet', 'number', 'todo']);

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const json = (v: unknown) => JSON.stringify(v ?? null);
const bytes = jsonbBytes;

// -- undo -----------------------------------------------------------------------------------------

/** Blocks, or a page cover's collection_media row (WP-10.35, ADR-0018 §7). */
type OwnEntity = 'page_blocks' | 'collection_media';

type Op =
  | { op: 'write'; entity: PageEntity; id: string; fields: Record<string, unknown> }
  /**
   * A new row; written under a new id when `id` is a tombstone (an undone delete). `at`: the
   * siblings it sat between when it was deleted; brought back, it goes right after the one before
   * it (else right before the one after), not by its old key alone (see placeAgain).
   */
  | {
      op: 'create';
      entity?: OwnEntity;
      id: string;
      fields: Record<string, unknown>;
      at?: Beside;
    }
  | { op: 'delete'; entity?: OwnEntity; id: string }
  /** A notebook's page (an item) to Trash or back from it (core/page/notebook.ts). */
  | { op: 'trash'; id: string; trashed: boolean };

/** A block's siblings when it was deleted, the one before it and the one after (null: none). */
interface Beside {
  after: string | null;
  before: string | null;
}

interface Step {
  forward: Op;
  inverse: Op[];
}

export interface UndoEntry {
  steps: Step[];
  /** Consecutive entries with the same tag inside COALESCE_MS merge (typing in one block). */
  tag?: string;
  at: number;
  /** When it was last undone (Date.now), for the library's undo to take turns by. */
  undoneAt?: number;
  /** Told when it is undone or redone, however (a toast's Undo, ⌘Z, the page's buttons). */
  notices?: ((to: 'undone' | 'done') => void)[];
}

/** A write's fields with another's on top; `block_props` (a map write) merges key by key. */
function overWrite(
  under: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...under, ...over };
  if ('block_props' in under && 'block_props' in over) {
    out.block_props = { ...propsObject(under.block_props), ...propsObject(over.block_props) };
  }
  return out;
}

const sameTarget = (a: Op, b: Op) =>
  a.op === 'write' && b.op === 'write' && a.entity === b.entity && a.id === b.id;

/**
 * Two typing steps as one, or null when they are not the same writes of the same rows. Each edit
 * writes only the keys it changes (writeProps), so neither step alone names every key: redo takes
 * the union of the forwards (the newest value of each key), undo the union of the inverses (the
 * oldest value of each key: where typing started).
 */
function mergeSteps(older: readonly Step[], newer: readonly Step[]): Step[] | null {
  if (older.length !== newer.length) return null;
  const out: Step[] = [];
  for (let i = 0; i < older.length; i += 1) {
    const a = older[i];
    const b = newer[i];
    if (a.forward.op !== 'write' || b.forward.op !== 'write' || !sameTarget(a.forward, b.forward))
      return null;
    if (a.inverse.length !== 1 || b.inverse.length !== 1) return null;
    const [ia] = a.inverse;
    const [ib] = b.inverse;
    if (ia.op !== 'write' || ib.op !== 'write' || !sameTarget(ia, ib)) return null;
    out.push({
      forward: { ...a.forward, fields: overWrite(a.forward.fields, b.forward.fields) },
      inverse: [{ ...ia, fields: overWrite(ib.fields, ia.fields) }],
    });
  }
  return out;
}

/** Undo and redo entries; the editor fills it. Listeners hear every change of either list. */
export class UndoStack {
  private done: UndoEntry[] = [];
  private undone: UndoEntry[] = [];
  private open = false;
  private listeners = new Set<() => void>();

  constructor(readonly limit = 200) {}

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /**
   * When the newest undoable edit was made, and when the newest redoable one was undone (null:
   * none). The library's undo (ui/library/undo.ts) takes turns with this stack by these times,
   * the steps' own, so a sync or a listener's call never counts as an edit.
   */
  get undoAt(): number | null {
    return this.done.at(-1)?.at ?? null;
  }

  get redoAt(): number | null {
    const top = this.undone.at(-1);
    return top ? (top.undoneAt ?? top.at) : null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  push(entry: UndoEntry): void {
    const top = this.done.at(-1);
    const merged =
      this.open && top && entry.tag && top.tag === entry.tag && entry.at - top.at < COALESCE_MS
        ? mergeSteps(top.steps, entry.steps)
        : null;
    if (top && merged) {
      top.steps = merged;
      top.at = entry.at;
    } else {
      this.done.push(entry);
      if (this.done.length > this.limit) this.done.shift();
    }
    this.open = Boolean(entry.tag);
    this.undone = [];
    this.changed();
  }

  /** @internal */ takeUndo(): UndoEntry | undefined {
    this.open = false;
    return this.done.pop();
  }

  /** @internal */ takeRedo(): UndoEntry | undefined {
    this.open = false;
    return this.undone.pop();
  }

  /** @internal */ settle(entry: UndoEntry, to: 'done' | 'undone'): void {
    if (to === 'undone') entry.undoneAt = Date.now();
    (to === 'done' ? this.done : this.undone).push(entry);
    this.changed();
  }

  /**
   * Tells `fn` each time the edit tagged `tag` is undone or redone, however it is (a toast's Undo,
   * ⌘Z, the page's buttons), so its toast can say so (round 2, 2026-11-29). False when no edit
   * with that tag is kept (it changed nothing). It goes with the edit when the history drops it.
   */
  watch(tag: string, fn: (to: 'undone' | 'done') => void): boolean {
    const entry =
      this.done.findLast((e) => e.tag === tag) ?? this.undone.findLast((e) => e.tag === tag);
    if (!entry) return false;
    (entry.notices ??= []).push(fn);
    return true;
  }

  /** @internal Tells the edit's watchers it was undone or redone. */
  tell(entry: UndoEntry, to: 'undone' | 'done'): void {
    for (const fn of entry.notices ?? []) {
      try {
        fn(to);
      } catch {
        // A watcher's failure is not the edit's.
      }
    }
  }

  /** @internal Takes out the undo entry tagged `tag` wherever it is; null when it is gone. */
  takeTagged(tag: string): { entry: UndoEntry; top: boolean } | null {
    const at = this.done.findIndex((e) => e.tag === tag);
    if (at < 0) return null;
    const top = at === this.done.length - 1;
    const [entry] = this.done.splice(at, 1);
    this.open = false;
    this.changed();
    return { entry, top };
  }

  clear(): void {
    this.done = [];
    this.undone = [];
    this.open = false;
    this.changed();
  }
}

// -- keys -----------------------------------------------------------------------------------------

export interface KeySlot {
  id: string;
  /** Its key in this container now; null when it has none. */
  key: string | null;
  /** Moved or new: it needs a key. */
  moving: boolean;
}

/** `n` ascending keys strictly between `lo` and `hi`, by bisection (short keys). */
function keysBetween(lo: string | null, hi: string | null, n: number): string[] {
  if (n <= 0) return [];
  const mid = Math.floor(n / 2);
  const key = between(lo, hi);
  return [...keysBetween(lo, key, mid), key, ...keysBetween(key, hi, n - mid - 1)];
}

/**
 * The new keys that make a container show `slots` in this order: the unkeyed head stays unkeyed
 * (unkeyed items come first), keyed items keep their keys, and the moved items, with any unkeyed
 * item after them, get keys between their keyed neighbors. Null when keys tie, run backwards or a
 * key would pass 64 characters: the container must be renumbered.
 */
export function assignKeys(slots: readonly KeySlot[]): Map<string, string> | null {
  const out = new Map<string, string>();
  let start = 0;
  while (start < slots.length && !slots[start].moving && slots[start].key === null) start += 1;
  let lo: string | null = null;
  let run: string[] = [];
  const flush = (hi: string | null): boolean => {
    if (run.length) {
      const keys = keysBetween(lo, hi, run.length);
      if (keys.some((k) => k.length > MAX_KEY_LENGTH || !KEY.test(k))) return false;
      run.forEach((id, i) => out.set(id, keys[i]));
      run = [];
    }
    return true;
  };
  for (const slot of slots.slice(start)) {
    if (slot.moving || slot.key === null || !KEY.test(slot.key)) {
      run.push(slot.id);
      continue;
    }
    if (lo !== null && slot.key <= lo) return null;
    if (!flush(slot.key)) return null;
    lo = slot.key;
  }
  return flush(null) ? out : null;
}

// -- text -----------------------------------------------------------------------------------------

type PMNode = {
  type?: unknown;
  text?: unknown;
  marks?: unknown;
  content?: unknown;
  [k: string]: unknown;
};

function nodeOf(doc: unknown): PMNode | null {
  return doc && typeof doc === 'object' && !Array.isArray(doc) ? (doc as PMNode) : null;
}

const inline = (doc: PMNode | null): PMNode[] =>
  Array.isArray(doc?.content) ? (doc.content as PMNode[]).filter((n) => nodeOf(n)) : [];

/**
 * Two one-block ProseMirror docs as one (Backspace at the start of the second): the first's node
 * with both contents, touching text with the same marks joined.
 */
export function joinDocs(a: unknown, b: unknown): unknown {
  const first = nodeOf(a);
  const second = nodeOf(b);
  if (!first) return second ?? { type: 'paragraph', content: [] };
  const content: PMNode[] = [];
  for (const n of [...inline(first), ...inline(second)]) {
    const last = content.at(-1);
    if (
      last &&
      last.type === 'text' &&
      n.type === 'text' &&
      typeof last.text === 'string' &&
      typeof n.text === 'string' &&
      json(last.marks ?? []) === json(n.marks ?? [])
    ) {
      content[content.length - 1] = { ...last, text: last.text + n.text };
    } else {
      content.push(n);
    }
  }
  return { ...first, content };
}

/** The doc's size in ProseMirror positions inside its block: the caret offset after it. */
export function docLength(doc: unknown): number {
  return inline(nodeOf(doc)).reduce(
    (n, node) => n + (node.type === 'text' && typeof node.text === 'string' ? node.text.length : 1),
    0,
  );
}

// -- the editor -----------------------------------------------------------------------------------

export interface Position {
  /** The container: null for the page body (and for tabs), else a tab id. */
  parent?: string | null;
  /**
   * Index in the container's blocks without the one placed (the view passed, else as stored now,
   * with what this edit placed there before); default: the end.
   */
  index?: number;
  /**
   * The sibling it goes right after, or right before: wins over `index` while that sibling is in
   * the container. The UI passes the block it acts on, not a count in the list it drew (P8 of the
   * 2026-11-29 audit: "pass neighbour ids, never an index, across that boundary").
   */
  after?: string;
  before?: string;
}

/** `keepChildren`: a tab's blocks move to the end of the body before the tab goes. */
export interface DeleteOptions {
  keepChildren?: boolean;
}

/** Where a board was last looked at (`block_props.view`): its middle in the scene, and the zoom. */
export interface BoardViewProps {
  x: number;
  y: number;
  zoom: number;
}

/** The view to store, or undefined when it is not whole (nothing is written then). */
function wholeView(v: BoardViewProps): BoardViewProps | undefined {
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  if (!v || !finite(v.x) || !finite(v.y) || !finite(v.zoom) || v.zoom <= 0) return undefined;
  return { x: v.x, y: v.y, zoom: v.zoom };
}

export interface StyleOptions {
  /**
   * WP-10.65 (ADR-0021 §4): keep the uploaded header that leaves the page ("Save header" keeps
   * the old one, so the user can switch back) instead of soft-deleting it.
   */
  keepCover?: boolean;
}

/** A picture for the page, as attachPageMedia writes it (WP-10.35, WP-10.65). */
export interface PageMediaFile {
  bytes: Uint8Array;
  mime: string;
  width: number | null;
  height: number | null;
  /** The bytes' hash when the caller has it (a baked effect); else it is computed here. */
  sha256?: string;
}

/**
 * `id`: the block's id when every browser computes it alike (the Cards tab, core/page/tabs.ts), so
 * two that add it offline write one row; a tombstone there makes a new id instead.
 */
export interface AddOptions {
  id?: string;
}

/** A block for addBlocks: its kind and props. */
export interface NewBlock {
  kind: BlockKind;
  props?: Record<string, unknown>;
}

/** The edits of a running `transaction()`: they join it (one database transaction, one undo step). */
export interface PageTx {
  setStyle(patch: Record<string, unknown>, options?: StyleOptions): Promise<void>;
  addBlock(
    kind: BlockKind,
    props?: Record<string, unknown>,
    at?: Position,
    visibleSiblings?: readonly string[],
    options?: AddOptions,
  ): Promise<string>;
  /** Several new blocks together at `at`, in order (a paste); one plan for their keys. */
  addBlocks(blocks: readonly NewBlock[], at?: Position): Promise<string[]>;
  updateBlock(id: string, patch: Record<string, unknown>): Promise<void>;
  moveBlock(id: string, at: Position, visibleSiblings?: readonly string[]): Promise<void>;
  deleteBlock(id: string, options?: DeleteOptions): Promise<void>;
  duplicateBlock(id: string): Promise<string>;
  moveItems(
    itemIds: readonly string[],
    to: { block: string | null; index: number },
    visibleOrder: readonly string[],
  ): Promise<void>;
  createRowWith(
    itemIds: readonly string[],
    at?: Position,
    props?: Record<string, unknown>,
  ): Promise<string>;
  splitText(id: string, before: unknown, after: unknown): Promise<string>;
  mergeText(id: string): Promise<{ into: string; offset: number } | null>;
  featureItems(pageId: string, itemIds: readonly string[], blockId?: string | null): Promise<void>;
  unfeatureItems(pageId: string, itemIds: readonly string[]): Promise<void>;
  /** An item this edit made (a notebook's page): Undo puts it in Trash, Redo brings it back. */
  madeItem(itemId: string): Promise<void>;
  /** Puts an item in Trash (a notebook's page); Undo brings it back. */
  trashItem(itemId: string): Promise<void>;
  /** moveItems for items the page does not show yet (a page this edit made). */
  placeItems(
    itemIds: readonly string[],
    to: { block: string | null; index: number },
    visibleOrder: readonly string[],
  ): Promise<void>;
}

/** One running edit: its undo steps, its database transaction and the tx its parts join. */
interface Ctx {
  steps: Step[];
  tag?: string;
  trans: Transaction | null;
  open: boolean;
  tx: PageTx;
  /**
   * The order this edit left each container in (by `containerKey`) once it placed or deleted
   * blocks there: its next index there counts them (E1, 2026-11-29; see `siblingOrder`).
   */
  orders: Map<string, string[]>;
}

/** A container's key in `Ctx.orders`: the tabs, the body or a tab. */
const containerKey = (parent: string | null, kind: string) =>
  kind === 'tab' ? 'tabs' : (parent ?? 'body');

/** The blocks of the container `block` shows in, in order: the tabs, the body or a tab. */
const siblingsIn = (tree: BlockTree, block: Block): Block[] =>
  block.kind === 'tab'
    ? tree.tabs
    : block.parent === null
      ? tree.blocks
      : (tree.byId.get(block.parent)?.children ?? []);

export class PageEditor {
  readonly history: UndoStack;
  private readonly pageId: string;
  private readonly now: () => number;
  private readonly newId: () => string;
  private queue: Promise<unknown> = Promise.resolve();
  /** The edit running now (edits run one at a time). */
  private running: Ctx | null = null;
  /** Old block id to the id it was written again under (undone deletes). */
  private alias = new Map<string, string>();
  /** The blocks an undo or a redo brought back, to place beside their siblings (applyAll). */
  private placing: { id: string; at: Beside }[] | null = null;

  constructor(
    readonly account: Account,
    readonly collectionId: string,
    private readonly getPage: () => Page,
    private readonly options: PageEditorOptions = {},
  ) {
    this.pageId = pageBlockId(collectionId);
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? uuid7;
    this.history = new UndoStack(options.limit);
  }

  private get store() {
    return this.account.store;
  }

  get canUndo(): boolean {
    return this.history.canUndo;
  }

  get canRedo(): boolean {
    return this.history.canRedo;
  }

  /** The id a block has now: an undone delete wrote it again under another id. */
  resolve(id: string): string {
    let out = id;
    const seen = new Set<string>([id]);
    for (let next = this.alias.get(out); next !== undefined && !seen.has(next);) {
      seen.add(next);
      out = next;
      next = this.alias.get(out);
    }
    return out;
  }

  // -- running --------------------------------------------------------------------------------

  /**
   * True inside the running edit's own database transaction: a call on the editor there would
   * wait for that edit to end, which waits for the call.
   */
  private inside(): boolean {
    const trans = this.running?.trans;
    if (!trans) return false;
    for (let t: Transaction | undefined = Dexie.currentTransaction ?? undefined; t; t = t.parent) {
      if (t === trans) return true;
    }
    return false;
  }

  /** Runs `fn` after every edit started before it. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inside()) {
      return Promise.reject(
        new Error('PageEditor: inside transaction(), edit through its tx, not the editor'),
      );
    }
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** One undoable edit: one database transaction and one undo entry, after the edits before it. */
  private op<T>(fn: (tx: PageTx) => Promise<T>, tag?: string): Promise<T> {
    return this.enqueue(async () => {
      const ctx = {
        steps: [],
        tag,
        trans: null,
        open: true,
        orders: new Map(),
      } as Omit<Ctx, 'tx'> as Ctx;
      ctx.tx = this.txFor(ctx);
      const alias = new Map(this.alias);
      this.running = ctx;
      try {
        const out = await this.store.transaction(async () => {
          ctx.trans = Dexie.currentTransaction ?? null;
          await this.ensurePageRow(this.options.seed?.() ?? null);
          return fn(ctx.tx);
        });
        if (ctx.steps.length) {
          this.history.push({ steps: ctx.steps, tag: ctx.tag, at: this.now() });
        }
        return out;
      } catch (e) {
        this.alias = alias;
        throw e;
      } finally {
        ctx.open = false;
        this.running = null;
      }
    });
  }

  /** The edits that join `ctx`; they refuse once it has ended. */
  private txFor(ctx: Ctx): PageTx {
    const tx: PageTx = {
      setStyle: (patch, options) => this.doSetStyle(ctx, patch, options),
      addBlock: (kind, props = {}, at = {}, visibleSiblings, options) =>
        this.doAddBlock(ctx, kind, props, at, visibleSiblings, options),
      addBlocks: (blocks, at = {}) => this.doAddBlocks(ctx, blocks, at),
      updateBlock: (id, patch) => this.doUpdateBlock(ctx, id, patch),
      moveBlock: (id, at, visibleSiblings) => this.doMoveBlock(ctx, id, at, visibleSiblings),
      deleteBlock: (id, options) => this.doDeleteBlock(ctx, id, options),
      duplicateBlock: (id) => this.doDuplicateBlock(ctx, id),
      moveItems: (itemIds, to, visibleOrder) => this.doMoveItems(ctx, itemIds, to, visibleOrder),
      createRowWith: async (itemIds, at = {}, props = {}) => {
        const row = await ctx.tx.addBlock('row', props, at);
        await ctx.tx.moveItems(itemIds, { block: row, index: 0 }, []);
        return row;
      },
      splitText: (id, before, after) => this.doSplitText(ctx, id, before, after),
      mergeText: (id) => this.doMergeText(ctx, id),
      featureItems: (pageId, itemIds, blockId = null) =>
        this.doFeatureItems(ctx, pageId, itemIds, blockId),
      unfeatureItems: (pageId, itemIds) => this.doUnfeatureItems(ctx, pageId, itemIds),
      madeItem: async (itemId) => {
        // Made already: only its undo step is recorded.
        ctx.steps.push({
          forward: { op: 'trash', id: itemId, trashed: false },
          inverse: [{ op: 'trash', id: itemId, trashed: true }],
        });
      },
      trashItem: (itemId) =>
        this.step(ctx, { op: 'trash', id: itemId, trashed: true }, [
          { op: 'trash', id: itemId, trashed: false },
        ]),
      placeItems: (itemIds, to, visibleOrder) =>
        this.doMoveItems(ctx, itemIds, to, visibleOrder, false),
    };
    const guarded = {} as Record<string, unknown>;
    for (const [name, fn] of Object.entries(tx) as [
      string,
      (...a: unknown[]) => Promise<unknown>,
    ][]) {
      guarded[name] = (...args: unknown[]) =>
        ctx.open
          ? fn(...args)
          : Promise.reject(new Error('PageEditor: this tx ended with its transaction'));
    }
    return guarded as unknown as PageTx;
  }

  /**
   * Runs several edits as one undo step and one transaction: `fn` edits through `tx` (a call on
   * the editor itself is refused) and awaits nothing else (an IndexedDB transaction ends at any
   * other wait).
   */
  transaction<T>(fn: (tx: PageTx) => Promise<T>, tag?: string): Promise<T> {
    return this.op(fn, tag);
  }

  private resolveFields(fields: Record<string, unknown>): Record<string, unknown> {
    const out = { ...fields };
    for (const k of ['parent_id', 'block_id']) {
      if (typeof out[k] === 'string') out[k] = this.resolve(out[k] as string);
    }
    // An uploaded cover written again under a new id (an undone delete of its row).
    const props = out.block_props as Record<string, unknown> | null | undefined;
    if (props && typeof props === 'object' && typeof props.cover_media === 'string') {
      out.block_props = { ...props, cover_media: this.resolve(props.cover_media) };
    }
    // WP-10.65: a media backdrop names its row too.
    const b = (out.block_props as Record<string, unknown> | null | undefined)?.backdrop as
      Record<string, unknown> | null | undefined;
    if (b && typeof b === 'object' && b.kind === 'media' && typeof b.value === 'string') {
      out.block_props = {
        ...(out.block_props as Record<string, unknown>),
        backdrop: { ...b, value: this.resolve(b.value) },
      };
    }
    return out;
  }

  /**
   * True when the server refused the block's create and has no row (the create paused in Needs
   * attention, and nothing pending would create it): a write of only some fields would be
   * refused too. A create the server applied but no pull brought back yet leaves no op, so it
   * does not count; nor does one still on its way.
   */
  private async createRefused(id: string): Promise<boolean> {
    if (await this.store.base('page_blocks', id)) return false;
    const ops = await this.store.outboxFor('page_blocks', id);
    if (ops.some((o) => o.paused === null)) return false;
    return ops.some((o) => o.op === 'upsert' && o.change.fields?.kind != null);
  }

  /**
   * A block write as it goes: with the block's create fields and whole props when its create was
   * refused, so the write creates it (as a board's node writes do) instead of being refused too.
   */
  private async blockWrite(
    id: string,
    fields: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if ('kind' in fields || !(await this.createRefused(id))) return fields;
    const row = await this.store.row('page_blocks', id);
    if (!row || row.deleted_at != null || row.kind == null) return fields;
    const out: Record<string, unknown> = {
      collection_id: row.collection_id,
      parent_id: row.parent_id ?? null,
      kind: row.kind,
      sort_key: row.sort_key ?? null,
      ...fields,
    };
    if ('block_props' in fields || row.block_props != null) {
      const patch = propsObject(fields.block_props);
      const props: Record<string, unknown> = { ...propsObject(row.block_props), ...patch };
      for (const [k, v] of Object.entries(patch)) if (v === null) delete props[k];
      out.block_props = props;
    }
    return out;
  }

  /**
   * An item to Trash or back, only when it is not there already (the page's Undo toast may have
   * restored it first); a purged item stays gone.
   */
  private async applyTrash(id: string, trashed: boolean): Promise<void> {
    const row = await this.store.row('items', id);
    if (!row || row.purged_at != null) return;
    if (trashed && row.deleted_at == null) await this.account.delete('items', id);
    if (!trashed && row.deleted_at != null) await this.account.restore(id);
  }

  private async apply(op: Op): Promise<void> {
    if (op.op === 'trash') return this.applyTrash(op.id, op.trashed);
    if (op.op === 'write') {
      const id = this.resolve(op.id);
      const fields = this.resolveFields(op.fields);
      await this.account.write(
        op.entity,
        id,
        op.entity === 'page_blocks' ? await this.blockWrite(id, fields) : fields,
      );
    } else if (op.op === 'delete') {
      const entity = op.entity ?? 'page_blocks';
      const id = this.resolve(op.id);
      const row = await this.store.row(entity, id);
      // A delete of a row the server never had would stop the sync (invalid: row not found).
      if (row && row.deleted_at == null) await this.account.delete(entity, id);
    } else if (op.entity === 'collection_media') {
      await this.reviveMedia(op.id, op.fields);
    } else {
      const fields = this.resolveFields(op.fields);
      let id = this.resolve(op.id);
      const row = await this.store.row('page_blocks', id);
      if (row && row.deleted_at != null) {
        const el =
          fields.kind === 'node'
            ? nodeElement({ id, props: propsObject(fields.block_props) })
            : null;
        // A node keeps a board's own id for its element (board.ts): the first generation that is
        // no tombstone, so a node deleted and brought back on the same board never lands on it.
        let next: string;
        if (el && typeof fields.parent_id === 'string') {
          const board = fields.parent_id;
          const dead = new Set<string>([id]);
          for (let g = 0; g < 1000; g += 1) {
            const candidate = nodeId(board, el.id, g);
            const there = await this.store.row('page_blocks', candidate);
            if (!there || there.deleted_at == null) break;
            dead.add(candidate);
          }
          next = freshNodeId(board, el.id, (x) => dead.has(x));
        } else {
          next = this.newId();
        }
        // Never an alias to itself: resolve() would stop there and write onto the tombstone.
        if (next !== id) this.alias.set(id, next);
        id = next;
        await this.account.write('page_blocks', id, fields);
        if (op.at) this.placing?.push({ id, at: op.at });
        return;
      }
      await this.account.write('page_blocks', id, fields);
    }
  }

  /**
   * An undo's or a redo's ops, then the blocks they brought back go back beside their siblings,
   * in the order brought back (placeAgain). After all the ops: a later op of the same undo puts
   * back the keys its edit wrote to those siblings (a block added inside a tie rewrites the tie's
   * later keys), which would move them again.
   */
  private async applyAll(ops: readonly Op[]): Promise<void> {
    this.placing = [];
    try {
      for (const op of ops) await this.apply(op);
      for (const { id, at } of this.placing) await this.placeAgain(id, at);
    } finally {
      this.placing = null;
    }
  }

  /**
   * A block brought back under a new id goes back between the siblings it was deleted from: right
   * after the one before it, else right before the one after, as they are now. Its old key alone
   * would not do: tied keys show in id order and its new id sorts last, and a tie's keys may have
   * been written since. Only it gets a key (and, inside a tie, the tie's later blocks: plan). With
   * neither sibling there, its old key places it. An undone multi-block delete brings its blocks
   * back last first, each beside a block that was never gone or is placed already: in reverse,
   * each goes back into the order it was deleted from, so the whole order is as it was.
   */
  private async placeAgain(id: string, at: Beside): Promise<void> {
    const tree = await this.storedTree();
    const block = tree.byId.get(id);
    if (!block) return;
    const list = siblingsIn(tree, block).map((b) => b.id);
    const others = list.filter((x) => x !== id);
    const after = at.after === null ? null : others.indexOf(this.resolve(at.after));
    const before = at.before === null ? null : others.indexOf(this.resolve(at.before));
    let index: number;
    if (after !== null && after >= 0) index = after + 1;
    else if (before !== null && before >= 0) index = before;
    else if (after === null && others.length) index = 0;
    else return;
    const final = [...others.slice(0, index), id, ...others.slice(index)];
    if (final.every((x, i) => x === list[i])) return;
    const keys = await this.plan(final, new Set([id]), async (x) => tree.byId.get(x)?.key ?? null);
    for (const [x, key] of keys) await this.account.write('page_blocks', x, { sort_key: key });
  }

  /**
   * A cover's collection_media row again (Undo of its delete, Redo of its upload): rows cannot be
   * restored (02 §7), so it is written under a new id with the same bytes, as pending_upload with
   * an upload queue entry: only media_mark_uploaded writes uploaded. Bytes held here go with it;
   * without them the upload only verifies the content-addressed object, which the server keeps
   * for 30 days after the old row's delete.
   */
  private async reviveMedia(id: string, fields: Record<string, unknown>): Promise<void> {
    const old = this.resolve(id);
    const row = await this.store.row('collection_media', old);
    if (row && row.deleted_at == null) return;
    const next = this.newId();
    this.alias.set(old, next);
    const bytes = await this.store.getBytes(old);
    await this.account.write('collection_media', next, { ...fields, state: 'pending_upload' });
    if (bytes) await this.store.putBytes(next, bytes);
    await this.store.queueUpload(next);
  }

  private async step(ctx: Ctx, forward: Op, inverse: Op[]): Promise<void> {
    await this.apply(forward);
    ctx.steps.push({ forward, inverse });
  }

  undo(): Promise<boolean> {
    return this.replay('undo');
  }

  redo(): Promise<boolean> {
    return this.replay('redo');
  }

  /**
   * Undoes the edit made with `tag` (a toast's Undo) wherever it is in the history: the newest
   * one as ⌘Z does (Redo brings it back), an older one by its inverse, leaving the history. False
   * when ⌘Z or the toast undid it already, so the two are one operation that never runs twice.
   */
  undoTagged(tag: string): Promise<boolean> {
    return this.enqueue(async () => {
      const taken = this.history.takeTagged(tag);
      if (!taken) return false;
      const { entry, top } = taken;
      const alias = new Map(this.alias);
      try {
        // An async scope: Dexie follows native awaits only in one.
        await this.store.transaction(async () => {
          await this.applyAll([...entry.steps].reverse().flatMap((s) => s.inverse));
        });
      } catch (e) {
        this.alias = alias;
        this.history.settle(entry, 'done');
        throw e;
      }
      if (top) this.history.settle(entry, 'undone');
      this.history.tell(entry, 'undone');
      return true;
    });
  }

  private replay(direction: 'undo' | 'redo'): Promise<boolean> {
    return this.enqueue(async () => {
      const entry = direction === 'undo' ? this.history.takeUndo() : this.history.takeRedo();
      if (!entry) return false;
      const alias = new Map(this.alias);
      try {
        await this.store.transaction(async () => {
          await this.applyAll(
            direction === 'undo'
              ? [...entry.steps].reverse().flatMap((s) => s.inverse)
              : entry.steps.map((s) => s.forward),
          );
        });
      } catch (e) {
        this.alias = alias;
        this.history.settle(entry, direction === 'undo' ? 'done' : 'undone');
        throw e;
      }
      this.history.settle(entry, direction === 'undo' ? 'undone' : 'done');
      this.history.tell(entry, direction === 'undo' ? 'undone' : 'done');
      return true;
    });
  }

  // -- the page block -------------------------------------------------------------------------

  /**
   * The page block, written with the first edit when this browser has none. Another browser may
   * have made it already (this one has not pulled it yet) and chosen a style since: the seeded
   * keys get the lowest version there is, so any style chosen anywhere wins over them, on the
   * server and in every browser's merge, and they fill only keys nobody chose (review
   * 2026-11-07). The create fields keep their own version.
   */
  private async ensurePageRow(seed: PageSeed | null): Promise<void> {
    const row = await this.store.row('page_blocks', this.pageId);
    if (row && row.kind != null) return;
    const had = row?.field_versions ?? {};
    const props = Object.fromEntries(
      Object.entries(seedProps(seed)).filter(([k]) => had[`block_props.${k}`] === undefined),
    );
    await this.account.write('page_blocks', this.pageId, {
      collection_id: this.collectionId,
      parent_id: null,
      kind: 'page',
      sort_key: null,
      block_props: props,
    });
    if (Object.keys(props).length) await this.lowerSeedVersions(Object.keys(props));
  }

  /** The seed write's props keys at version 0 (in its outbox op and in the local row). */
  private async lowerSeedVersions(keys: string[]): Promise<void> {
    const op = (await this.store.outboxFor('page_blocks', this.pageId)).at(-1);
    const row = await this.store.row('page_blocks', this.pageId);
    if (!op || op.op !== 'upsert' || !row) return;
    const versions = { ...(op.change.versions ?? {}) };
    const fv = { ...(row.field_versions ?? {}) };
    for (const k of keys) {
      const key = `block_props.${k}`;
      const written = versions[key];
      if (typeof written !== 'string') continue;
      const low = fmt(0, 0, parse(written)[2]);
      versions[key] = low;
      if (fv[key] === written) fv[key] = low;
    }
    await this.store.updateChange(op.clientChangeId, { ...op.change, versions });
    await this.store.saveRow('page_blocks', { ...row, field_versions: fv });
  }

  /**
   * Writes the page block when it does not exist yet, seeded with the browser's old local style
   * (cover, accent, view as the layout of "Everything else", density as its size). Not undoable.
   */
  ensurePage(seed?: PageSeed | null): Promise<void> {
    // Dexie takes a native promise only from an async scope function.
    return this.enqueue(() =>
      this.store.transaction(async () => {
        await this.ensurePageRow(seed ?? this.options.seed?.() ?? null);
      }),
    );
  }

  /** Page style keys (ADR-0013 §3 `page` props); invalid values are left out, null clears. */
  setStyle(patch: Record<string, unknown>, options?: StyleOptions): Promise<void> {
    return this.op((tx) => tx.setStyle(patch, options));
  }

  private async doSetStyle(
    ctx: Ctx,
    patch: Record<string, unknown>,
    options: StyleOptions = {},
  ): Promise<void> {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      const value = styleValue(k, v);
      if (value !== undefined) clean[k] = value;
    }
    const now = propsObject(
      (await this.store.row('page_blocks', this.resolve(this.pageId)))?.block_props,
    );
    // ADR-0018 §7: `cover` and `cover_media` exclude each other, in one block_props write; a
    // removal clears both. The uploaded cover's row that leaves the page is soft-deleted, unless
    // the caller keeps it (WP-10.65 "Save header"). `cover_fx` describes only the cover_media it
    // was written with, so any other cover change clears it.
    const leaving: string[] = [];
    if ('cover' in clean || 'cover_media' in clean) {
      if (clean.cover_media) clean.cover = null;
      else if (clean.cover) clean.cover_media = null;
      else clean.cover = clean.cover_media = null;
      if (!('cover_fx' in clean)) clean.cover_fx = null;
      const was = typeof now.cover_media === 'string' ? this.resolve(now.cover_media) : null;
      if (was && clean.cover_media !== was && !options.keepCover) leaving.push(was);
    }
    // WP-10.65: a media backdrop's row goes with it when the page shows another backdrop (Undo
    // brings both back), as a replaced uploaded cover does.
    if ('backdrop' in clean) {
      const old = now.backdrop as Record<string, unknown> | undefined;
      const next = clean.backdrop as Record<string, unknown> | null;
      if (old && old.kind === 'media' && typeof old.value === 'string') {
        const was = this.resolve(old.value);
        if (!(next && next.kind === 'media' && next.value === was)) leaving.push(was);
      }
    }
    await this.writeProps(ctx, this.pageId, clean, now);
    for (const was of leaving) {
      const row = await this.store.row('collection_media', was);
      if (row && row.deleted_at == null) {
        await this.step(ctx, { op: 'delete', entity: 'collection_media', id: was }, [
          { op: 'create', entity: 'collection_media', id: was, fields: mediaFields(row) },
        ]);
      }
    }
  }

  /**
   * A cover uploaded from a file (WP-10.35): its collection_media row, bytes and upload queue
   * entry, then `cover_media` (one undo step; Undo deletes the row and brings the old cover back).
   */
  uploadCover(
    mediaId: string,
    file: { bytes: Uint8Array; mime: string; width: number | null; height: number | null },
  ): Promise<void> {
    return this.attachPageMedia(mediaId, file, { cover_media: mediaId });
  }

  /**
   * A picture for the page (WP-10.35 upload, WP-10.65 styled header or background): its
   * collection_media row, bytes and upload queue entry first, then the style `patch` that names
   * it, in one undo step (Undo deletes the row and brings the old style back). The row is written
   * before the props, so the page never names a row this browser does not hold.
   */
  async attachPageMedia(
    mediaId: string,
    file: PageMediaFile,
    patch: Record<string, unknown>,
    options?: StyleOptions,
  ): Promise<void> {
    // Hashed before the edit's database transaction, which an outside promise would end.
    const sha256 = file.sha256 ?? (await sha256Hex(file.bytes));
    const { bytes, mime, width, height } = file;
    return this.op(async (tx) => {
      await this.account.attachMedia(this.collectionId, mediaId, {
        bytes,
        mime,
        width,
        height,
        sha256,
      });
      const row = await this.store.row('collection_media', mediaId);
      this.running!.steps.push({
        forward: {
          op: 'create',
          entity: 'collection_media',
          id: mediaId,
          fields: mediaFields(row ?? {}),
        },
        inverse: [{ op: 'delete', entity: 'collection_media', id: mediaId }],
      });
      await tx.setStyle(patch, options);
    });
  }

  // -- blocks ---------------------------------------------------------------------------------

  private async liveBlock(id: string): Promise<Row | null> {
    const row = await this.store.row('page_blocks', this.resolve(id));
    if (!row || row.deleted_at != null || row.collection_id !== this.collectionId) return null;
    return row;
  }

  /** The ids in a container as stored now: the body, the tabs, a tab's blocks. */
  private async storedIds(parent: string | null, kind: string): Promise<string[]> {
    const tree = await this.storedTree();
    if (kind === 'tab') return tree.tabs.map((b) => b.id);
    if (parent === null) return tree.blocks.map((b) => b.id);
    return (tree.byId.get(parent)?.children ?? []).map((b) => b.id);
  }

  /**
   * The order an index in a container counts in: the order this edit left it in when it placed
   * or deleted blocks there already, else the view the UI passes, else the blocks as stored now.
   * Never the page the UI last drew: it lags this edit's own writes and those of an edit queued
   * before it. E1 (the user, 2026-11-29: "Can't paste notes without the whole thing borking"): a
   * paste placed its lines at index i, i+1, ... in one edit, each counted in a page without the
   * lines placed before it, so every line landed one old block further down, interleaved with
   * the list below the paste point.
   */
  private async siblingOrder(
    ctx: Ctx,
    parent: string | null,
    kind: string,
    shown?: readonly string[],
  ): Promise<string[]> {
    const placed = ctx.orders.get(containerKey(parent, kind));
    if (placed) return [...placed];
    if (shown) return this.visible(shown, '');
    return this.storedIds(parent, kind);
  }

  /** Where `at` puts a block in `order` (the container without it): its neighbour, else its index. */
  private indexIn(order: readonly string[], at: Position): number {
    const anchor = at.after ?? at.before;
    if (anchor) {
      const i = order.indexOf(this.resolve(anchor));
      if (i >= 0) return at.after !== undefined ? i + 1 : i;
    }
    return Math.max(0, Math.min(at.index ?? order.length, order.length));
  }

  /**
   * Where `at` puts `self` in a container: `order` is the container without `self`, `index` the
   * place there, `base` the container as counted (with `self` where it is). A view the UI passes
   * may still show a block deleted or moved to another container since it was drawn: it is left
   * out, and an index the view counted with it shifts to match, so it neither moves the place
   * nor gets a key in a container it is not in (review, 2026-11-29). `Ctx.orders` needs no such
   * check: an edit holds every table in one readwrite IndexedDB transaction (Store.transaction),
   * so no pull writes a row between its steps, and the overlay ends with the transaction.
   */
  private async placeIn(
    ctx: Ctx,
    parent: string | null,
    kind: string,
    self: string,
    at: Position,
    shown?: readonly string[],
  ): Promise<{ base: string[]; order: string[]; index: number }> {
    const placed = ctx.orders.get(containerKey(parent, kind));
    let base: string[];
    let index = at.index;
    if (placed) {
      base = [...placed];
    } else if (shown) {
      const here = new Set(await this.storedIds(parent, kind));
      const raw = this.visible(shown, '');
      if (index !== undefined) {
        const counted = raw.filter((x) => x !== self);
        index -= counted.slice(0, Math.max(0, index)).filter((x) => !here.has(x)).length;
      }
      base = raw.filter((x) => here.has(x) || x === self);
    } else {
      base = await this.storedIds(parent, kind);
    }
    const order = base.filter((x) => x !== self);
    return { base, order, index: this.indexIn(order, { ...at, index }) };
  }

  /**
   * Keys for the `n` new blocks at `index` of `final`: spread between their two neighbours when
   * those have keys in order (two reads, whatever the container's size), else the whole plan. A
   * paste places its blocks together this way, so its keys stay short (review, 2026-11-29: a
   * paste of thousands of lines planned the container once per line).
   */
  private async insertKeys(
    final: readonly string[],
    index: number,
    fresh: readonly string[],
  ): Promise<Map<string, string>> {
    const n = fresh.length;
    const lo = index > 0 ? await this.blockKey(final[index - 1]) : null;
    const hi = index + n < final.length ? await this.blockKey(final[index + n]) : null;
    const loOk = index === 0 || (lo !== null && KEY.test(lo));
    const hiOk = index + n === final.length || (hi !== null && KEY.test(hi));
    if (loOk && hiOk && (lo === null || hi === null || lo < hi)) {
      const keys = keysBetween(lo, hi, n);
      if (keys.every((k) => k.length <= MAX_KEY_LENGTH && KEY.test(k))) {
        return new Map(fresh.map((id, i) => [id, keys[i]]));
      }
    }
    return this.plan([...final], new Set(fresh), (x) => this.blockKey(x));
  }

  /** The order this edit leaves a container in, for its next index there. */
  private remember(ctx: Ctx, parent: string | null, kind: string, final: readonly string[]) {
    ctx.orders.set(containerKey(parent, kind), [...final]);
  }

  /** Blocks gone from their container in this edit (deleted, or moved out). */
  private forget(ctx: Ctx, ids: Iterable<string>) {
    const gone = new Set(ids);
    for (const [k, order] of ctx.orders)
      ctx.orders.set(
        k,
        order.filter((x) => !gone.has(x)),
      );
  }

  /** The container a block shows in as stored now (a block whose tab is gone: the body). */
  private async containerOf(id: string): Promise<string | null> {
    return (await this.storedTree()).byId.get(this.resolve(id))?.parent ?? null;
  }

  private async checkParent(kind: string, parent: string | null, self?: string): Promise<void> {
    if (parent === null) return;
    if (kind === 'tab' || parent === self) throw new PageEditError('wrong_parent');
    const row = await this.liveBlock(parent);
    if (!row || row.kind !== 'tab') throw new PageEditError('wrong_parent');
  }

  private async blockKey(id: string): Promise<string | null> {
    const row = await this.liveBlock(id);
    return row ? str(row.sort_key) : null;
  }

  /** The keys to write so the container shows `final`; every key that changes, in order. */
  private async plan(
    final: string[],
    moving: ReadonlySet<string>,
    keyOf: (id: string) => Promise<string | null>,
  ): Promise<Map<string, string>> {
    const slots: KeySlot[] = [];
    for (const id of final) {
      slots.push({ id, key: moving.has(id) ? null : await keyOf(id), moving: moving.has(id) });
    }
    const keys = assignKeys(slots);
    if (keys) return keys;
    // Tied keys (inserts counted against a stale page before 2026-11-29, two devices adding at
    // once) or keys out of order: the later blocks of each tie get new keys between their
    // neighbours, in the order shown (key, then id: a device's ids grow as it makes them), so
    // only they are written, in this edit's undo step (review, 2026-11-29). Only when that
    // cannot fit is the whole container renumbered.
    let lo: string | null = null;
    const untied = slots.map((slot) => {
      if (slot.moving || slot.key === null) return slot;
      if (lo !== null && slot.key <= lo) return { ...slot, moving: true };
      lo = slot.key;
      return slot;
    });
    const fewer = assignKeys(untied);
    if (fewer) return fewer;
    const even = spread(slots.length);
    const out = new Map<string, string>();
    slots.forEach((s, i) => {
      if (s.moving || s.key !== even[i]) out.set(s.id, even[i]);
    });
    return out;
  }

  /** Writes the sort keys of a container's blocks; `fieldsFor` adds a moved or new block's. */
  private async writeBlockKeys(
    ctx: Ctx,
    final: string[],
    keys: Map<string, string>,
    special: Map<string, (key: string) => Promise<void>>,
  ): Promise<void> {
    for (const id of final) {
      const key = keys.get(id);
      if (key === undefined) continue;
      const write = special.get(id);
      if (write) {
        await write(key);
        continue;
      }
      const row = await this.liveBlock(id);
      if (!row) continue;
      await this.step(
        ctx,
        { op: 'write', entity: 'page_blocks', id: row.id, fields: { sort_key: key } },
        [
          {
            op: 'write',
            entity: 'page_blocks',
            id: row.id,
            fields: { sort_key: row.sort_key ?? null },
          },
        ],
      );
    }
  }

  private visible(siblings: readonly string[], without: string): string[] {
    const seen = new Set<string>([without]);
    const out: string[] = [];
    for (const raw of siblings) {
      const id = this.resolve(raw);
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  private async create(
    ctx: Ctx,
    id: string,
    kind: BlockKind,
    parent: string | null,
    key: string | null,
    props: Record<string, unknown>,
  ): Promise<void> {
    if (bytes(props) > MAX_PROPS_BYTES) throw new PageEditError('too_large');
    await this.step(
      ctx,
      {
        op: 'create',
        id,
        fields: {
          collection_id: this.collectionId,
          parent_id: parent,
          kind,
          sort_key: key,
          block_props: props,
        },
      },
      [{ op: 'delete', id }],
    );
  }

  /**
   * A new block at `at.index` of the container's visible blocks (`visibleSiblings`, default: as
   * stored now; within a transaction, with the blocks it placed there before, see siblingOrder).
   * Tabs go among the tabs; other blocks in the body or a tab.
   */
  addBlock(
    kind: BlockKind,
    props: Record<string, unknown> = {},
    at: Position = {},
    visibleSiblings?: readonly string[],
    options?: AddOptions,
  ): Promise<string> {
    return this.op((tx) => tx.addBlock(kind, props, at, visibleSiblings, options));
  }

  /**
   * Several new blocks (not tabs) together at `at`, in their order, as one undo step: a paste.
   * Their keys are spread at once between their two neighbours (insertKeys), not planned once
   * per block. Returns their ids, in order.
   */
  addBlocks(blocks: readonly NewBlock[], at: Position = {}): Promise<string[]> {
    return this.op((tx) => tx.addBlocks(blocks, at));
  }

  private async doAddBlocks(ctx: Ctx, blocks: readonly NewBlock[], at: Position) {
    if (!blocks.length) return [];
    if (blocks.some((b) => !ADDABLE.has(b.kind) || b.kind === 'tab')) {
      throw new PageEditError('wrong_kind');
    }
    const parent = at.parent ? this.resolve(at.parent) : null;
    await this.checkParent('text', parent);
    const ids = blocks.map(() => this.newId());
    const { order, index } = await this.placeIn(ctx, parent, 'text', '', at);
    const final = [...order.slice(0, index), ...ids, ...order.slice(index)];
    this.remember(ctx, parent, 'text', final);
    const keys = await this.insertKeys(final, index, ids);
    const create = new Map(
      ids.map((id, n): [string, (key: string) => Promise<void>] => [
        id,
        (key) =>
          this.create(ctx, id, blocks[n].kind, parent, key, structuredClone(blocks[n].props ?? {})),
      ]),
    );
    await this.writeBlockKeys(ctx, final, keys, create);
    return ids;
  }

  private async doAddBlock(
    ctx: Ctx,
    kind: BlockKind,
    props: Record<string, unknown>,
    at: Position,
    visibleSiblings?: readonly string[],
    options: AddOptions = {},
  ): Promise<string> {
    if (!ADDABLE.has(kind)) throw new PageEditError('wrong_kind');
    const parent = at.parent ? this.resolve(at.parent) : null;
    await this.checkParent(kind, parent);
    // A computed id that was deleted stays a tombstone (rows are not restored): a new one then.
    const gone = options.id ? (await this.store.row('page_blocks', options.id))?.deleted_at : null;
    const id = options.id && gone == null ? options.id : this.newId();
    const { order, index } = await this.placeIn(ctx, parent, kind, id, at, visibleSiblings);
    const final = [...order.slice(0, index), id, ...order.slice(index)];
    this.remember(ctx, parent, kind, final);
    const keys = await this.insertKeys(final, index, [id]);
    const clean = structuredClone(props);
    await this.writeBlockKeys(
      ctx,
      final,
      keys,
      new Map([[id, (key: string) => this.create(ctx, id, kind, parent, key, clean)]]),
    );
    return id;
  }

  private async writeProps(
    ctx: Ctx,
    id: string,
    patch: Record<string, unknown>,
    current?: Record<string, unknown>,
  ): Promise<void> {
    const target = this.resolve(id);
    const now = current ?? propsObject((await this.store.row('page_blocks', target))?.block_props);
    const changed: Record<string, unknown> = {};
    const previous: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      const before = k in now ? now[k] : null;
      if (json(before) === json(v)) continue;
      changed[k] = v === null ? null : structuredClone(v);
      previous[k] = before === null ? null : structuredClone(before);
    }
    if (!Object.keys(changed).length) return;
    const merged: Record<string, unknown> = { ...now, ...changed };
    for (const [k, v] of Object.entries(changed)) if (v === null) delete merged[k];
    if (bytes(merged) > MAX_PROPS_BYTES) throw new PageEditError('too_large');
    await this.step(
      ctx,
      { op: 'write', entity: 'page_blocks', id: target, fields: { block_props: changed } },
      [{ op: 'write', entity: 'page_blocks', id: target, fields: { block_props: previous } }],
    );
  }

  /**
   * Writes only the props keys that change (a map write: null removes a key). With `coalesce`,
   * edits of the same keys of one block in quick succession make one undo step (typing). Not
   * for the page block (setStyle checks its values) or a board's nodes (writeBoard).
   */
  updateBlock(
    id: string,
    patch: Record<string, unknown>,
    options: { coalesce?: boolean } = {},
  ): Promise<void> {
    const tag = options.coalesce
      ? `${this.resolve(id)}:${Object.keys(patch).sort().join(',')}`
      : undefined;
    return this.op((tx) => tx.updateBlock(id, patch), tag);
  }

  private async doUpdateBlock(ctx: Ctx, id: string, patch: Record<string, unknown>) {
    const row = await this.liveBlock(id);
    if (!row) throw new PageEditError('not_found');
    if (row.kind === 'page' || row.kind === 'node') throw new PageEditError('wrong_kind');
    await this.writeProps(ctx, row.id, patch, propsObject(row.block_props));
  }

  /** Moves a block to `at` (a tab or the body) at the index of the visible siblings without it. */
  moveBlock(id: string, at: Position, visibleSiblings?: readonly string[]): Promise<void> {
    return this.op((tx) => tx.moveBlock(id, at, visibleSiblings));
  }

  private async doMoveBlock(
    ctx: Ctx,
    id: string,
    at: Position,
    visibleSiblings?: readonly string[],
  ): Promise<void> {
    const row = await this.liveBlock(id);
    if (!row) throw new PageEditError('not_found');
    const kind = String(row.kind);
    if (kind === 'page' || kind === 'node') throw new PageEditError('wrong_kind');
    const parent = at.parent ? this.resolve(at.parent) : null;
    await this.checkParent(kind, parent, row.id);
    const placed = await this.placeIn(ctx, parent, kind, row.id, at, visibleSiblings);
    const { order, index } = placed;
    const final = [...order.slice(0, index), row.id, ...order.slice(index)];
    const sameParent = (str(row.parent_id) ?? null) === parent;
    const before = placed.base;
    if (sameParent && before.length === final.length && before.every((x, i) => x === final[i])) {
      return;
    }
    this.forget(ctx, [row.id]);
    this.remember(ctx, parent, kind, final);
    const keys = await this.plan(final, new Set([row.id]), (x) => this.blockKey(x));
    await this.writeBlockKeys(
      ctx,
      final,
      keys,
      new Map([
        [
          row.id,
          (key: string) =>
            this.step(
              ctx,
              {
                op: 'write',
                entity: 'page_blocks',
                id: row.id,
                fields: { parent_id: parent, sort_key: key },
              },
              [
                {
                  op: 'write',
                  entity: 'page_blocks',
                  id: row.id,
                  fields: { parent_id: row.parent_id ?? null, sort_key: row.sort_key ?? null },
                },
              ],
            ),
        ],
      ]),
    );
  }

  /** The page's blocks as stored now, not as the page last showed them (it may lag a write). */
  private async storedTree(): Promise<BlockTree> {
    return blockTree(this.collectionId, await this.store.rows('page_blocks'));
  }

  /** The block and what it holds in `tree`, deepest first, the block last. */
  private descendants(tree: BlockTree, id: string): string[] {
    const block = tree.byId.get(id);
    const out: string[] = [];
    const walk = (b: Block) => {
      for (const child of b.children) walk(child);
      out.push(b.id);
    };
    if (block) walk(block);
    else out.push(id);
    return out;
  }

  /**
   * Tombstones the block and the blocks inside it (a tab's blocks, a board's nodes), as stored
   * now. With `keepChildren` (a tab only), the tab's blocks move to the end of the body first, in
   * their order, in the same transaction: one undo step puts the tab back with them inside. The
   * items of a deleted row go back to "Everything else" without a write; undo puts them back.
   */
  deleteBlock(id: string, options: DeleteOptions = {}): Promise<void> {
    return this.op((tx) => tx.deleteBlock(id, options));
  }

  private async doDeleteBlock(ctx: Ctx, id: string, options: DeleteOptions = {}): Promise<void> {
    const target = this.resolve(id);
    if (target === this.pageId) throw new PageEditError('wrong_kind');
    const block = await this.liveBlock(target);
    if (!block) throw new PageEditError('not_found');
    let tree = await this.storedTree();
    if (options.keepChildren) {
      if (block.kind !== 'tab') throw new PageEditError('wrong_kind');
      const children = (tree.byId.get(target)?.children ?? []).map((b) => b.id);
      const body = tree.blocks.map((b) => b.id);
      for (const child of children) {
        await this.doMoveBlock(ctx, child, { parent: null, index: body.length }, body);
        body.push(child);
      }
      if (children.length) tree = await this.storedTree();
    }
    const places = (await this.store.rows('collection_places'))
      .filter((p) => p.deleted_at == null && p.collection_id === this.collectionId)
      .sort(
        (a, b) =>
          compareKeys(String(a.sort_key ?? ''), String(b.sort_key ?? '')) ||
          compareKeys(a.id, b.id),
      );
    const gone = this.descendants(tree, target);
    this.forget(ctx, gone);
    const deleted = new Set<string>();
    for (const blockId of gone) {
      const row = await this.liveBlock(blockId);
      if (!row) continue;
      // Its siblings now (those deleted before it in this edit are gone): its undo puts it back
      // between them, whatever keys tie (round 2 review, 2026-11-29: lines on one key came back
      // reversed, the last deleted brought back first under the lowest new id).
      const block = tree.byId.get(blockId);
      const list = block ? siblingsIn(tree, block).filter((b) => !deleted.has(b.id)) : [];
      const i = list.findIndex((b) => b.id === blockId);
      deleted.add(blockId);
      const inverse: Op[] = [
        {
          op: 'create',
          id: row.id,
          fields: {
            collection_id: this.collectionId,
            parent_id: row.parent_id ?? null,
            kind: row.kind,
            sort_key: row.sort_key ?? null,
            block_props: propsObject(row.block_props),
          },
          ...(i >= 0 && block?.kind !== 'node'
            ? { at: { after: list[i - 1]?.id ?? null, before: list[i + 1]?.id ?? null } }
            : {}),
        },
      ];
      if (row.kind === 'row') {
        for (const p of places) {
          if (p.block_id !== row.id) continue;
          inverse.push({
            op: 'write',
            entity: 'collection_places',
            id: p.id,
            fields: { block_id: row.id, sort_key: p.sort_key ?? null },
          });
        }
      }
      await this.step(ctx, { op: 'delete', id: row.id }, inverse);
    }
  }

  /** A copy of the block right after it, with copies of what it holds. Returns the copy's id. */
  duplicateBlock(id: string): Promise<string> {
    return this.op((tx) => tx.duplicateBlock(id));
  }

  private async doDuplicateBlock(ctx: Ctx, id: string): Promise<string> {
    const source = this.getPage().byId.get(this.resolve(id));
    if (!source) throw new PageEditError('not_found');
    if (source.kind === 'node') throw new PageEditError('wrong_kind');
    const copy = this.newId();
    const order = this.visible(await this.siblingOrder(ctx, source.parent, source.kind), copy);
    const index = order.indexOf(source.id) + 1;
    const final = [...order.slice(0, index), copy, ...order.slice(index)];
    this.remember(ctx, source.parent, source.kind, final);
    const keys = await this.plan(final, new Set([copy]), (x) => this.blockKey(x));
    const props = structuredClone(source.props);
    await this.writeBlockKeys(
      ctx,
      final,
      keys,
      new Map([
        [copy, (key: string) => this.create(ctx, copy, source.kind, source.parent, key, props)],
      ]),
    );
    const copyChildren = async (from: Block, to: string) => {
      for (const child of from.children) {
        const el = child.kind === 'node' ? nodeElement(child) : null;
        const childId = el ? nodeId(to, el.id) : this.newId();
        await this.create(ctx, childId, child.kind, to, child.key, structuredClone(child.props));
        await copyChildren(child, childId);
      }
    };
    await copyChildren(source, copy);
    return copy;
  }

  // -- items ----------------------------------------------------------------------------------

  /** An item's key in a container now, from its stored place (fresh), else from the page. */
  private async placeKey(itemId: string, block: string | null): Promise<string | null> {
    const row = await this.store.row('collection_places', placeId(this.collectionId, itemId));
    if (row && row.deleted_at == null && row.item_id != null) {
      const blockId = str(row.block_id);
      const key = str(row.sort_key);
      return (blockId === null ? null : this.resolve(blockId)) === block ? key : null;
    }
    const page = this.getPage();
    return (page.rowOf.get(itemId) ?? null) === block ? (page.keyOf.get(itemId) ?? null) : null;
  }

  private async writePlace(
    ctx: Ctx,
    itemId: string,
    block: string | null,
    key: string,
  ): Promise<void> {
    const id = placeId(this.collectionId, itemId);
    const row = await this.store.row('collection_places', id);
    const known = row != null && row.item_id != null;
    if (known && (str(row.block_id) ?? null) === block && row.sort_key === key) return;
    const fields: Record<string, unknown> = known
      ? { block_id: block, sort_key: key }
      : { collection_id: this.collectionId, item_id: itemId, block_id: block, sort_key: key };
    await this.step(ctx, { op: 'write', entity: 'collection_places', id, fields }, [
      {
        op: 'write',
        entity: 'collection_places',
        id,
        fields: known
          ? { block_id: row.block_id ?? null, sort_key: row.sort_key ?? null }
          : { block_id: null, sort_key: null },
      },
    ]);
  }

  /**
   * Moves items (a selection, in the order given) into a row, or to "Everything else" (null), at
   * `to.index` of `visibleOrder` without them: the target's items exactly as the user sees them.
   * Items the user passes over without a key get one; ties and long keys renumber the target.
   */
  moveItems(
    itemIds: readonly string[],
    to: { block: string | null; index: number },
    visibleOrder: readonly string[],
  ): Promise<void> {
    return this.op((tx) => tx.moveItems(itemIds, to, visibleOrder));
  }

  private async doMoveItems(
    ctx: Ctx,
    itemIds: readonly string[],
    to: { block: string | null; index: number },
    visibleOrder: readonly string[],
    /** false: the items need not be on the page yet (placeItems: a page this edit made). */
    shownOnly = true,
  ): Promise<void> {
    const block = to.block ? this.resolve(to.block) : null;
    if (block !== null) {
      const row = await this.liveBlock(block);
      if (!row || row.kind !== 'row') throw new PageEditError('not_a_row');
    }
    const members = this.getPage().rowOf;
    const moved = [...new Set(itemIds)].filter((x) => !shownOnly || members.has(x));
    if (!moved.length) return;
    const movedSet = new Set(moved);
    const seen = new Set<string>();
    const order = visibleOrder.filter((x) => {
      if (seen.has(x) || movedSet.has(x) || !members.has(x)) return false;
      seen.add(x);
      return true;
    });
    const index = Math.max(0, Math.min(to.index, order.length));
    const final = [...order.slice(0, index), ...moved, ...order.slice(index)];
    const keys = await this.plan(final, movedSet, (x) => this.placeKey(x, block));
    for (const itemId of final) {
      const key = keys.get(itemId);
      if (key !== undefined) await this.writePlace(ctx, itemId, block, key);
    }
  }

  /**
   * Features items on `pageId` (this page or an ancestor) as links (ADR-0018 §5): their place there
   * gets `featured: true`; no membership is written. With a row of this page, they go after the
   * row's last item. One undo step.
   */
  featureItems(
    pageId: string,
    itemIds: readonly string[],
    blockId: string | null = null,
  ): Promise<void> {
    return this.op((tx) => tx.featureItems(pageId, itemIds, blockId));
  }

  /** "Remove from page": the links' places get `featured: null`; memberships stay. One undo step. */
  unfeatureItems(pageId: string, itemIds: readonly string[]): Promise<void> {
    return this.op((tx) => tx.unfeatureItems(pageId, itemIds));
  }

  private async doFeatureItems(
    ctx: Ctx,
    pageId: string,
    itemIds: readonly string[],
    blockId: string | null,
  ): Promise<void> {
    const ids = [...new Set(itemIds)];
    let block: string | null = null;
    let keys: string[] = [];
    if (blockId !== null && pageId === this.collectionId) {
      block = this.resolve(blockId);
      const row = await this.liveBlock(block);
      if (!row || row.kind !== 'row') throw new PageEditError('not_a_row');
      const page = this.getPage();
      const last = (page.rows.get(block) ?? []).at(-1);
      keys = sequence(last ? (page.keyOf.get(last.id) ?? null) : null, ids.length);
    }
    for (let i = 0; i < ids.length; i++) {
      const itemId = ids[i];
      const id = placeId(pageId, itemId);
      const row = await this.store.row('collection_places', id);
      const known = row != null && row.item_id != null;
      if (known && row.featured === true && block === null) continue;
      const place = block === null ? {} : { block_id: block, sort_key: keys[i] };
      const fields: Record<string, unknown> = known
        ? { featured: true, ...place }
        : {
            collection_id: pageId,
            item_id: itemId,
            featured: true,
            block_id: null,
            sort_key: null,
            ...place,
          };
      const inverse: Record<string, unknown> = known
        ? {
            featured: row.featured ?? null,
            ...(block === null
              ? {}
              : { block_id: row.block_id ?? null, sort_key: row.sort_key ?? null }),
          }
        : { featured: null, block_id: null, sort_key: null };
      await this.step(ctx, { op: 'write', entity: 'collection_places', id, fields }, [
        { op: 'write', entity: 'collection_places', id, fields: inverse },
      ]);
    }
  }

  private async doUnfeatureItems(
    ctx: Ctx,
    pageId: string,
    itemIds: readonly string[],
  ): Promise<void> {
    for (const itemId of new Set(itemIds)) {
      const id = placeId(pageId, itemId);
      const row = await this.store.row('collection_places', id);
      if (!row || row.item_id == null || row.featured !== true) continue;
      await this.step(
        ctx,
        { op: 'write', entity: 'collection_places', id, fields: { featured: null } },
        [{ op: 'write', entity: 'collection_places', id, fields: { featured: true } }],
      );
    }
  }

  /** A new row at `at` holding the items, in the order given; one undo step. */
  createRowWith(
    itemIds: readonly string[],
    at: Position = {},
    props: Record<string, unknown> = {},
  ): Promise<string> {
    return this.op((tx) => tx.createRowWith(itemIds, at, props));
  }

  // -- text -----------------------------------------------------------------------------------

  /**
   * Enter inside a text block: it keeps `before`, a new block after it gets `after`. A bullet,
   * numbered or to-do item continues its list (a new to-do is unchecked); other styles start body
   * text. Returns the new block's id.
   */
  splitText(id: string, before: unknown, after: unknown): Promise<string> {
    return this.op((tx) => tx.splitText(id, before, after));
  }

  private async doSplitText(ctx: Ctx, id: string, before: unknown, after: unknown) {
    const row = await this.liveBlock(id);
    if (!row || row.kind !== 'text') throw new PageEditError('not_found');
    const props = propsObject(row.block_props);
    await this.writeProps(ctx, row.id, { doc: before }, props);
    const next: Record<string, unknown> = {};
    if (LIST_STYLES.has(props.style)) next.style = props.style;
    // A nested list item's next item nests as deep (E2, 2026-11-29).
    if (LIST_STYLES.has(props.style) && typeof props.indent === 'number' && props.indent > 0) {
      next.indent = props.indent;
    }
    if (props.style === 'todo') next.checked = false;
    next.doc = after;
    const parent = await this.containerOf(row.id);
    return ctx.tx.addBlock('text', next, { parent, after: row.id });
  }

  /**
   * Backspace at the start of a text block: a nested list item, empty or not, moves out a level
   * first, as in Notion and Google Docs (round 2, 2026-11-29: an empty one was deleted instead);
   * then an empty block goes and the caret goes to the end of the text block before it (E3, the
   * user, 2026-11-29: "hitting enter caused a bunch of blank space that I had to delete each row
   * one by one": an empty list item took two presses, one to leave the list and one to go); a
   * styled block becomes body text; body text joins the text block before it. Returns where the
   * caret goes, or null when nothing changed (also for an empty block after one that is not text:
   * the UI deletes it and puts the caret in the text above).
   */
  mergeText(id: string): Promise<{ into: string; offset: number } | null> {
    return this.op((tx) => tx.mergeText(id));
  }

  private async doMergeText(ctx: Ctx, id: string) {
    const row = await this.liveBlock(id);
    if (!row || row.kind !== 'text') return null;
    const props = propsObject(row.block_props);
    const parent = await this.containerOf(row.id);
    const siblings = await this.siblingOrder(ctx, parent, 'text');
    const index = siblings.indexOf(row.id);
    const indent = typeof props.indent === 'number' ? props.indent : 0;
    if (LIST_STYLES.has(props.style) && indent > 0) {
      await this.writeProps(ctx, row.id, { indent: indent > 1 ? indent - 1 : null }, props);
      return { into: row.id, offset: 0 };
    }
    const previous = index > 0 ? await this.liveBlock(siblings[index - 1]) : null;
    if (docLength(props.doc) === 0 && previous) {
      if (previous.kind !== 'text') return null;
      await ctx.tx.deleteBlock(row.id);
      return { into: previous.id, offset: docLength(propsObject(previous.block_props).doc) };
    }
    if (props.style !== undefined && props.style !== 'body') {
      await this.writeProps(ctx, row.id, { style: null, checked: null, indent: null }, props);
      return { into: row.id, offset: 0 };
    }
    if (!previous || previous.kind !== 'text') return null;
    const prevProps = propsObject(previous.block_props);
    const offset = docLength(prevProps.doc);
    await this.writeProps(ctx, previous.id, { doc: joinDocs(prevProps.doc, props.doc) }, prevProps);
    await ctx.tx.deleteBlock(row.id);
    return { into: previous.id, offset };
  }

  // -- boards ---------------------------------------------------------------------------------

  /**
   * Saves where a board was last looked at (`block_props.view`; null clears it). Not a page edit:
   * it is off the undo stack and leaves redo alone. A view that is not whole (a coordinate that
   * is not a finite number, a zoom of 0 or less) or the same view again writes nothing.
   */
  setBoardView(boardId: string, view: BoardViewProps | null): Promise<void> {
    return this.enqueue(() =>
      this.store.transaction(async () => {
        const row = await this.liveBlock(boardId);
        if (!row) throw new PageEditError('not_found');
        if (row.kind !== 'board') throw new PageEditError('wrong_kind');
        const next = view === null ? null : wholeView(view);
        if (next === undefined) return;
        const props = propsObject(row.block_props);
        if (json(props.view ?? null) === json(next)) return;
        await this.account.write('page_blocks', row.id, { block_props: { view: next } });
      }),
    );
  }

  /**
   * Writes a board's changed elements as its nodes (board.ts). Not on the page's undo stack: the
   * board has Excalidraw's own. The nodes are read fresh, so a scene written twice writes once.
   */
  writeBoard(boardId: string, elements: readonly BoardElement[]): Promise<SceneWrites> {
    return this.enqueue(() =>
      this.store.transaction(async () => {
        const board = this.resolve(boardId);
        const row = await this.liveBlock(board);
        if (!row || row.kind !== 'board') throw new PageEditError('not_found');
        await this.ensurePageRow(this.options.seed?.() ?? null);
        const rows = await this.store.rows('page_blocks');
        const nodes = rows
          .filter((r) => r.deleted_at == null && r.parent_id === board && r.kind === 'node')
          .map((r) => ({ id: r.id, key: str(r.sort_key), props: propsObject(r.block_props) }));
        // Any tombstone, whatever it held: a write to one would never show again.
        const tombstones = new Set(rows.filter((r) => r.deleted_at != null).map((r) => r.id));
        const out = sceneToWrites(nodes, elements, {
          collectionId: this.collectionId,
          boardId: board,
          tombstones,
        });
        for (const w of out.writes) {
          if (w.op === 'write') {
            await this.account.write('page_blocks', w.id, w.fields);
            continue;
          }
          // A node the server does not have (its create was refused and is paused, nothing else
          // pending would create it): the create fields go first, so the delete finds its row.
          // One the server applied but this browser has not pulled gets none: another browser
          // may have deleted it since, and a create then would be refused (target_deleted).
          if (await this.createRefused(w.id)) {
            await this.account.write(
              'page_blocks',
              w.id,
              nodeCreateFields({ collectionId: this.collectionId, boardId: board }),
            );
          }
          await this.account.delete('page_blocks', w.id);
        }
        return out;
      }),
    );
  }
}

/** The page props the old local style gives; invalid values are left out. */
export function seedProps(seed: PageSeed | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!seed) return out;
  const cover = seed.cover ? styleValue('cover', seed.cover) : undefined;
  if (typeof cover === 'string') out.cover = cover;
  const accent = seed.accent ? styleValue('accent', seed.accent) : undefined;
  if (typeof accent === 'string') out.accent = accent;
  if ((ROW_LAYOUTS as readonly unknown[]).includes(seed.view)) out.rest_layout = seed.view;
  if (typeof seed.density === 'number' && Number.isInteger(seed.density)) {
    if (seed.density >= 0 && seed.density < ROW_SIZES) out.rest_size = seed.density;
  }
  return out;
}

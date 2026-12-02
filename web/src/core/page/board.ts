// Whiteboard sync (WP-10.16, ADR-0013 §3; the user, 2026-11-07: "whiteboards" as Craft has them,
// on Excalidraw). Each Excalidraw element is one `node` block under its board, its JSON in
// `block_props.el`, so two browsers that edit different elements both win. These helpers know the
// element's sync fields only (id, version, versionNonce, index, isDeleted, customData.item) and
// nothing of Excalidraw itself: scene to node writes (only elements whose version changed), nodes
// to scene elements, and remote nodes merged into the local scene without losing local work.
//
// A node's tombstone is for good (02 §2: only delete and restore change `deleted_at`, and blocks
// are not restored), so an element brought back after a delete (Excalidraw's undo) gets a node of
// the next generation, `nodeId(board, el.id, n)`; the element id inside `el` maps it back.
import { newer as newerVersion } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { uuidV5 } from '@saver/extension/sync/tags';
import { jsonbBytes } from './jsonb';

/** The sync fields of an Excalidraw element; everything else is kept as it is. */
export interface BoardElement {
  id: string;
  type: string;
  version: number;
  versionNonce?: number;
  /** Excalidraw's fractional z-index; its digits are those of our sort keys. */
  index?: string | null;
  isDeleted?: boolean;
  customData?: Record<string, unknown> | null;
  fileId?: string | null;
  points?: unknown;
  pressures?: unknown;
  [key: string]: unknown;
}

/** A node as the page model gives it (model.ts Block) or as any `page_blocks` row. */
export interface BoardNode {
  id: string;
  key?: string | null;
  props?: Record<string, unknown>;
  row?: Row;
}

/** A tombstoned row (a raw `page_blocks` row passed with its deleted ones). */
const tombstoned = (node: BoardNode) => node.row != null && node.row.deleted_at != null;

export type NodeWrite =
  { op: 'write'; id: string; fields: Record<string, unknown> } | { op: 'delete'; id: string };

export interface SceneWrites {
  writes: NodeWrite[];
  /** Elements too large to store even after thinning their points; they stay local. */
  skipped: string[];
}

/**
 * `block_props` is at most 64 KiB of its jsonb text (0024); an element, measured the same way
 * (jsonb.ts), leaves room for the key and the merge.
 */
export const MAX_ELEMENT_BYTES = 60_000;
const SORT_KEY = /^[0-9A-Za-z]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The node of an element on a board: uuidv5 with the board as namespace, so a write repeats.
 * Generation n > 0 is the node it gets after its earlier nodes were tombstoned.
 */
export function nodeId(boardId: string, elementId: string, generation = 0): string {
  return uuidV5(boardId.toLowerCase(), generation > 0 ? `${elementId}:${generation}` : elementId);
}

/** The first generation's node id that is not a tombstone (`taken`). */
export function freshNodeId(
  boardId: string,
  elementId: string,
  taken: (id: string) => boolean,
): string {
  for (let generation = 0; ; generation += 1) {
    const id = nodeId(boardId, elementId, generation);
    if (!taken(id)) return id;
  }
}

/** The element a node holds, when it is one. */
export function nodeElement(node: BoardNode): BoardElement | null {
  const el = (node.props ?? (node.row?.block_props as Record<string, unknown> | undefined))?.el;
  if (!el || typeof el !== 'object' || Array.isArray(el)) return null;
  const e = el as BoardElement;
  if (typeof e.id !== 'string' || !e.id || typeof e.type !== 'string') return null;
  if (typeof e.version !== 'number' || !Number.isFinite(e.version)) return null;
  return e;
}

function nodeKey(node: BoardNode): string | null {
  const key = node.key !== undefined ? node.key : (node.row?.sort_key as string | null | undefined);
  return typeof key === 'string' && key ? key : null;
}

function elementKey(el: BoardElement): string | null {
  return typeof el.index === 'string' && SORT_KEY.test(el.index) ? el.index : null;
}

/** True when `a` should replace `b` (Excalidraw's rule: higher version, else lower nonce). */
function newer(a: BoardElement, b: BoardElement): boolean {
  if (a.version !== b.version) return a.version > b.version;
  return (a.versionNonce ?? 0) < (b.versionNonce ?? 0);
}

/** The version of the node's last `el` write, when the node is a stored row. */
function elVersion(node: BoardNode): string | null {
  const fv = node.row?.field_versions as Record<string, unknown> | undefined;
  const v = fv?.['block_props.el'] ?? fv?.block_props;
  return typeof v === 'string' ? v : null;
}

/**
 * True when node `a`'s element should replace node `b`'s (two live nodes of one element): the
 * later write (the server's last-writer-wins order), else Excalidraw's rule.
 */
function newerNode(a: BoardNode, ea: BoardElement, b: BoardNode, eb: BoardElement): boolean {
  const va = elVersion(a);
  const vb = elVersion(b);
  if (va !== null && vb !== null && va !== vb) return newerVersion(va, vb);
  return newer(ea, eb);
}

const same = (a: BoardElement, b: BoardElement) =>
  a.version === b.version && (a.versionNonce ?? 0) === (b.versionNonce ?? 0);

/** The board's elements by z-order (sort key, then index, then id), one per element id. */
export function nodesToElements(nodes: readonly BoardNode[]): BoardElement[] {
  const best = new Map<string, { el: BoardElement; key: string; node: BoardNode }>();
  for (const node of nodes) {
    if (tombstoned(node)) continue;
    const el = nodeElement(node);
    if (!el) continue;
    const have = best.get(el.id);
    if (!have || newerNode(node, el, have.node, have.el))
      best.set(el.id, { el, key: nodeKey(node) ?? elementKey(el) ?? '', node });
  }
  return [...best.values()]
    .filter((x) => !x.el.isDeleted)
    .sort((a, b) => cmp(a.key, b.key) || cmp(a.el.id, b.el.id))
    .map((x) => x.el);
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const round = (n: unknown) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);

/**
 * The element as stored: unchanged when it fits, else with its points rounded and then thinned
 * (every k-th point and the last one), or null when even that does not fit.
 */
export function storableElement(el: BoardElement): BoardElement | null {
  const size = (e: BoardElement) => jsonbBytes(e);
  if (size(el) <= MAX_ELEMENT_BYTES) return el;
  if (!Array.isArray(el.points)) return null;
  const points = el.points as unknown[];
  const pressures = Array.isArray(el.pressures) ? (el.pressures as unknown[]) : null;
  const rounded: BoardElement = {
    ...el,
    points: points.map((p) => (Array.isArray(p) ? p.map(round) : p)),
    ...(pressures ? { pressures: pressures.map(round) } : {}),
  };
  const roundedSize = size(rounded);
  if (roundedSize <= MAX_ELEMENT_BYTES) return rounded;
  // Keeping every k-th point makes it about k times smaller, never more: a step under the ratio
  // of its size to the limit cannot fit, so the search starts there (a long stroke is measured a
  // few times, not once per step).
  const first = Math.max(2, Math.floor(roundedSize / MAX_ELEMENT_BYTES));
  for (let step = first; step <= points.length; step += 1) {
    const keep = (_: unknown, i: number, all: unknown[]) => i % step === 0 || i === all.length - 1;
    const thinned: BoardElement = {
      ...rounded,
      points: (rounded.points as unknown[]).filter(keep),
      ...(pressures ? { pressures: (rounded.pressures as unknown[]).filter(keep) } : {}),
    };
    if (size(thinned) <= MAX_ELEMENT_BYTES) return thinned;
  }
  return null;
}

/** The fields a node is created with, but its sort key and element. */
export function nodeCreateFields(ctx: { collectionId: string; boardId: string }) {
  return { collection_id: ctx.collectionId, parent_id: ctx.boardId, kind: 'node' as const };
}

/**
 * The writes that bring a board's nodes to the scene: a new element creates its node (the next
 * generation when `tombstones` has the earlier ones), an element whose version changed rewrites
 * `el` (and the sort key when its z-index moved), a deleted element tombstones every node it has.
 * Unchanged elements write nothing.
 */
export function sceneToWrites(
  previousNodes: readonly BoardNode[],
  elements: readonly BoardElement[],
  ctx: { collectionId: string; boardId: string; tombstones?: ReadonlySet<string> },
): SceneWrites {
  const known = new Map<string, { node: BoardNode; el: BoardElement; all: string[] }>();
  for (const node of previousNodes) {
    if (tombstoned(node)) continue;
    const el = nodeElement(node);
    if (!el) continue;
    const have = known.get(el.id);
    if (!have) known.set(el.id, { node, el, all: [node.id] });
    else {
      have.all.push(node.id);
      if (newerNode(node, el, have.node, have.el)) Object.assign(have, { node, el });
    }
  }
  const latest = new Map<string, BoardElement>();
  for (const el of elements) if (el && typeof el.id === 'string' && el.id) latest.set(el.id, el);

  const writes: NodeWrite[] = [];
  const skipped: string[] = [];
  for (const el of latest.values()) {
    const have = known.get(el.id);
    if (el.isDeleted) {
      for (const id of have?.all ?? []) writes.push({ op: 'delete', id });
      continue;
    }
    if (have && same(el, have.el)) continue;
    const stored = storableElement(el);
    if (!stored) {
      skipped.push(el.id);
      continue;
    }
    const key = elementKey(el);
    // Every write carries the create fields (they must match, so they change nothing on a row
    // the server has): a node whose create was refused (invalid, paused) is created by its next
    // write instead of every later write being refused too.
    writes.push({
      op: 'write',
      id: have
        ? have.node.id
        : freshNodeId(ctx.boardId, el.id, (id) => ctx.tombstones?.has(id) ?? false),
      fields: {
        ...nodeCreateFields(ctx),
        sort_key: key,
        block_props: { el: stored },
      },
    });
  }
  return { writes, skipped };
}

export interface MergedScene {
  elements: BoardElement[];
  /** False when the remote nodes changed nothing in the local scene. */
  changed: boolean;
}

/**
 * Remote nodes merged into the local scene. The nodes are the stored rows: the server's
 * last-writer-wins result (by HLC) with this browser's pending writes on top. An element both
 * have: when the local copy is the one `previousNodes` (what the scene was last built from or
 * merged with) held, nothing changed it here since, so the stored copy wins whatever its
 * Excalidraw version (another browser's later write; review 2026-11-07). A local copy that moved
 * on since keeps Excalidraw's rule (the higher version, then the lower nonce), unless `unwritten`
 * says it has no edit waiting to be written: then its write is stored, and a stored copy that
 * changed since `previousNodes` is the newer one (the server or this browser's store already
 * merged the two), while the same old copy again is only the page not rebuilt yet. A remote-only
 * element is added. A local-only element is kept, unless `previousNodes` had it and it has no
 * unwritten edit (without `unwritten`: unless `previousNodes` had it): then another browser
 * deleted it. Local deleted elements stay deleted. `ownCopy` says a stored copy is one this
 * browser wrote itself before its last write: a page rebuilt from a snapshot taken between two
 * of its writes brings it back, and it is older than the local copy, never another browser's.
 */
export function mergeRemote(
  localElements: readonly BoardElement[],
  remoteNodes: readonly BoardNode[],
  previousNodes?: readonly BoardNode[],
  unwritten?: ReadonlySet<string>,
  ownCopy?: (el: BoardElement) => boolean,
): MergedScene {
  const remote = new Map(nodesToElements(remoteNodes).map((el) => [el.id, el]));
  const held = new Map<string, BoardElement[]>();
  for (const node of previousNodes ?? []) {
    if (tombstoned(node)) continue;
    const el = nodeElement(node);
    if (el) held.set(el.id, [...(held.get(el.id) ?? []), el]);
  }
  const before = new Set(held.keys());
  const wasHeld = (e: BoardElement) => (held.get(e.id) ?? []).some((h) => same(h, e));
  const written = (e: BoardElement) => unwritten !== undefined && !unwritten.has(e.id);
  let changed = false;
  const seen = new Set<string>();
  const out: BoardElement[] = [];
  for (const local of localElements) {
    seen.add(local.id);
    const r = remote.get(local.id);
    if (r) {
      const take = same(r, local)
        ? false
        : wasHeld(local) || (written(local) && !wasHeld(r) && !ownCopy?.(r)) || newer(r, local);
      out.push(take ? r : local);
      if (take) changed = true;
    } else if (
      before.has(local.id) &&
      !local.isDeleted &&
      (unwritten === undefined || written(local))
    ) {
      changed = true;
    } else {
      out.push(local);
    }
  }
  for (const r of remote.values()) {
    if (!seen.has(r.id)) {
      out.push(r);
      changed = true;
    }
  }
  if (changed && out.every((el) => typeof el.index === 'string')) {
    out.sort((a, b) => cmp(a.index as string, b.index as string) || cmp(a.id, b.id));
  }
  return { elements: out, changed };
}

/** The library item an element shows (`customData.item`), when it names one. */
export function elementItem(el: BoardElement): string | null {
  const item = el.customData?.item;
  return typeof item === 'string' && UUID.test(item) ? item.toLowerCase() : null;
}

/** The file id of a library item's image on every board, so every browser draws the same file. */
export function itemFileId(itemId: string): string {
  return `item-${itemId.toLowerCase()}`;
}

export interface BoardFile {
  id: string;
  dataURL: string;
  mimeType: string;
  created: number;
}

/**
 * The image files the scene needs and the board does not hold yet, drawn from the display cache
 * through `lookup` (null while an image is not cached: the element shows its placeholder).
 */
export function itemFiles(
  elements: readonly BoardElement[],
  have: ReadonlySet<string>,
  lookup: (itemId: string) => { dataURL: string; mimeType: string } | null,
  now = Date.now(),
): BoardFile[] {
  const out: BoardFile[] = [];
  const done = new Set(have);
  for (const el of elements) {
    if (el.type !== 'image' || el.isDeleted || typeof el.fileId !== 'string') continue;
    const item = elementItem(el);
    if (!item || done.has(el.fileId)) continue;
    const file = lookup(item);
    if (!file) continue;
    done.add(el.fileId);
    out.push({ id: el.fileId, dataURL: file.dataURL, mimeType: file.mimeType, created: now });
  }
  return out;
}

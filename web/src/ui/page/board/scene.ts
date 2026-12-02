// What sits between a whiteboard's Excalidraw scene and the page (WP-10.16, ADR-0013 §3; the user,
// 2026-11-07: whiteboards "as Craft has them", on Excalidraw). Nothing here loads Excalidraw, so
// the board block stays small until a board is on screen, and this part is tested on its own:
// - BoardSync: the live scene goes to the page editor a moment after it changes (at most every
//   300 ms) and at once when the pointer lifts, only when an element's version moved; a write
//   that fails is tried again a few times, further apart; an element too large to store is said
//   once; nodes from another browser merge in without clobbering a local edit (an element undone
//   back while its delete was being written stays), and wait while the user drags or types
//   (core/page/board.ts does the per-element work);
// - library items as image elements linked to the item (`customData.item`), drawn from the
//   display cache under one file id per item;
// - pasted or dropped images and files are refused: the web library uploads nothing;
// - screen points to scene points, the item under a point, and the board's saved view.
import {
  elementItem,
  itemFileId,
  mergeRemote,
  nodeElement,
  nodesToElements,
  type BoardElement,
  type BoardNode,
} from '@/core/page/board';

/** The long side of an item dropped on a board, in scene pixels. */
export const ITEM_SIZE = 240;
/** The shape of an item's card when it has no picture (files.ts draws it). */
export const CARD_ASPECT = 1.6;
/** How long the scene may change before it is written. */
export const WRITE_EVERY_MS = 300;
/** How long after a failed write it is tried again, one try per entry; then the next change. */
export const RETRY_MS = [1000, 2000, 4000, 8000, 16000] as const;
const GAP = 28;
const ZOOM = { min: 0.1, max: 30 } as const;

// -- sync ---------------------------------------------------------------------------------------

export interface BoardSyncOptions {
  /**
   * Writes the whole scene, deleted elements included (PageEditor.writeBoard through `run`); it
   * rejects when the write failed, and may name the elements too large to store (`skipped`).
   */
  write(elements: readonly BoardElement[]): Promise<{ skipped?: readonly string[] } | unknown>;
  /** Shows elements merged from another browser (Excalidraw's updateScene, outside its history). */
  apply(elements: BoardElement[]): void;
  /** Elements newly too large to store: they stay on screen but are not saved. */
  onSkipped?(elementIds: string[]): void;
  throttleMs?: number;
}

/** An element's copy: its version, nonce and whether it is deleted. */
/** How many older copies of one element `BoardSync` remembers writing. */
const OWN_COPIES = 16;

const copyKey = (e: BoardElement) => `${e.version}:${e.versionNonce ?? 0}:${e.isDeleted ? 1 : 0}`;

/**
 * A cheap fingerprint of a scene: its element ids, versions and nonces in order. Excalidraw calls
 * onChange for every pointer move and selection, so this decides whether anything needs writing.
 */
export function sceneSignature(elements: readonly BoardElement[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const e of elements) {
    for (let i = 0; i < e.id.length; i += 1) h1 = Math.imul(h1 ^ e.id.charCodeAt(i), 16777619);
    h1 = Math.imul(h1 ^ e.version, 16777619);
    h2 = Math.imul(h2 ^ (e.versionNonce ?? 0), 2246822519) ^ Math.imul(e.version, 3266489917);
    if (e.isDeleted) h2 = Math.imul(h2 ^ 1, 668265263);
  }
  return `${elements.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/**
 * One board's link between its scene and its nodes. `change` takes every scene Excalidraw reports;
 * `remote` every node list the page is rebuilt with; `setBusy` whether the user is in the middle of
 * a gesture or typing. Writes go one at a time; a change during a write is written after it.
 */
export class BoardSync {
  private scene: readonly BoardElement[];
  /** The nodes the scene was last built from or merged with (they tell a remote delete). */
  private nodes: readonly BoardNode[];
  private seen: string;
  private written: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private tries = 0;
  /**
   * Each element's copy as the last successful write stored it (its version and nonce): a local
   * copy that is neither this nor the nodes' has an edit not written yet.
   */
  private stored = new Map<string, string>();
  /**
   * The copies of each element this browser's writes stored before (the last few): a page rebuilt
   * from a snapshot taken between two writes brings one back, and it never wins over a newer one.
   */
  private own = new Map<string, string[]>();
  /** Elements the last writes could not store (said once, until they fit again). */
  private tooLarge = new Set<string>();
  private inflight: Promise<void> | null = null;
  private again = false;
  private busy = false;
  private held: readonly BoardNode[] | null = null;
  private closed = false;

  constructor(
    nodes: readonly BoardNode[],
    private readonly options: BoardSyncOptions,
  ) {
    this.nodes = nodes;
    this.scene = nodesToElements(nodes);
    this.seen = this.written = sceneSignature(this.scene);
  }

  /** The scene as this board knows it, deleted elements included. */
  elements(): BoardElement[] {
    return [...this.scene];
  }

  /** True while a change waits to be written or is being written. */
  get pending(): boolean {
    return this.seen !== this.written || this.inflight !== null;
  }

  change(elements: readonly BoardElement[]): void {
    if (this.closed) return;
    this.scene = elements;
    const sig = sceneSignature(elements);
    if (sig === this.seen) return;
    this.seen = sig;
    // Something new to write: a write that kept failing gets its tries back.
    this.tries = 0;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, this.options.throttleMs ?? WRITE_EVERY_MS);
    }
  }

  /** The user starts or ends a gesture (pointer down, a text being typed, a line being drawn). */
  setBusy(busy: boolean): void {
    if (this.busy === busy) return;
    this.busy = busy;
    if (busy) return;
    const held = this.held;
    this.held = null;
    if (held) this.remote(held);
    void this.flush();
  }

  /**
   * Nodes from the page (another browser's edits, or this one's coming back). Returns true when
   * they changed the scene and it was applied; while the user is busy they wait.
   */
  remote(nodes: readonly BoardNode[]): boolean {
    if (this.closed) return false;
    if (this.busy) {
      this.held = nodes;
      return false;
    }
    // The elements with an edit not written yet: their local copy is neither the one the last
    // write stored nor one the nodes held. Another browser's write or delete of any other element
    // is newer than this browser's (it is stored here already), so the nodes win for those; an
    // unwritten edit (an element brought back by undo while its delete was being written, say)
    // stays, and is written next.
    const held = new Set<string>();
    for (const n of this.nodes) {
      const e = nodeElement(n);
      if (e) held.add(`${e.id}:${copyKey(e)}`);
    }
    const unwritten = new Set<string>();
    for (const e of this.scene) {
      if (this.stored.get(e.id) === copyKey(e)) continue;
      if (held.has(`${e.id}:${copyKey(e)}`)) continue;
      unwritten.add(e.id);
    }
    const own = (e: BoardElement) => this.own.get(e.id)?.includes(copyKey(e)) ?? false;
    const { elements, changed } = mergeRemote(this.scene, nodes, this.nodes, unwritten, own);
    this.nodes = nodes;
    if (!changed) return false;
    const clean = this.seen === this.written;
    this.scene = elements;
    this.seen = sceneSignature(elements);
    // Nothing local was waiting: what came in is already stored, so it needs no write.
    if (clean && !this.inflight) this.written = this.seen;
    this.options.apply(elements);
    return true;
  }

  /** Writes now what changed since the last write (pointer up, closing). */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    if (this.inflight) {
      this.again = true;
      return this.inflight;
    }
    if (this.seen === this.written) return Promise.resolve();
    const scene = this.scene;
    const sig = this.seen;
    let failed = false;
    this.inflight = this.options
      .write(scene)
      .then(
        (out) => {
          this.written = sig;
          this.tries = 0;
          const skipped = this.noteSkipped(out);
          const before = this.stored;
          this.stored = new Map(
            scene.filter((e) => !skipped.has(e.id)).map((e) => [e.id, copyKey(e)]),
          );
          for (const [id, key] of before) {
            if (this.stored.get(id) === key) continue;
            const list = this.own.get(id) ?? [];
            if (!list.includes(key)) list.push(key);
            if (list.length > OWN_COPIES) list.shift();
            this.own.set(id, list);
          }
        },
        () => {
          // Reported by `run`; tried again after a pause, the whole scene as it is then.
          failed = true;
        },
      )
      .finally(() => {
        this.inflight = null;
        if (this.again) {
          this.again = false;
          void this.flush();
        } else if (failed) {
          this.scheduleRetry();
        }
      });
    return this.inflight;
  }

  private scheduleRetry(): void {
    if (this.closed || this.retry || this.tries >= RETRY_MS.length) return;
    const wait = RETRY_MS[this.tries];
    this.tries += 1;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.flush();
    }, wait);
  }

  /** Says the elements newly too large to store; returns all the write could not store. */
  private noteSkipped(out: unknown): Set<string> {
    const list = (out as { skipped?: unknown } | null | undefined)?.skipped;
    const skipped = new Set(
      Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [],
    );
    const fresh = [...skipped].filter((id) => !this.tooLarge.has(id));
    this.tooLarge = skipped;
    if (fresh.length) this.options.onSkipped?.(fresh);
    return skipped;
  }

  /**
   * The scene's edits not stored yet, as the page goes (a reload, a closed tab): each element
   * whose copy is neither the one the last write stored nor the page's, so one waiting to be
   * written or in a write that may not finish. Each comes with the stored copy it was made from
   * (its node and copy), or none for an element never stored (takeBack decides on the next load).
   */
  unsaved(): RescuedEdit[] {
    const base = new Map<string, { node: string; copy: string }>();
    const copies = new Set<string>();
    for (const n of this.held ?? this.nodes) {
      const e = nodeElement(n);
      if (!e) continue;
      base.set(e.id, { node: n.id, copy: copyKey(e) });
      copies.add(`${e.id}:${copyKey(e)}`);
    }
    const out: RescuedEdit[] = [];
    for (const e of this.scene) {
      if (this.stored.get(e.id) === copyKey(e) || copies.has(`${e.id}:${copyKey(e)}`)) continue;
      const from = base.get(e.id) ?? null;
      // Made and deleted here before it was ever stored: nothing to keep.
      if (e.isDeleted && !from) continue;
      out.push({ el: e, base: from });
    }
    return out;
  }

  /** Writes what is left and stops listening. */
  async close(): Promise<void> {
    await this.flush();
    if (this.inflight) await this.inflight;
    this.closed = true;
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }
  }
}

// -- what was not stored when the page went ------------------------------------------------------
// Round 2 (2026-11-29): Firefox drops an IndexedDB write started as the page goes, so edits made
// in the 300 ms before a reload or a closed tab were lost. As the page goes, BoardStage keeps them
// in localStorage at once (data/drafts.ts rescue, the drafts' own helper); the next load takes
// them back, after a sync has brought the server's edits from elsewhere, never over a newer one.

/** An edit not stored when the page went, and the stored copy it was made from (none: new). */
export interface RescuedEdit {
  el: BoardElement;
  base: { node: string; copy: string } | null;
}

/** What a board kept as the page went: its unstored edits, and a view not saved yet. */
export interface BoardRescue {
  edits: RescuedEdit[];
  view: { to: BoardView; base: BoardView | null } | null;
}

/** A rescue as kept (JSON), or null when it is not one. */
export function readRescue(text: string): BoardRescue | null {
  try {
    const r = JSON.parse(text) as Partial<BoardRescue> | null;
    if (!r || !Array.isArray(r.edits)) return null;
    const edits = r.edits.filter(
      (x): x is RescuedEdit =>
        !!x &&
        typeof x === 'object' &&
        !!x.el &&
        typeof x.el.id === 'string' &&
        typeof x.el.version === 'number' &&
        (x.base === null ||
          (!!x.base && typeof x.base.node === 'string' && typeof x.base.copy === 'string')),
    );
    const v = r.view;
    const view =
      v && boardView({ view: v.to }) ? { to: v.to, base: boardView({ view: v.base }) } : null;
    return edits.length || view ? { edits, view } : null;
  } catch {
    return null;
  }
}

/** True when `a`, a rescued copy, was edited after `b`: by its edit time, else Excalidraw's rule. */
function editedAfter(a: BoardElement, b: BoardElement): boolean {
  const ta = (a as { updated?: unknown }).updated;
  const tb = (b as { updated?: unknown }).updated;
  if (typeof ta === 'number' && typeof tb === 'number' && ta !== tb) return ta > tb;
  if (a.version !== b.version) return a.version > b.version;
  return (a.versionNonce ?? 0) < (b.versionNonce ?? 0);
}

/**
 * The rescued edits to take back into the scene, against the board's nodes as stored now (after
 * a sync; `nodes` may hold tombstones): each with the stored element it replaces (none: it is
 * not stored). An edit is taken back when nothing stored it since (the stored copy is still the
 * one it was made from, or it is new), or when it was made after what is stored now (by the
 * elements' edit times). A newer edit from elsewhere is never overwritten, and an element deleted
 * elsewhere comes back only when the rescued edit was made after the delete.
 */
export function takeBack(
  edits: readonly RescuedEdit[],
  nodes: readonly BoardNode[],
): { el: BoardElement; over: BoardElement | null }[] {
  const live = new Map(nodesToElements(nodes).map((e) => [e.id, e]));
  const rows = new Map(nodes.map((n) => [n.id, n]));
  const out: { el: BoardElement; over: BoardElement | null }[] = [];
  for (const { el, base } of edits) {
    const now = live.get(el.id);
    if (now) {
      if (copyKey(now) === copyKey(el)) continue;
      if (copyKey(now) === base?.copy || editedAfter(el, now)) out.push({ el, over: now });
      continue;
    }
    if (el.isDeleted) continue;
    if (!base) {
      out.push({ el, over: null });
      continue;
    }
    // Stored once and gone now: deleted since, here or elsewhere.
    const gone = rows.get(base.node)?.row?.deleted_at;
    const at = typeof gone === 'string' ? Date.parse(gone) : NaN;
    const edited = (el as { updated?: unknown }).updated;
    if (Number.isFinite(at) && typeof edited === 'number' && edited > at) {
      out.push({ el, over: null });
    }
  }
  return out;
}

// -- library items --------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

/** A picture's shape as a board draws it: within 1:4 to 4:1, a card's when it is not known. */
export const clampAspect = (aspect: number | null) =>
  aspect && Number.isFinite(aspect) && aspect > 0
    ? Math.min(4, Math.max(0.25, aspect))
    : CARD_ASPECT;

/** The size an item takes on a board: its long side ITEM_SIZE, its picture's shape. */
export function itemSize(aspect: number | null): { width: number; height: number } {
  const a = clampAspect(aspect);
  return a >= 1
    ? { width: ITEM_SIZE, height: Math.round(ITEM_SIZE / a) }
    : { width: Math.round(ITEM_SIZE * a), height: ITEM_SIZE };
}

/** An element made here: its geometry is known. */
export interface PlacedElement extends BoardElement {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A library item as an Excalidraw image element, centred on `center`: it names the item in
 * `customData.item` and draws the item's file (`item-<id>`), which every browser makes from its
 * own display cache, so the board stores no image bytes. `customData.aspect` is the picture
 * shape the element was made for: a picture of another shape later re-fits it (refitItems).
 */
export function itemElement(
  itemId: string,
  aspect: number | null,
  center: Point,
  opts: { id: string; seed: number; now: number },
): PlacedElement {
  const item = itemId.toLowerCase();
  const { width, height } = itemSize(aspect);
  return {
    id: opts.id,
    type: 'image',
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
    angle: 0,
    strokeColor: 'transparent',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: { type: 3 },
    seed: opts.seed,
    version: 1,
    versionNonce: opts.seed ^ 0x5bd1e995,
    isDeleted: false,
    boundElements: null,
    updated: opts.now,
    link: null,
    locked: false,
    customData:
      aspect && Number.isFinite(aspect) && aspect > 0
        ? { item, aspect: clampAspect(aspect) }
        : { item },
    status: 'saved',
    fileId: itemFileId(item),
    scale: [1, 1],
    crop: null,
  };
}

/** Items dropped or picked together: a grid of their images centred where they land. */
export function placeItems(
  items: readonly { itemId: string; aspect: number | null }[],
  center: Point,
  opts: { now: number; random?: () => number; id: (index: number) => string },
): PlacedElement[] {
  if (!items.length) return [];
  const random = opts.random ?? Math.random;
  const columns = Math.ceil(Math.sqrt(items.length));
  const sizes = items.map((i) => itemSize(i.aspect));
  const rows = Math.ceil(items.length / columns);
  const colWidth = Array.from({ length: columns }, (_, c) =>
    Math.max(...sizes.filter((_, i) => i % columns === c).map((s) => s.width)),
  );
  const rowHeight = Array.from({ length: rows }, (_, r) =>
    Math.max(...sizes.slice(r * columns, r * columns + columns).map((s) => s.height)),
  );
  const total = {
    width: colWidth.reduce((a, b) => a + b, 0) + GAP * (columns - 1),
    height: rowHeight.reduce((a, b) => a + b, 0) + GAP * (rows - 1),
  };
  const left = center.x - total.width / 2;
  const top = center.y - total.height / 2;
  return items.map((it, i) => {
    const c = i % columns;
    const r = Math.floor(i / columns);
    const x = left + colWidth.slice(0, c).reduce((a, b) => a + b, 0) + GAP * c;
    const y = top + rowHeight.slice(0, r).reduce((a, b) => a + b, 0) + GAP * r;
    const s = sizes[i];
    return itemElement(
      it.itemId,
      it.aspect,
      { x: x + s.width / 2, y: y + s.height / 2 },
      { id: opts.id(i), seed: Math.floor(random() * 2 ** 31), now: opts.now },
    );
  });
}

/** The topmost live element under `p` that names a library item, rotation included. */
export function itemAt(elements: readonly BoardElement[], p: Point): string | null {
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const e = elements[i];
    if (e.isDeleted) continue;
    const item = elementItem(e);
    if (!item) continue;
    const x = Number(e.x);
    const y = Number(e.y);
    const w = Number(e.width);
    const h = Number(e.height);
    const angle = Number(e.angle) || 0;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const dx = p.x - cx;
    const dy = p.y - cy;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    if (Math.abs(lx) <= w / 2 && Math.abs(ly) <= h / 2) return item;
  }
  return null;
}

/** The item of the only selected element, when it names one. */
export function selectedItem(
  elements: readonly BoardElement[],
  selected: Readonly<Record<string, boolean>>,
): string | null {
  const ids = Object.keys(selected).filter((id) => selected[id]);
  if (ids.length !== 1) return null;
  const e = elements.find((x) => x.id === ids[0] && !x.isDeleted);
  return e ? elementItem(e) : null;
}

// -- outside images -------------------------------------------------------------------------

type Transfer = Pick<DataTransfer, 'types' | 'getData'> & {
  files?: FileList | ArrayLike<{ type: string }>;
  items?: DataTransferItemList | ArrayLike<{ kind: string; type: string }>;
};

/**
 * True when a paste or drop would bring something from outside onto the board: any file (an
 * image, a PDF, a saved scene) or SVG markup Excalidraw would turn into an image. Text and copied
 * board elements pass.
 */
export function imageRefusal(data: Transfer | null | undefined): boolean {
  if (!data) return false;
  if (data.files && data.files.length > 0) return true;
  const items = data.items ? Array.from(data.items as ArrayLike<{ kind: string }>) : [];
  if (items.some((i) => i.kind === 'file')) return true;
  if (Array.from(data.types ?? []).includes('Files')) return true;
  const text = (data.getData('text/plain') || '').trim();
  return text.startsWith('<svg') && text.endsWith('</svg>');
}

// -- view -----------------------------------------------------------------------------------

/** Where a board was last looked at: the scene point at the middle of its view, and the zoom. */
export interface BoardView {
  x: number;
  y: number;
  zoom: number;
}

interface Viewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** The board's saved view (`block_props.view`), when it is whole. */
export function boardView(props: Record<string, unknown>): BoardView | null {
  const v = props.view as Record<string, unknown> | null | undefined;
  if (!v || typeof v !== 'object') return null;
  if (!finite(v.x) || !finite(v.y) || !finite(v.zoom) || v.zoom <= 0) return null;
  return { x: v.x, y: v.y, zoom: Math.min(ZOOM.max, Math.max(ZOOM.min, v.zoom)) };
}

/** A point on the screen in the scene (Excalidraw: viewport = (scene + scroll) × zoom). */
export function clientToScene(
  p: { clientX: number; clientY: number },
  app: Viewport & { offsetLeft: number; offsetTop: number },
): Point {
  return {
    x: (p.clientX - app.offsetLeft) / app.zoom - app.scrollX,
    y: (p.clientY - app.offsetTop) / app.zoom - app.scrollY,
  };
}

/** The view of a board of this size and scroll. */
export function viewOf(app: Viewport & { width: number; height: number }): BoardView {
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    x: round(app.width / 2 / app.zoom - app.scrollX),
    y: round(app.height / 2 / app.zoom - app.scrollY),
    zoom: round(app.zoom),
  };
}

/** The scroll that puts `view` in the middle of a board of this size. */
export function scrollFor(
  view: BoardView,
  size: { width: number; height: number },
): { scrollX: number; scrollY: number } {
  return {
    scrollX: size.width / 2 / view.zoom - view.x,
    scrollY: size.height / 2 / view.zoom - view.y,
  };
}

/** The scene point at the middle of the view. */
export function viewCenter(app: Viewport & { width: number; height: number }): Point {
  return { x: app.width / 2 / app.zoom - app.scrollX, y: app.height / 2 / app.zoom - app.scrollY };
}

/** Views that differ by less than this are the same (a write per real move, not per pixel). */
export function sameView(a: BoardView | null, b: BoardView | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.zoom - b.zoom) < 0.01;
}

/** The dot grid's spacing on screen at `zoom`: 20 scene px, doubled or halved to stay readable. */
export function gridSpacing(zoom: number): number {
  let step = 20 * (zoom > 0 && Number.isFinite(zoom) ? zoom : 1);
  while (step < 12) step *= 2;
  while (step > 48) step /= 2;
  return step;
}

/**
 * Where a picked item goes: the middle of the view, or a step down and right of it while another
 * element already sits there, so items picked one after another fan out instead of stacking.
 */
export function freeSpot(elements: readonly BoardElement[], center: Point, step = 36): Point {
  const centers = elements
    .filter((e) => !e.isDeleted)
    .map((e) => ({
      x: Number(e.x) + Number(e.width) / 2,
      y: Number(e.y) + Number(e.height) / 2,
    }));
  let p = center;
  for (let i = 0; i < 40; i += 1) {
    const taken = centers.some(
      (c) => Math.abs(c.x - p.x) < step / 2 && Math.abs(c.y - p.y) < step / 2,
    );
    if (!taken) return p;
    p = { x: p.x + step, y: p.y + step };
  }
  return p;
}

/** The room a board's own toolbars take at its edges, in screen px. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The box around a scene's live elements, or null when it has none. A line, arrow or stroke spans
 * its points, which can run back from its x, y (its width and height are never negative); a
 * turned element spans its turned corners, about the centre of its own box (as Excalidraw turns).
 */
export function sceneBounds(elements: readonly BoardElement[]): Bounds | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const e of elements) {
    if (e.isDeleted) continue;
    const x = Number(e.x);
    const y = Number(e.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    let bx0 = x;
    let by0 = y;
    let bx1 = x + (Number(e.width) || 0);
    let by1 = y + (Number(e.height) || 0);
    const points = (e as { points?: unknown }).points;
    if (Array.isArray(points) && points.length) {
      bx0 = by0 = Infinity;
      bx1 = by1 = -Infinity;
      for (const p of points) {
        const px = Array.isArray(p) ? Number(p[0]) : NaN;
        const py = Array.isArray(p) ? Number(p[1]) : NaN;
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        bx0 = Math.min(bx0, x + px);
        by0 = Math.min(by0, y + py);
        bx1 = Math.max(bx1, x + px);
        by1 = Math.max(by1, y + py);
      }
      if (!Number.isFinite(bx0)) continue;
    }
    const angle = Number((e as { angle?: unknown }).angle) || 0;
    if (angle) {
      const cx = (bx0 + bx1) / 2;
      const cy = (by0 + by1) / 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (const [px, py] of [
        [bx0, by0],
        [bx1, by0],
        [bx0, by1],
        [bx1, by1],
      ]) {
        const rx = cx + (px - cx) * cos - (py - cy) * sin;
        const ry = cy + (px - cx) * sin + (py - cy) * cos;
        x0 = Math.min(x0, rx);
        y0 = Math.min(y0, ry);
        x1 = Math.max(x1, rx);
        y1 = Math.max(y1, ry);
      }
      continue;
    }
    x0 = Math.min(x0, bx0);
    y0 = Math.min(y0, by0);
    x1 = Math.max(x1, bx1);
    y1 = Math.max(y1, by1);
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/**
 * What a board does when its first elements appear. Arrived from elsewhere (the first load, a
 * pull) it fits them, and the fitted view is the board's own, never written. Drawn by the user it
 * stays where it is (no jump under the pointer), and that view is the board's first saved one.
 */
export function firstContent(state: { touched: boolean; hasView: boolean }): {
  fit: boolean;
  save: boolean;
} {
  if (state.touched) return { fit: false, save: !state.hasView };
  return { fit: true, save: false };
}

/**
 * The room the toolbars take at the top and the bottom, as the CSS variables the board's stage
 * carries: a toast or hint sits just above the bottom toolbars (board.css), not mid-board over
 * what the board holds.
 */
export function chromeVars(
  insets: Insets,
): Record<'--board-chrome-top' | '--board-chrome-bottom', string> {
  return {
    '--board-chrome-top': `${Math.round(insets.top)}px`,
    '--board-chrome-bottom': `${Math.round(insets.bottom)}px`,
  };
}

/** How much of the room the content may take, so it never touches the toolbars. */
const FIT_ROOM = 0.92;

/**
 * The scroll and zoom that show `bounds` whole in the room the toolbars leave (`insets` from the
 * board's edges), centred there, at no more than 100% (one small card is not blown up).
 */
export function fitView(
  bounds: Bounds,
  size: { width: number; height: number },
  insets: Insets,
): { scrollX: number; scrollY: number; zoom: number } {
  const roomW = Math.max(40, size.width - insets.left - insets.right);
  const roomH = Math.max(40, size.height - insets.top - insets.bottom);
  const fit = Math.min(
    (roomW * FIT_ROOM) / Math.max(1, bounds.width),
    (roomH * FIT_ROOM) / Math.max(1, bounds.height),
  );
  const zoom = Math.min(1, Math.max(ZOOM.min, fit));
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  // Excalidraw: screen = (scene + scroll) × zoom.
  return {
    scrollX: (insets.left + roomW / 2) / zoom - cx,
    scrollY: (insets.top + roomH / 2) / zoom - cy,
    zoom,
  };
}

/** True when `view` on a board of `size` shows all of `bounds` inside the room left by `insets`. */
export function viewShows(
  view: BoardView,
  bounds: Bounds,
  size: { width: number; height: number },
  insets: Insets,
): boolean {
  const { scrollX, scrollY } = scrollFor(view, size);
  const z = view.zoom;
  const left = (bounds.x + scrollX) * z;
  const top = (bounds.y + scrollY) * z;
  const right = (bounds.x + bounds.width + scrollX) * z;
  const bottom = (bounds.y + bounds.height + scrollY) * z;
  return (
    left >= insets.left - 0.5 &&
    top >= insets.top - 0.5 &&
    right <= size.width - insets.right + 0.5 &&
    bottom <= size.height - insets.bottom + 0.5
  );
}

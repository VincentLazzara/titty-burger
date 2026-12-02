// A board's building blocks beyond Excalidraw's shapes (the user, 2026-11-29: "Needs columns.
// Notes. Make it like milanote", "easy grouping like add group that adds rectangle / glass cell").
// They are Excalidraw primitives marked in `customData.kind`, so they sync as any element does
// (scene.ts, core/page/board.ts) and a browser without this code still draws them:
// - a note: a rounded rectangle at a fixed width with its text bound inside (Excalidraw wraps it
//   and grows the card while it is typed). The card's stroke is its own colour and thick, so the
//   paper reaches past the box Excalidraw lays the text out in: the text sits inside a margin;
// - a column: a frame (its name is the column's title) whose cards stack top to bottom, in the
//   order they sit, whenever one is dropped in, placed in it, moved inside, or grows
//   (layoutColumns). Its tinted ground is drawn under the canvas (frameGrounds, BoardStage), in
//   the page's colours, where Excalidraw's grey frame outline read at about 1.3:1 in dark;
// - a cell: the rounded glass rectangle "Group" puts behind what it groups, in the same group, so
//   it all moves as one; "Ungroup" takes the cell away with the group.
// And what the selection's popover changes: the text of every selected element (and the text in
// every selected note or shape) at once. Nothing here loads Excalidraw: BoardStage makes the
// elements (convertToExcalidrawElements) and measures the text.
import type { BoardElement } from '@/core/page/board';
import { sceneBounds, type Bounds, type Point } from './scene';

export type BoardKind = 'note' | 'column' | 'cell';

/** Excalidraw's fonts a board offers (its FONT_FAMILY ids), with their line heights. */
export const FONTS = [
  { id: 6, key: 'sans', lineHeight: 1.35, css: 'Nunito' },
  { id: 5, key: 'hand', lineHeight: 1.25, css: 'Excalifont' },
  { id: 8, key: 'code', lineHeight: 1.25, css: 'Comic Shanns' },
  { id: 7, key: 'bold', lineHeight: 1.15, css: 'Lilita One' },
] as const;
export type FontKey = (typeof FONTS)[number]['key'];
/** The board's own text: the clean sans, not Excalidraw's hand-drawn default. */
export const SANS = 6;

/** Excalidraw's four sizes (its FONT_SIZES). */
export const SIZES = [
  { key: 's', px: 16 },
  { key: 'm', px: 20 },
  { key: 'l', px: 28 },
  { key: 'xl', px: 36 },
] as const;
export type SizeKey = (typeof SIZES)[number]['key'];

/**
 * Ink for text and lines, as light-theme values (Excalidraw turns the canvas over in dark), each
 * with the catalog's name for it (color.*).
 */
export const INKS = [
  { hex: '#1e1e1e', name: 'black' },
  { hex: '#e03131', name: 'red' },
  { hex: '#2f9e44', name: 'green' },
  { hex: '#1971c2', name: 'blue' },
  { hex: '#f08c00', name: 'orange' },
  { hex: '#6741d9', name: 'violet' },
] as const;
/** Paper for notes and shapes (open-color's lightest shades); the first is a new note's. */
export const PAPERS = [
  { hex: '#fff3bf', name: 'yellow' },
  { hex: '#ffffff', name: 'white' },
  { hex: '#d3f9d8', name: 'green' },
  { hex: '#d0ebff', name: 'blue' },
  { hex: '#ffdeeb', name: 'rose' },
  { hex: '#e5dbff', name: 'violet' },
] as const;

export const NOTE = {
  width: 240,
  minHeight: 64,
  fontSize: 16,
  /** The card's stroke, in the paper's colour: it reaches RING / 2 past the text's box. */
  ring: 12,
  radius: 10,
} as const;

export const COLUMN = { pad: 16, gap: 14, minHeight: 180 } as const;
/** A column fits one note across with its padding either side. */
export const COLUMN_WIDTH = NOTE.width + NOTE.ring + COLUMN.pad * 2;

export const CELL = {
  pad: 28,
  fill: '#e9ecef',
  stroke: '#ced4da',
  opacity: 55,
  radius: 24,
} as const;

/** Excalidraw's padding between a container's edge and its text (BOUND_TEXT_PADDING). */
export const BOUND_PAD = 5;

export function kindOf(e: BoardElement | null | undefined): BoardKind | null {
  const k = e?.customData?.kind;
  return k === 'note' || k === 'column' || k === 'cell' ? k : null;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const live = (e: BoardElement) => !e.isDeleted;

/** An element in the shape `convertToExcalidrawElements` takes (Excalidraw's skeleton). */
export type Skeleton = Record<string, unknown> & { type: string; x: number; y: number };

/** A new note, its top-left at `at`, holding `text` (wrapped by Excalidraw to the card). */
export function noteSkeleton(at: Point, text: string, paper: string = PAPERS[0].hex): Skeleton {
  return {
    type: 'rectangle',
    x: at.x,
    y: at.y,
    width: NOTE.width,
    height: NOTE.minHeight,
    strokeColor: paper,
    backgroundColor: paper,
    fillStyle: 'solid',
    strokeWidth: NOTE.ring,
    strokeStyle: 'solid',
    roughness: 0,
    roundness: { type: 3, value: NOTE.radius },
    customData: { kind: 'note' },
    label: {
      text,
      fontSize: NOTE.fontSize,
      fontFamily: SANS,
      textAlign: 'left',
      verticalAlign: 'top',
      strokeColor: INKS[0].hex,
    },
  };
}

/** A new column, its top-left at `at`, named `name`. */
export function columnSkeleton(at: Point, name: string): Skeleton {
  return {
    type: 'frame',
    x: at.x,
    y: at.y,
    width: COLUMN_WIDTH,
    height: COLUMN.minHeight,
    name,
    children: [],
    customData: { kind: 'column' },
  };
}

/** The glass cell behind `bounds`, in group `groupId` (and frame `frameId`, when they share one). */
export function cellSkeleton(bounds: Bounds, frameId: string | null): Skeleton {
  return {
    type: 'rectangle',
    x: bounds.x - CELL.pad,
    y: bounds.y - CELL.pad,
    width: bounds.width + CELL.pad * 2,
    height: bounds.height + CELL.pad * 2,
    strokeColor: CELL.stroke,
    backgroundColor: CELL.fill,
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: CELL.opacity,
    roundness: { type: 3, value: CELL.radius },
    frameId,
    customData: { kind: 'cell' },
  };
}

/** The ids set in Excalidraw's `selectedElementIds`. */
export function selectedIds(selected: Readonly<Record<string, boolean>>): Set<string> {
  return new Set(Object.keys(selected).filter((id) => selected[id]));
}

/** A container's bound text, when it has one. */
function boundText(els: ReadonlyMap<string, BoardElement>, e: BoardElement): BoardElement | null {
  const bound = e.boundElements as { id: string; type: string }[] | null | undefined;
  for (const b of bound ?? []) {
    if (b.type !== 'text') continue;
    const t = els.get(b.id);
    if (t && live(t)) return t;
  }
  return null;
}

const byId = (elements: readonly BoardElement[]) =>
  new Map(elements.filter(live).map((e) => [e.id, e]));

/**
 * The text elements a change of font, size, alignment or ink reaches: every selected text, the
 * text in every selected container (a note, a shape with a label), and the one being typed.
 */
export function textTargets(
  elements: readonly BoardElement[],
  selected: ReadonlySet<string>,
  editing?: string | null,
): string[] {
  const els = byId(elements);
  const out = new Set<string>();
  for (const id of selected) {
    const e = els.get(id);
    if (!e) continue;
    if (e.type === 'text') out.add(e.id);
    else {
      const t = boundText(els, e);
      if (t) out.add(t.id);
    }
  }
  if (editing && els.get(editing)) out.add(editing);
  return [...out];
}

const FILLED = new Set(['rectangle', 'ellipse', 'diamond']);
const INKED = new Set(['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw']);

/** What the selection is, for its popover. */
export interface SelectionInfo {
  /** Selected elements, bound text left out (a note counts once). */
  count: number;
  /** Text elements the text controls reach (textTargets). */
  texts: string[];
  /** Notes and shapes whose paper can change. */
  papers: string[];
  /** Lines, arrows, strokes and plain shapes whose ink can change (notes take paper only). */
  inks: string[];
  /** The library item of the one selected element, when it is one. */
  item: string | null;
  /** Two or more elements, not one group already, no column among them. */
  groupable: boolean;
  /** One group is selected. */
  ungroupable: boolean;
  /** The font, size and alignment the texts share, when they share one. */
  font: number | null;
  size: number | null;
  align: string | null;
}

export function selectionInfo(
  elements: readonly BoardElement[],
  selected: ReadonlySet<string>,
  editing?: string | null,
): SelectionInfo {
  const els = byId(elements);
  const picked = [...selected]
    .map((id) => els.get(id))
    .filter((e): e is BoardElement => Boolean(e) && !(e!.type === 'text' && e!.containerId));
  const texts = textTargets(elements, selected, editing);
  const papers = picked.filter((e) => FILLED.has(e.type) && kindOf(e) !== 'cell').map((e) => e.id);
  const inks = picked.filter((e) => INKED.has(e.type) && !kindOf(e)).map((e) => e.id);
  const item =
    picked.length === 1 ? ((picked[0].customData?.item as string | undefined) ?? null) : null;
  const outer = picked.map((e) => {
    const g = e.groupIds as string[] | undefined;
    return g?.length ? g[g.length - 1] : null;
  });
  const oneGroup = outer.length > 0 && outer[0] !== null && outer.every((g) => g === outer[0]);
  // One of Excalidraw's own groups (its right-click menu makes them) has no cell yet: Group
  // gives it one, so ⌘G does the same thing whatever made the group.
  const bare =
    oneGroup &&
    ![...els.values()].some(
      (e) =>
        kindOf(e) === 'cell' && ((e.groupIds as string[] | undefined) ?? []).includes(outer[0]!),
    );
  const shared = (key: string) => {
    const vals = new Set(texts.map((id) => els.get(id)?.[key]));
    return vals.size === 1 ? ([...vals][0] as never) : null;
  };
  return {
    count: picked.length,
    texts,
    papers,
    inks,
    item,
    groupable: picked.length >= 2 && (!oneGroup || bare) && !picked.some((e) => e.type === 'frame'),
    ungroupable: oneGroup,
    font: shared('fontFamily'),
    size: shared('fontSize'),
    align: shared('textAlign'),
  };
}

/**
 * What "Group" does: the members (bound text included), the box around them and their frame;
 * and, when they are one of Excalidraw's groups already, that group, which takes the cell.
 */
export function groupPlan(
  elements: readonly BoardElement[],
  selected: ReadonlySet<string>,
): { members: string[]; bounds: Bounds; frameId: string | null; group: string | null } | null {
  const info = selectionInfo(elements, selected);
  if (!info.groupable) return null;
  const els = byId(elements);
  const members = new Set<string>();
  for (const id of selected) {
    const e = els.get(id);
    if (!e) continue;
    members.add(e.id);
    const t = boundText(els, e);
    if (t) members.add(t.id);
  }
  const list = [...members].map((id) => els.get(id)!);
  const bounds = sceneBounds(list);
  if (!bounds) return null;
  // The frame is the cards' own: a bound text follows its card, whatever its own frameId says
  // (Excalidraw leaves it unset when it drops a card in a frame).
  const frames = new Set(
    list.filter((e) => !e.containerId).map((e) => (e.frameId as string | null | undefined) ?? null),
  );
  const outer = (e: BoardElement) => {
    const g = (e.groupIds as string[] | undefined) ?? [];
    return g.length ? g[g.length - 1] : null;
  };
  const tops = list.filter((e) => !e.containerId);
  const group = info.ungroupable && tops.length ? outer(tops[0]) : null;
  return {
    members: elements.filter((e) => members.has(e.id)).map((e) => e.id),
    bounds,
    frameId: frames.size === 1 ? [...frames][0] : null,
    group,
  };
}

/**
 * What "Ungroup" does: the group ids to take off each element, and the cells to delete. The group
 * is the one Excalidraw has selected, else the outermost one every selected element shares.
 */
export function ungroupPlan(
  elements: readonly BoardElement[],
  selected: ReadonlySet<string>,
  selectedGroups: Readonly<Record<string, boolean>> = {},
): { groups: string[]; strip: Map<string, string[]>; remove: string[] } | null {
  let groups = Object.keys(selectedGroups).filter((g) => selectedGroups[g]);
  if (!groups.length) {
    const info = selectionInfo(elements, selected);
    if (!info.ungroupable) return null;
    const first = elements.find((e) => selected.has(e.id) && live(e));
    const g = first?.groupIds as string[] | undefined;
    if (!g?.length) return null;
    groups = [g[g.length - 1]];
  }
  const drop = new Set(groups);
  const strip = new Map<string, string[]>();
  const remove: string[] = [];
  for (const e of elements) {
    if (!live(e)) continue;
    const g = (e.groupIds as string[] | undefined) ?? [];
    if (!g.some((x) => drop.has(x))) continue;
    if (kindOf(e) === 'cell') remove.push(e.id);
    else
      strip.set(
        e.id,
        g.filter((x) => !drop.has(x)),
      );
  }
  return strip.size || remove.length ? { groups, strip, remove } : null;
}

/** The topmost live frame (a column) holding scene point `p`, where a new note joins it. */
export function frameAt(elements: readonly BoardElement[], p: Point): string | null {
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const e = elements[i];
    if (e.isDeleted || e.type !== 'frame') continue;
    const x = num(e.x);
    const y = num(e.y);
    if (p.x >= x && p.x <= x + num(e.width) && p.y >= y && p.y <= y + num(e.height)) return e.id;
  }
  return null;
}

/** The frames as the board draws their ground under the canvas: columns and plain frames. */
export interface FrameGround {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  column: boolean;
}

export function frameGrounds(elements: readonly BoardElement[]): FrameGround[] {
  return elements
    .filter((e) => e.type === 'frame' && !e.isDeleted)
    .map((e) => ({
      id: e.id,
      x: num(e.x),
      y: num(e.y),
      width: num(e.width),
      height: num(e.height),
      column: kindOf(e) === 'column',
    }));
}

/** A change to one element (x, y, height, frameId; whatever a layout moves). */
export type Patch = { id: string } & Record<string, unknown>;

const STACKED = new Set(['rectangle', 'ellipse', 'diamond', 'image', 'text', 'embeddable']);

/**
 * Columns stack their cards: every element in a column's frame (its bound text goes with its
 * container) top to bottom in the order they sit, at the column's padding, one gap apart, and the
 * column grows (or shrinks, to its least) to hold them. A group (a glass cell and what it holds,
 * or any group) is one card: it stacks by its box and moves as a whole. Returns only what moves.
 */
export function layoutColumns(elements: readonly BoardElement[]): Patch[] {
  const els = byId(elements);
  const out: Patch[] = [];
  for (const col of els.values()) {
    if (col.type !== 'frame' || kindOf(col) !== 'column') continue;
    // The column's cards, a group as one: by the group's outermost id.
    const blocks = new Map<string, BoardElement[]>();
    for (const e of els.values()) {
      if (e.frameId !== col.id || e.containerId) continue;
      const g = (e.groupIds as string[] | undefined) ?? [];
      if (!g.length && !STACKED.has(e.type)) continue;
      const key = g.length ? `g:${g[g.length - 1]}` : `e:${e.id}`;
      blocks.set(key, [...(blocks.get(key) ?? []), e]);
    }
    const cards = [...blocks.values()]
      .map((members) => {
        const box = sceneBounds(members)!;
        // A lone note's paper reaches past its box by half its ring: the stack spaces the paper.
        const ring =
          members.length === 1 && kindOf(members[0]) === 'note'
            ? num(members[0].strokeWidth) / 2
            : 0;
        return {
          members,
          x: box.x - ring,
          y: box.y - ring,
          height: box.height + ring * 2,
          first: members[0].id,
        };
      })
      .sort((a, b) => a.y - b.y || a.x - b.x || (a.first < b.first ? -1 : 1));
    let y = num(col.y) + COLUMN.pad;
    for (const card of cards) {
      const dx = num(col.x) + COLUMN.pad - card.x;
      const dy = y - card.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        for (const m of card.members) {
          out.push({ id: m.id, x: num(m.x) + dx, y: num(m.y) + dy });
          const t = boundText(els, m);
          if (t) out.push({ id: t.id, x: num(t.x) + dx, y: num(t.y) + dy });
        }
      }
      y += card.height + COLUMN.gap;
    }
    const height = Math.max(COLUMN.minHeight, y - COLUMN.gap + COLUMN.pad - num(col.y));
    if (Math.abs(height - num(col.height)) > 0.5) out.push({ id: col.id, height });
  }
  return out;
}

/**
 * What a merge of two browsers' edits can leave broken, element by element (core/page/board.ts
 * mergeRemote keeps the newer copy of each element on its own): an element in a frame that was
 * deleted (it leaves the frame); a text bound to a container that was deleted (it stays, unbound:
 * a conflicting edit is never dropped); a container whose list of bound text is stale; and a
 * note's text that sits where its card no longer is, or has outgrown it. Returns the repaired
 * elements (only those that change), without new versions: the caller gives them those.
 */
export function repairScene(elements: readonly BoardElement[]): BoardElement[] {
  const all = new Map(elements.map((e) => [e.id, e]));
  const isLive = (id: unknown) => {
    const e = typeof id === 'string' ? all.get(id) : undefined;
    return e && !e.isDeleted ? e : null;
  };
  const fixed = new Map<string, BoardElement>();
  const put = (e: BoardElement, patch: Record<string, unknown>) =>
    fixed.set(e.id, { ...(fixed.get(e.id) ?? e), ...patch });
  for (const e of elements) {
    if (e.isDeleted) continue;
    if (e.frameId && isLive(e.frameId)?.type !== 'frame') put(e, { frameId: null });
    if (e.type === 'text' && e.containerId && !isLive(e.containerId)) put(e, { containerId: null });
    const bound = (e.boundElements as { id: string; type: string }[] | null | undefined) ?? [];
    const keep = bound.filter((b) => {
      if (b.type !== 'text') return true;
      const t = isLive(b.id);
      return Boolean(t && t.containerId === e.id);
    });
    if (keep.length !== bound.length) put(e, { boundElements: keep.length ? keep : null });
  }
  // A text bound to a container that does not list it: the container lists it again.
  for (const t of elements) {
    if (t.isDeleted || t.type !== 'text' || !t.containerId) continue;
    const c = isLive(t.containerId);
    if (!c) continue;
    const now = fixed.get(c.id) ?? c;
    const bound = (now.boundElements as { id: string; type: string }[] | null | undefined) ?? [];
    if (!bound.some((b) => b.id === t.id))
      put(c, { boundElements: [...bound, { id: t.id, type: 'text' }] });
  }
  // A note's text where its card is, and the card tall enough for it.
  for (const t of elements) {
    if (t.isDeleted || t.type !== 'text' || !t.containerId) continue;
    const c0 = isLive(t.containerId);
    if (!c0 || kindOf(c0) !== 'note') continue;
    const c = fixed.get(c0.id) ?? c0;
    const height = containerHeight(c, num(t.height));
    if (Math.abs(height - num(c.height)) > 0.5) put(c, { height });
    const at = boundTextPosition({ ...c, height }, t);
    if (Math.abs(at.x - num(t.x)) > 1 || Math.abs(at.y - num(t.y)) > 1)
      put(t, { x: at.x, y: at.y });
  }
  return [...fixed.values()];
}

/**
 * The height a note takes for its text: its least, or the text and Excalidraw's padding. Other
 * containers only grow (Excalidraw's own rule).
 */
export function containerHeight(container: BoardElement, textHeight: number): number {
  const need = textHeight + BOUND_PAD * 2;
  if (kindOf(container) === 'note') return Math.max(NOTE.minHeight, need);
  return Math.max(num(container.height), need);
}

/**
 * Where a container's text sits for its alignment (Excalidraw's computeBoundTextPosition, for a
 * rectangle): inside the padding, left, centred or right, and top, middle or bottom.
 */
export function boundTextPosition(container: BoardElement, text: BoardElement): Point {
  const cx = num(container.x) + BOUND_PAD;
  const cy = num(container.y) + BOUND_PAD;
  const w = num(container.width) - BOUND_PAD * 2;
  const h = num(container.height) - BOUND_PAD * 2;
  const tw = num(text.width);
  const th = num(text.height);
  const x =
    text.textAlign === 'center' ? cx + (w - tw) / 2 : text.textAlign === 'right' ? cx + w - tw : cx;
  const y =
    text.verticalAlign === 'middle'
      ? cy + (h - th) / 2
      : text.verticalAlign === 'bottom'
        ? cy + h - th
        : cy;
  return { x, y };
}

/** Pasted text that becomes a note: anything but a blank, kept as it was written. */
export function pastedNoteText(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const t = text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
  return t.trim() ? t : null;
}

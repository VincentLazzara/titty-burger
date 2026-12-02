// The sidebar's collection tree (ADR-0018 §2, WP-10.32): which collections are folded, and where a
// dragged collection lands. Folding is per browser, in localStorage (a convenience: without
// storage every collection opens). A collection drag carries its own type, so a drop target tells
// it from an item drag.
import type { Hierarchy } from '@/core/hierarchy';

export const EXPANDED_KEY = 'saver.sidebar.expanded';
export const COLLECTION_DRAG = 'application/x-saver-collection';

/** Collection id to open (true) or folded (false); a collection not listed is open. */
export type Expanded = Record<string, boolean>;

export function readExpanded(): Expanded {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Expanded = {};
    for (const [k, v] of Object.entries(value)) if (typeof v === 'boolean') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function writeExpanded(map: Expanded): void {
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify(map));
  } catch {
    // Remembering a fold is a convenience; without storage the tree opens as it did.
  }
}

export function foldedSet(map: Expanded): Set<string> {
  return new Set(Object.keys(map).filter((k) => map[k] === false));
}

/** The map with every ancestor of `id` open; the same map when they all are. */
export function openAncestors(map: Expanded, h: Hierarchy, id: string): Expanded {
  const closed = h.ancestors(id).filter((a) => map[a] === false);
  if (!closed.length) return map;
  const next = { ...map };
  for (const a of closed) next[a] = true;
  return next;
}

export type DropZone = 'before' | 'inside' | 'after';

/** The zone of a row under the pointer: the top and bottom quarters order, the middle nests. */
export function dropZone(offsetY: number, height: number): DropZone {
  if (offsetY < height * 0.28) return 'before';
  if (offsetY > height * 0.72) return 'after';
  return 'inside';
}

export interface DropPlan {
  parent: string | null;
  /** The position among the new siblings (without the dragged one); none: after the last. */
  index?: number;
}

/** Where `dragged` goes when dropped on `row`'s zone; null when refused (itself or a cycle). */
export function planDrop(
  h: Hierarchy,
  dragged: string,
  row: string,
  zone: DropZone,
): DropPlan | null {
  if (dragged === row || !h.has(dragged) || !h.has(row)) return null;
  if (zone === 'inside') return h.canNest(dragged, row) ? { parent: row } : null;
  const parent = h.parentOf(row);
  if (!h.canNest(dragged, parent)) return null;
  const siblings = h.children(parent).filter((c) => c.id !== dragged);
  const at = siblings.findIndex((c) => c.id === row);
  return { parent, index: zone === 'before' ? at : at + 1 };
}

/** The collection being dragged in this window (dragover cannot read the data, only its types). */
let dragging: string | null = null;
export const collectionDrag = {
  get: () => dragging,
  set: (id: string | null) => {
    dragging = id;
  },
};

// -- icons and guide lines (2026-11-21, 07 §4.1) ------------------------------------------------

/** A row's indent: 22 px, then 12 px a level (the chevron sits in it). */
export const ROW_BASE = 22;
export const ROW_STEP = 12;

/** The x of the guide line of a level: under that level's chevron, at its middle. */
export const guideX = (level: number) => 2 + level * ROW_STEP + 8;

/**
 * The guide lines of a row below the top level, as CSS background layers: one 1 px line per
 * ancestor level (`colors[0]` the root's), each in that ancestor's colour at 30%, so an open
 * group's children run down their parent's line. Empty for a top-level row.
 */
export function guideLayers(colors: readonly string[]): string {
  return colors
    .map((c, level) => {
      const ink = `color-mix(in oklab, ${c} 30%, transparent)`;
      return `linear-gradient(${ink}, ${ink}) ${guideX(level)}px 0 / 1px 100% no-repeat`;
    })
    .join(', ');
}

/** The children a closed parent previews after its name: the first `max`, and how many more. */
export function kidsPreview<T>(children: readonly T[], max = 3): { shown: T[]; more: number } {
  return { shown: children.slice(0, max), more: Math.max(0, children.length - max) };
}

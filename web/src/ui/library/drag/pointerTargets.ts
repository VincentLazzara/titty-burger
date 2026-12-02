// Collection drop targets for pointer drags (R-28; user, 2026-11-29: "can't drag from
// organization to any other folder"). The library's cards drag with the browser's drag and drop,
// whose events reach the targets by themselves. A collection page's cards drag with dnd-kit
// (pointer events), and its context is the page's alone, so a sidebar row never heard of them.
// Every collection target (`useCollectionDropTarget`: sidebar rows, rail tiles, Home cards, piles,
// folders, a page's collection cards) also registers here under the key it carries as
// `data-drop-key`; a pointer drag asks what is under the pointer, lights it while it hovers and
// drops on it. One target, two ways in: the target's highlight, label and drop are the same.
// Only the topmost element counts (review, 2026-11-29): whatever covers a target takes the drop
// from it, as it would a click, and a target behind a modal (aria-hidden) or inert takes none.
// Round 2 (2026-11-29): a stack sheet's member dragged past the sheet's edge asks here too, past
// what its own modal hid (`throughModal`), once the sheet has stepped aside.

import type { LibraryIndex } from '@/core/scope';

/** What a drop on the target does: add the items (R-28), or move them in (a page's child). */
export type PointerDropMode = 'add' | 'move';

/**
 * What a drop of `ids` from page `pageId` onto collection `targetId` does: a collection below the
 * page takes the page's own items in and out of the page (as its card on the page does), so they
 * show once; any other collection adds them (R-28). Page cards (PageDnd) and stack members dragged
 * out of a sheet over a page (StackSheet) both go by it.
 */
export function outsideDropMode(
  index: Pick<LibraryIndex, 'hierarchy' | 'memberships'>,
  pageId: string,
  targetId: string,
  ids: readonly string[],
): PointerDropMode {
  const below = index.hierarchy.isAncestor(pageId, targetId);
  return below && ids.some((id) => index.memberships.get(id)?.has(pageId)) ? 'move' : 'add';
}

export interface PointerDropTarget {
  collectionId: string;
  /** Lights the target for a drop that would `mode`, or lets it go (null). */
  hover(mode: PointerDropMode | null): void;
  /** Adds the items that are not members yet, with Undo (the native drop's own path). */
  drop(ids: string[]): void;
  /**
   * A drop landed here that its caller made itself (a move into a page's child, a stack member
   * taken out): the target does what it does after any drop (a rail flyout closes).
   */
  landed?(): void;
}

export const DROP_KEY = 'data-drop-key';

const targets = new Map<string, PointerDropTarget>();

/** Registers a target under `key` (the element carries it as `data-drop-key`); returns its undo. */
export function registerDropTarget(key: string, target: PointerDropTarget): () => void {
  targets.set(key, target);
  return () => {
    if (targets.get(key) === target) targets.delete(key);
  };
}

/** dnd-kit's overlay box around the lifted card (PageDnd passes it as the overlay's class). */
export const DRAG_LAYER_CLASS = 'drag-layer';
/** What a drag draws under the pointer: never what it is over. */
const DRAG_LAYER = `[data-lifted], .${DRAG_LAYER_CLASS}`;
/** Out of reach: behind a modal (aria-hidden by its focus trap) or inert. */
const HIDDEN = '[inert], [aria-hidden="true"]';
/** What a Radix modal hid around itself (aria-hidden's hideOthers marks each such element). */
const MODAL_HIDDEN = '[data-aria-hidden="true"]:not([inert])';

export interface HitOptions {
  /**
   * The drag comes out of the open modal (the stack sheet, round 2), which has stepped aside:
   * what that modal hid is in reach. Inert parts, and parts the app hid itself, still are not.
   */
  throughModal?: boolean;
}

/** Whether `host` is out of reach: inside something hidden (past the open modal's own hiding). */
function hidden(host: Element, options: HitOptions): boolean {
  for (let el = host.closest(HIDDEN); el; el = el.parentElement?.closest(HIDDEN) ?? null) {
    if (!(options.throughModal && el.matches(MODAL_HIDDEN))) return true;
  }
  return false;
}

/**
 * The topmost element under the point, past the dragged card: what a click there would reach.
 * A dialog, its scrim, a menu or a toast over a target is what the pointer is on.
 */
export function topAt(x: number, y: number): Element | null {
  if (typeof document === 'undefined' || !document.elementsFromPoint) return null;
  return document.elementsFromPoint(x, y).find((el) => !el.closest(DRAG_LAYER)) ?? null;
}

/** The registered target `el` is in (the nearest: a chip in a folder is the chip's), or null. */
export function targetOf(el: Element | null, options: HitOptions = {}): PointerDropTarget | null {
  const host = el?.closest(`[${DROP_KEY}]`);
  if (!host || hidden(host, options)) return null;
  return targets.get(host.getAttribute(DROP_KEY) ?? '') ?? null;
}

/** The target the topmost element under the point is in, or null. */
export function dropTargetAt(
  x: number,
  y: number,
  options: HitOptions = {},
): PointerDropTarget | null {
  return targetOf(topAt(x, y), options);
}

/**
 * The target a pointer drag hovers, kept lit while it stays and let go when it leaves; `end`
 * lets go and returns the last one, for the drop.
 */
export class PointerDropSession {
  private current: { target: PointerDropTarget; mode: PointerDropMode } | null = null;

  /** Moves to `target` (or to none), lighting it for `mode`. */
  hover(target: PointerDropTarget | null, mode: PointerDropMode = 'add'): void {
    const was = this.current;
    if (was?.target === target && was?.mode === mode) return;
    if (was && was.target !== target) was.target.hover(null);
    this.current = target ? { target, mode } : null;
    target?.hover(mode);
  }

  get target(): PointerDropTarget | null {
    return this.current?.target ?? null;
  }

  get mode(): PointerDropMode | null {
    return this.current?.mode ?? null;
  }

  /** Lets go of the lit target and returns it with its mode. */
  end(): { target: PointerDropTarget; mode: PointerDropMode } | null {
    const was = this.current;
    this.current = null;
    was?.target.hover(null);
    return was;
  }
}

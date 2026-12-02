// When the in-page drop shelf shows (WP-10.61). Pure: the controller (shelf.ts) feeds it the
// page's drag events and a clock, and draws what it returns. The shelf shows from the first
// dragover of a drag that can carry something to save until the drag ends: on dragend, on a drop
// anywhere, on Escape and when the drag leaves the window. A drag held still sends no dragover (a
// file from the desktop), so there is no time limit while it lasts. A drag that ended in another
// window sends this page no dragend: the next mouse move on the page (mouse events do not fire
// during a drag) hides the shelf. After dragend it waits END_GRACE_MS for the drop's message from
// the shelf frame. It never changes how the page handles the drag.
import { carriesSomething } from '../../drop/classify';

/**
 * A mouse move this long after the last drag event means no drag is running (it ended elsewhere).
 * Moves just before or after a drag's events are not taken for that.
 */
export const POINTER_QUIET_MS = 500;
/** "Saving…" and the result stay this long after a drop on the shelf. */
export const DONE_MS = 1_500;
/**
 * After dragend the shelf waits this long before it hides: a drop on the shelf (an extension
 * frame) reaches the controller by a message, after the page's dragend.
 */
export const END_GRACE_MS = 1_000;

/** A save whose answer never came (the shelf frame was closed) stops showing after this. */
export const SAVING_MAX_MS = 60_000;

export type ShelfPhase = 'hidden' | 'shown' | 'over' | 'ending' | 'saving' | 'done';

export interface ShelfState {
  phase: ShelfPhase;
  /** The time of the last dragover (or dragenter) on the page. */
  seenAt: number;
  /** The time the shelf phase saving or done started. */
  since: number;
}

export type ShelfEvent =
  | { type: 'dragenter' | 'dragover'; at: number; types: readonly string[] }
  | { type: 'enter-shelf' | 'leave-shelf'; at: number }
  | { type: 'leave-window'; at: number }
  | { type: 'page-drop' | 'dragend' | 'escape'; at: number }
  | { type: 'shelf-drop'; at: number }
  | { type: 'settled'; at: number }
  | { type: 'option-off'; at: number }
  /** A trusted mouse move or press on the page. */
  | { type: 'pointer'; at: number }
  | { type: 'tick'; at: number };

export const HIDDEN: ShelfState = { phase: 'hidden', seenAt: 0, since: 0 };

const hide = (): ShelfState => HIDDEN;

export function nextShelf(state: ShelfState, event: ShelfEvent): ShelfState {
  const busy = state.phase === 'saving' || state.phase === 'done';
  switch (event.type) {
    case 'dragenter':
    case 'dragover':
      if (busy || state.phase === 'ending') return state;
      if (!carriesSomething(event.types)) return state.phase === 'hidden' ? state : hide();
      return {
        ...state,
        phase: state.phase === 'hidden' ? 'shown' : state.phase,
        seenAt: event.at,
      };
    case 'enter-shelf':
      return state.phase === 'shown' || state.phase === 'over'
        ? { ...state, phase: 'over', seenAt: event.at }
        : state;
    case 'leave-shelf':
      return state.phase === 'over' ? { ...state, phase: 'shown', seenAt: event.at } : state;
    case 'shelf-drop':
      return state.phase === 'hidden'
        ? state
        : { phase: 'saving', seenAt: event.at, since: event.at };
    case 'settled':
      return state.phase === 'saving' ? { ...state, phase: 'done', since: event.at } : state;
    case 'dragend':
      if (busy || state.phase === 'hidden') return state;
      return { ...state, phase: 'ending', since: event.at };
    case 'option-off':
      return hide();
    case 'leave-window':
    case 'page-drop':
    case 'escape':
      return busy ? state : hide();
    case 'pointer':
      return (state.phase === 'shown' || state.phase === 'over') &&
        event.at - state.seenAt >= POINTER_QUIET_MS
        ? hide()
        : state;
    case 'tick':
      if (state.phase === 'done' && event.at - state.since >= DONE_MS) return hide();
      if (state.phase === 'ending' && event.at - state.since >= END_GRACE_MS) return hide();
      if (state.phase === 'saving' && event.at - state.since >= SAVING_MAX_MS) return hide();
      return state;
  }
}

/** True while the shelf is on screen. */
export const visible = (state: ShelfState): boolean => state.phase !== 'hidden';

/**
 * The edge the shelf takes: the right edge, else the left, else the bottom, the first where the
 * page shows no drop target of its own (a file input, an editable field, an element marked as a
 * drop zone) under the strip. The strip runs the edge's whole length, so it is probed at a fifth,
 * the middle and four fifths of it. `at(x, y)` is the page element there (elementFromPoint).
 */
export type ShelfEdge = 'right' | 'left' | 'bottom';

/** The strip's depth from its edge, in CSS pixels, and when the pointer is near. */
export const STRIP_PX = 96;
export const STRIP_NEAR_PX = 140;
/** The strip starts to widen when the pointer is this far from it. */
export const APPROACH_PX = 240;

export function pickEdge(
  at: (x: number, y: number) => Element | null,
  width: number,
  height: number,
): ShelfEdge {
  const middle = STRIP_PX / 2;
  const along = [0.2, 0.5, 0.8];
  const probes: [ShelfEdge, [number, number][]][] = [
    ['right', along.map((f) => [width - middle, height * f])],
    ['left', along.map((f) => [middle, height * f])],
    ['bottom', along.map((f) => [width * f, height - middle])],
  ];
  for (const [edge, points] of probes) {
    if (!points.some(([x, y]) => isDropTarget(at(x, y)))) return edge;
  }
  return 'right';
}

/**
 * How near the pointer is to the strip, 0 (APPROACH_PX away or more) to 1 (at it), in steps of a
 * tenth so the frame is restyled only when it changes.
 */
export function reach(
  edge: ShelfEdge,
  x: number,
  y: number,
  width: number,
  height: number,
): number {
  const fromEdge = edge === 'right' ? width - x : edge === 'left' ? x : height - y;
  if (!Number.isFinite(fromEdge)) return 0;
  const gap = Math.max(0, fromEdge - STRIP_PX);
  const near = 1 - Math.min(1, gap / APPROACH_PX);
  return Math.round(near * 10) / 10;
}

const DROP_HINT = /(^|[\s_-])(drop|dropzone|upload|uploader)([\s_-]|$)/i;

/** A page element that likely takes drops itself, or sits inside one. */
export function isDropTarget(el: Element | null): boolean {
  for (let node: Element | null = el, depth = 0; node && depth < 8; depth++) {
    const tag = node.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') return true;
    if (
      node.getAttribute('contenteditable') !== null &&
      node.getAttribute('contenteditable') !== 'false'
    ) {
      return true;
    }
    if (node.hasAttribute('ondrop') || node.hasAttribute('dropzone')) return true;
    const names = `${node.id} ${node.getAttribute('class') ?? ''}`;
    if (DROP_HINT.test(names)) return true;
    node = node.parentElement;
  }
  return false;
}

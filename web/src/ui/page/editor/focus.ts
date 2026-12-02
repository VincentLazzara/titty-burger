// Where the caret goes next on a collection page (WP-10.15): Enter puts it at the start of the
// new block, Backspace at the join, an arrow on the first or last line into the block above or
// below at the same x. The block may not be drawn yet (its row arrives a moment after the edit),
// so a request waits here until the block's editor mounts and takes it.

/** Where in a block the caret goes. */
export type FocusAt =
  | 'start'
  | 'end'
  /** An offset inside the paragraph. */
  | number
  /** The line nearest the edge, at this viewport x. */
  | { x: number; edge: 'first' | 'last' };

export interface FocusRequest {
  at: FocusAt;
  /**
   * What to type once there: a key pressed on the empty page's line, or the keys pressed while a
   * merge or split was on its way, where the KEY characters stand for those keys.
   */
  type?: string;
  /** The pastes made meanwhile, in order: one for each KEY.paste in `type`. */
  pastes?: PasteData[];
}

/** A paste's clipboard: its plain text and HTML. */
export interface PasteData {
  text: string;
  html: string;
}

/** The keys other than text in a FocusRequest's `type`. */
export const KEY = {
  enter: '\n',
  shiftEnter: '\r',
  backspace: '\b',
  delete: '\x7f',
  // AU-5 (audit, 2026-11-29): Tab and a paste made while a split saves are kept too, not dropped.
  tab: '\t',
  shiftTab: '\x0b',
  paste: '\x1a',
} as const;

type Taker = (request: FocusRequest) => void;

const pending = new Map<string, FocusRequest>();
const takers = new Map<string, Taker>();

/** Puts the caret in `blockId` now if its editor is there, else when it mounts. */
export function requestFocus(
  blockId: string,
  at: FocusAt,
  type?: string,
  pastes?: PasteData[],
): void {
  const request: FocusRequest = type === undefined ? { at } : { at, type };
  if (pastes?.length) request.pastes = pastes;
  const take = takers.get(blockId);
  if (take) {
    pending.delete(blockId);
    take(request);
  } else {
    pending.set(blockId, request);
  }
}

/** A block's editor listens; it gets a request made before it mounted at once. */
export function onFocusRequest(blockId: string, take: Taker): () => void {
  takers.set(blockId, take);
  const waiting = pending.get(blockId);
  if (waiting) {
    pending.delete(blockId);
    take(waiting);
  }
  return () => {
    if (takers.get(blockId) === take) takers.delete(blockId);
  };
}

/** Forgets every request (tests). */
export function clearFocusRequests(): void {
  pending.clear();
  takers.clear();
}

/** The text block before or after `blockId` on the page as drawn, or null. */
export function neighborText(
  from: HTMLElement,
  blockId: string,
  dir: 'up' | 'down',
): string | null {
  const page = from.closest('.page-doc') ?? from.ownerDocument;
  const all = [...page.querySelectorAll<HTMLElement>('[data-text-block]')];
  const i = all.findIndex((el) => el.dataset.textBlock === blockId);
  if (i < 0) return null;
  const next = all[dir === 'up' ? i - 1 : i + 1];
  return next?.dataset.textBlock ?? null;
}

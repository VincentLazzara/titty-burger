// The grid's place in the Tab order (audit AU-1 follow-up). The cards are one Tab stop, the
// "roving" pattern: the card the keyboard is on (the anchor, else the first) has tabIndex 0 and
// every other card -1, so Tab enters the grid on a card itself, where the arrows and Delete act on
// cards, and a second Tab reaches that card's action bar; the bars of the other cards are out of
// the Tab order. A surface without this context (a stack's sheet, Home's strips) keeps the cards
// as they were: not Tab stops, their bars reachable.
//
// A focused card that leaves the grid (trashed, archived out of the Inbox, moved) hands the focus
// to the next card, or the previous one at the end, never to the page's body.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from 'react';

/** The id of the grid's Tab stop; undefined outside a grid that has one. */
export const GridTabStop = createContext<string | null | undefined>(undefined);

/**
 * For a card: whether it is the Tab stop, and whether its controls (its action bar, its chips)
 * are in the Tab order: only the stop's, in a grid; all of them elsewhere.
 */
export function useCardTabStop(itemId: string): { stop: boolean; inner: boolean } {
  const stop = useContext(GridTabStop);
  if (stop === undefined) return { stop: false, inner: true };
  return { stop: stop === itemId, inner: stop === itemId };
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';
const KEPT = 'data-roving-tab';

/**
 * Takes the controls inside `root` (a card's action bar, its collection chips) out of the Tab
 * order while `inOrder` is false, and gives each its own tabIndex back when it is true again (a
 * control that was -1 by design stays -1). Menus and tooltips mount later (lazily), so the DOM
 * is watched and the rule applied again. `root` itself is left to its owner.
 */
export function useTabOrderWithin(root: RefObject<HTMLElement | null>, inOrder: boolean): void {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const apply = () => {
      for (const c of el.querySelectorAll<HTMLElement>(FOCUSABLE)) {
        const kept = c.getAttribute(KEPT);
        if (!inOrder) {
          if (kept === null) {
            c.setAttribute(KEPT, c.getAttribute('tabindex') ?? '');
            c.tabIndex = -1;
          } else if (c.tabIndex !== -1) c.tabIndex = -1;
        } else if (kept !== null) {
          c.removeAttribute(KEPT);
          if (kept === '') c.removeAttribute('tabindex');
          else c.setAttribute('tabindex', kept);
        }
      }
    };
    apply();
    if (inOrder || typeof MutationObserver !== 'function') return;
    const watch = new MutationObserver(apply);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [root, inOrder]);
}

/**
 * Hands the focus on when the focused card leaves `stops` (the cards in keyboard order): to the
 * next one still there, else the previous. Only when the focus fell to the body with it.
 */
export function useFocusRescue(stops: readonly { id: string }[], focus: (id: string) => void) {
  const focused = useRef<string | null>(null);
  const before = useRef<readonly { id: string }[]>(stops);
  const focusRef = useRef(focus);
  focusRef.current = focus;

  useEffect(() => {
    const onIn = (e: FocusEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const card = target?.closest('[data-item]');
      if (card) focused.current = card.getAttribute('data-item');
      // A card's menu (a portal) keeps the card it was opened from: its Move to Trash is the card's.
      else if (!target?.closest('[role="menu"]')) focused.current = null;
    };
    document.addEventListener('focusin', onIn);
    return () => document.removeEventListener('focusin', onIn);
  }, []);

  useEffect(() => {
    const was = before.current;
    before.current = stops;
    const id = focused.current;
    if (!id || was === stops) return;
    const kept = new Set(stops.map((s) => s.id));
    if (kept.has(id)) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const at = was.findIndex((s) => s.id === id);
    if (at < 0) return;
    const next =
      was.slice(at + 1).find((s) => kept.has(s.id)) ??
      [...was.slice(0, at)].reverse().find((s) => kept.has(s.id));
    focused.current = null;
    if (next) focusRef.current(next.id);
  }, [stops]);
}

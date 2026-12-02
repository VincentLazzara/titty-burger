// The sidebar's hover intent (2026-11-29, the user: "think of ways to make the hover more fun ...
// Make it have a delay to not be annoying so if we vertically go past a lot at once they all dont
// animate just the last one"; research notes "Bento layout and hover motion/hover.md" §3, §6).
// One timer for the whole list, restarted on every row the pointer or the keyboard reaches: only
// the row it rests on for --hover-intent gets data-play, which sidebar_icons.css turns into its
// icon's motion, and the row loses it when that motion ends, so a motion always finishes and
// plays once per visit. The selected row does not replay on hover; a click plays at once (press
// feedback). Touch, a coarse pointer and reduced motion play nothing. No React state: the hook
// only toggles an attribute, so no row re-renders.
import { useEffect, type RefObject } from 'react';

/** How long the pointer rests on a row before it plays: --hover-intent in styles.css. */
export const HOVER_INTENT_MS = 140;
/** A row whose motion never reports its end (none drawn, or an event lost) stops after this. */
const PLAY_MAX_MS = 1200;
const FINE = '(hover: hover) and (pointer: fine)';
const REDUCE = '(prefers-reduced-motion: reduce)';

const matches = (query: string) => window.matchMedia?.(query).matches ?? false;

/** Keyboard focus, not the focus a click or a closing popover leaves. */
function focusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

/**
 * Plays the hover motion of the row (an element matching `rows`) the pointer or the keyboard
 * settles on inside `nav`, after `delay` ms.
 */
export function useRowSettle(
  nav: RefObject<HTMLElement | null>,
  rows: string,
  delay = HOVER_INTENT_MS,
): void {
  useEffect(() => {
    const root = nav.current;
    if (!root) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: HTMLElement | null = null;
    const ends = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
    const rowOf = (target: EventTarget | null): HTMLElement | null => {
      const row = target instanceof Element ? target.closest<HTMLElement>(rows) : null;
      return row && root.contains(row) ? row : null;
    };
    const stop = (row: HTMLElement) => {
      row.removeAttribute('data-play');
      clearTimeout(ends.get(row));
      ends.delete(row);
    };
    const play = (row: HTMLElement) => {
      if (!matches(FINE) || matches(REDUCE) || row.hasAttribute('data-play')) return;
      row.setAttribute('data-play', '');
      ends.set(
        row,
        setTimeout(() => stop(row), PLAY_MAX_MS),
      );
    };
    // The one timer: a new row restarts it; the same row (moving over its tile and its name)
    // keeps it; no row (a heading, a gap, out of the list) cancels it.
    const arm = (row: HTMLElement | null) => {
      if (row === pending) return;
      clearTimeout(timer);
      pending = row;
      if (!row || row.getAttribute('aria-current') === 'page') return;
      timer = setTimeout(() => {
        if (pending === row) play(row);
      }, delay);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') arm(rowOf(e.target));
    };
    const onLeave = () => arm(null);
    const onFocusIn = (e: FocusEvent) => {
      const row = rowOf(e.target);
      // The element that took the focus decides, the row or a control inside it.
      if (row && e.target instanceof Element && focusVisible(e.target)) arm(row);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!rowOf(e.relatedTarget)) arm(null);
    };
    // A click on the row's link (or its tile): a control beside the row (a tree chevron, the
    // row's menu) is outside it, so it plays nothing.
    const onClick = (e: MouseEvent) => {
      const row = rowOf(e.target);
      if (!row) return;
      clearTimeout(timer);
      pending = row;
      play(row);
    };
    const onEnd = (e: AnimationEvent) => {
      if (!String(e.animationName ?? '').startsWith('glyph-')) return;
      const row = rowOf(e.target);
      if (row) stop(row);
    };
    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('click', onClick);
    root.addEventListener('animationend', onEnd);
    return () => {
      clearTimeout(timer);
      for (const row of [...ends.keys()]) stop(row);
      root.removeEventListener('pointerover', onOver);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('click', onClick);
      root.removeEventListener('animationend', onEnd);
    };
  }, [nav, rows, delay]);
}

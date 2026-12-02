// The rest of the click that opened a surface (round 2 review, 2026-11-29). A card opens its
// overlay on its first click, so the second click of a double-click landed on what the overlay
// drew under the pointer: in a note it selected the word there, and the next key replaced it,
// saved. A surface that opens under the pointer eats the rest of that click run: the presses whose
// click count says they began before it opened (2 and up), until the pointer goes down anew. Its
// own double clicks select as ever. Eaten in the capture phase on window, before any editor's own
// handlers: a prevented mousedown neither moves the focus nor selects a word.
import { useLayoutEffect } from 'react';

const TYPES = ['mousedown', 'mouseup', 'click', 'dblclick'] as const;
/** A run longer than this is a new gesture, whatever its count says. */
const RUN_MS = 1000;

/** Eats the rest of the click run that opened the calling surface (above). */
export function useEatOpeningClicks(): void {
  useLayoutEffect(() => {
    let armed = true;
    const eat = (e: MouseEvent) => {
      if (!armed) return;
      if (e.type === 'mousedown' && e.detail <= 1) {
        armed = false;
        return;
      }
      if (e.detail < 2) return;
      e.preventDefault();
      e.stopPropagation();
    };
    for (const type of TYPES) window.addEventListener(type, eat, true);
    const timer = setTimeout(() => (armed = false), RUN_MS);
    return () => {
      clearTimeout(timer);
      for (const type of TYPES) window.removeEventListener(type, eat, true);
    };
  }, []);
}

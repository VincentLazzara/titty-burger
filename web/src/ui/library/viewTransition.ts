// Stepping between collection pages through a view transition (the user, 2026-11-13: "the
// transition from apartment to bathroom is too quick and feel unnatural. you can add shader
// transitions"). The browser keeps a picture of the page being left and draws the next one live
// (`document.startViewTransition`):
//   deeper  into a collection inside the one shown: the new page opens from where you clicked, in
//           a widening lens;
//   up      to an enclosing one: the parent settles back;
//   across  to a sibling: the new one rises in.
// Each step takes at most --dur-slow, with no blur, and the old page has faded (--dur-fast) before
// the new one comes up, so the two never double-expose (design review 2026-11-13, styles.css).
// Only the main pane is named in the transition, and only while a step runs: the html element
// carries `data-page-shift` from before the browser takes its picture until the step is done, and
// `view-transition-name: scene` applies under it alone, so another transition (the theme's cross-
// fade) never lifts the pane over an open sheet. The sidebar and the backdrop change live
// underneath. Without the API, or with reduced motion, the scene's own entry (scene.ts) plays
// instead. The lens's centre is `--vt-x`, `--vt-y` on the html element while the step runs.
import { useEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { setRouteTransition, type Route } from '@/ui/route';
import type { SceneShift } from './scene';

/** Where the last press was, so a step in opens from it; a keyboard step opens from the top. */
const lastPress = { x: 0, y: 0, at: 0 };
const PRESS_MS = 1500;

export function pageShift(
  prev: Route,
  next: Route,
  ancestors: (id: string) => readonly string[],
): Exclude<SceneShift, 'area'> | null {
  if (prev.scope.kind !== 'collection' || next.scope.kind !== 'collection') return null;
  const from = prev.scope.id;
  const to = next.scope.id;
  if (from === to || next.item || next.page || prev.page) return null;
  if (ancestors(to).includes(from)) return 'deeper';
  if (ancestors(from).includes(to)) return 'up';
  return 'across';
}

type StartViewTransition = (update: () => void) => { finished: Promise<void> };

/**
 * Wraps a step between collection pages in a view transition. Returns a ref that is true while
 * one runs, so the scene's own entry stays still meanwhile.
 */
export function usePageTransitions(
  ancestors: (id: string) => readonly string[],
  pane: RefObject<HTMLElement | null>,
  enabled: boolean,
): RefObject<boolean> {
  const running = useRef(false);
  const latest = useRef(ancestors);
  latest.current = ancestors;

  useEffect(() => {
    const press = (e: PointerEvent) => {
      lastPress.x = e.clientX;
      lastPress.y = e.clientY;
      lastPress.at = performance.now();
    };
    window.addEventListener('pointerdown', press, true);
    return () => window.removeEventListener('pointerdown', press, true);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return setRouteTransition((prev, next, apply) => {
      const start = (
        document as Document & { startViewTransition?: StartViewTransition }
      ).startViewTransition?.bind(document);
      const shift = pageShift(prev, next, latest.current);
      if (!start || !shift || running.current) return apply();
      const root = document.documentElement;
      const box = pane.current?.getBoundingClientRect();
      const recent = performance.now() - lastPress.at < PRESS_MS;
      const x = box && recent ? ((lastPress.x - box.left) / box.width) * 100 : 50;
      const y = box && recent ? ((lastPress.y - box.top) / box.height) * 100 : 18;
      // A press in the sidebar opens the lens from the pane's near edge, not outside it.
      const clamp = (v: number) => `${Math.round(Math.min(92, Math.max(8, v)))}%`;
      root.style.setProperty('--vt-x', clamp(x));
      root.style.setProperty('--vt-y', clamp(y));
      root.dataset.pageShift = shift;
      running.current = true;
      const done = () => {
        running.current = false;
        delete root.dataset.pageShift;
        root.style.removeProperty('--vt-x');
        root.style.removeProperty('--vt-y');
      };
      try {
        start(() => flushSync(apply)).finished.then(done, done);
      } catch {
        done();
        apply();
      }
    });
  }, [enabled, pane]);

  return running;
}

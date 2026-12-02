// Cards on whole device pixels (round 3, v2-grid; the user, 2026-12-01: "There are a lot of little
// visual tears over the cards image when interacted with"). A card whose edge falls between two
// device pixels has every edge, rounded clip and GPU layer of it antialiased. The layouts place
// cards on whole CSS pixels inside their container, but the container itself sits wherever the
// text above it and the pane's padding leave it (y + 0.2 under a 35.2 px title line, x + 0.078 at
// 1440 px before the padding was rounded). So a grid measures where its container starts on the
// page, and draws each box with both edges on the device pixel grid: snapBox. The model keeps its
// own numbers; only where a box is drawn changes.
import { useLayoutEffect, useState, type RefObject } from 'react';

/** `v` CSS px, rounded to the nearest device pixel at `dpr` device pixels per CSS px. */
export function snap(v: number, dpr: number): number {
  const d = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  return Math.round(v * d) / d;
}

/**
 * Where a container starts, as far as the device pixel grid goes: its page position less the
 * nearest device pixel (so within half a device pixel of 0), at `dpr`.
 */
export interface SnapOrigin {
  x: number;
  y: number;
  dpr: number;
}

/** A container on the grid at DPR 1: boxes are drawn where the model puts them. */
export const ON_GRID: SnapOrigin = { x: 0, y: 0, dpr: 1 };

/** The part of a page position past the nearest device pixel. */
export function originOf(x: number, y: number, dpr: number): SnapOrigin {
  return { x: x - snap(x, dpr), y: y - snap(y, dpr), dpr };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The box to draw for a model box inside a container that starts at `origin`: both edges on
 * device pixels, relative to the container again. A box already on the grid comes back as it was.
 */
export function snapBox<B extends Box>(box: B, origin: SnapOrigin): Box {
  const { dpr } = origin;
  const left = snap(origin.x + box.x, dpr);
  const top = snap(origin.y + box.y, dpr);
  const right = snap(origin.x + box.x + box.w, dpr);
  const bottom = snap(origin.y + box.y + box.h, dpr);
  return { x: left - origin.x, y: top - origin.y, w: right - left, h: bottom - top };
}

/**
 * An element's position on the page that scrolling does not change: its box on the screen plus
 * the scroll offset of every element around it. Scroll offsets are whole device pixels, so this
 * has the same fraction as where the element is drawn at any scroll position.
 */
export function pagePosition(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  let x = r.left;
  let y = r.top;
  for (let n = el.parentElement; n; n = n.parentElement) {
    x += n.scrollLeft;
    y += n.scrollTop;
  }
  return { x, y };
}

/** Animations that move `el` now: a finite one on an element around it (a slide, an entrance). */
function movingAround(el: Element): Animation[] {
  if (typeof document.getAnimations !== 'function') return [];
  return document.getAnimations().filter((a) => {
    const effect = a.effect as KeyframeEffect | null;
    if (a.playState !== 'running' || !effect) return false;
    const { target, pseudoElement } = effect;
    if (!target || pseudoElement || target === el || !target.contains(el)) return false;
    const end = effect.getComputedTiming().endTime;
    return typeof end === 'number' && Number.isFinite(end);
  });
}

/** How long after the last change around a container it is measured again. */
export const SETTLE_MS = 100;

const same = (a: SnapOrigin, b: SnapOrigin) =>
  a.dpr === b.dpr && Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4;

/**
 * Where the container `ref` starts against the device pixel grid, kept up to date: measured when
 * it mounts, and again once things settle after anything around it changes size (the window, the
 * text above it, a font that loads) or an attribute (a page that makes room for a tray moves
 * sideways without a size changing), the DPR changes (a zoom, another screen) or an animation
 * that moves it ends. Never measured mid-move: a container that is sliding is measured when the
 * slide ends. Without a DOM to measure (tests), ON_GRID.
 */
export function useSnapOrigin(ref: RefObject<HTMLElement | null>): SnapOrigin {
  const [origin, setOrigin] = useState<SnapOrigin>(ON_GRID);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const measure = () => {
      timer = undefined;
      if (gone || !el.isConnected) return;
      const moving = movingAround(el);
      if (moving.length) {
        Promise.all(moving.map((a) => a.finished.catch(() => undefined))).then(schedule);
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const { x, y } = pagePosition(el);
      const next = originOf(x, y, dpr);
      setOrigin((prev) => (same(prev, next) ? prev : next));
    };
    function schedule() {
      if (gone) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(measure, SETTLE_MS);
    }
    measure();
    window.addEventListener('resize', schedule);
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.addEventListener?.('loadingdone', schedule);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(schedule);
      for (let n: Element | null = el; n; n = n.parentElement) observer.observe(n);
    }
    let attributes: MutationObserver | undefined;
    if (typeof MutationObserver === 'function') {
      attributes = new MutationObserver(schedule);
      for (let n: Element | null = el.parentElement; n; n = n.parentElement)
        attributes.observe(n, { attributes: true });
    }
    // A zoom or another screen changes the DPR without resizing anything in CSS pixels.
    let query: MediaQueryList | undefined;
    const watchDpr = () => {
      query?.removeEventListener('change', onDpr);
      if (typeof window.matchMedia !== 'function') return;
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener('change', onDpr);
    };
    function onDpr() {
      watchDpr();
      schedule();
    }
    watchDpr();
    return () => {
      gone = true;
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener('resize', schedule);
      fonts?.removeEventListener?.('loadingdone', schedule);
      observer?.disconnect();
      attributes?.disconnect();
      query?.removeEventListener('change', onDpr);
    };
  }, [ref]);
  return origin;
}

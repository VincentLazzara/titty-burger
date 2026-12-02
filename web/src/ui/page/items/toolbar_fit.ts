// A row header's toolbar beside its title (WP-10.15; the review of 2026-11-07: "a blank band under
// the title"). The toolbar shows under the pointer only, so when it went to its own line under a
// long title it left an empty band there. Now the header folds it into its one "Row options"
// button when the full toolbar would not fit beside the title, and when even that goes under the
// title it is shown there, so the line it takes is never blank. Measured with one observer.
import { useLayoutEffect, useRef, type RefObject } from 'react';

export interface FitInput {
  /** The header's width for its content. */
  room: number;
  /** The title line's own width (title, count, badge, "Add a subtitle"). */
  title: number;
  /** The full toolbar's width, and the folded one's. */
  full: number;
  compact: number;
  /** The gap between the title and the toolbar. */
  gap: number;
}

export function toolbarFit({ room, title, full, compact, gap }: FitInput): {
  fold: boolean;
  wrapped: boolean;
} {
  const fold = title + gap + full > room;
  return { fold, wrapped: fold && title + gap + compact > room };
}

const px = (v: string) => parseFloat(v) || 0;

/**
 * The width of the boxes on the first line of `line`, from the first one's left edge to the last
 * one's right ("Add a subtitle" goes to a line of its own on a phone, and does not count).
 */
function lineWidth(line: Element): number {
  const kids = [...line.children].filter((c) => (c as HTMLElement).offsetParent !== null);
  if (!kids.length) return 0;
  const first = kids[0].getBoundingClientRect();
  let right = first.right;
  for (const k of kids) {
    const r = k.getBoundingClientRect();
    if (r.top < first.bottom) right = Math.max(right, r.right);
  }
  // A title clipped to the header (it can shrink) is as wide as its text.
  const clipped = Math.max(0, line.scrollWidth - line.clientWidth);
  return right - first.left + clipped;
}

/**
 * Sets `data-fold` and `data-wrapped` on the header (styles.css folds and shows the toolbar).
 * The two toolbars' widths are kept from when each was last drawn: a folded one has no width.
 */
export function useToolbarFit(header: RefObject<HTMLElement | null>): void {
  const widths = useRef({ full: 0, compact: 0 });
  const ro = useRef<ResizeObserver | null>(null);
  const measure = useRef<() => void>(() => {});
  measure.current = () => {
    const el = header.current;
    if (!el) return;
    const line = el.querySelector('.page-row-title-line');
    const full = el.querySelector<HTMLElement>('.page-row-tools-full');
    const compact = el.querySelector<HTMLElement>('.page-row-tools-compact');
    if (!line || !full || !compact) return;
    if (full.offsetWidth) widths.current.full = full.offsetWidth;
    if (compact.offsetWidth) widths.current.compact = compact.offsetWidth;
    const css = getComputedStyle(el);
    const room = el.clientWidth - px(css.paddingLeft) - px(css.paddingRight);
    const { full: fw, compact: cw } = widths.current;
    // Nothing drawn yet: leave it to the CSS.
    if (!room || (!fw && !cw)) {
      el.removeAttribute('data-fold');
      el.removeAttribute('data-wrapped');
      return;
    }
    const title = lineWidth(line);
    const gap = px(css.columnGap);
    if (!fw) {
      // A narrow header folds by its own rule (styles.css): it is not folded here, or a header
      // that widens later would stay folded. It still says when the folded toolbar went under the
      // title, where it lines up with the cards (phase-10 QA 2).
      el.removeAttribute('data-fold');
      el.toggleAttribute('data-wrapped', title + gap + cw > room);
      return;
    }
    const fit = toolbarFit({ room, title, full: fw, compact: cw || fw, gap });
    el.toggleAttribute('data-fold', fit.fold);
    el.toggleAttribute('data-wrapped', fit.wrapped);
  };
  // One observer for the header (made when it appears: a section may draw it later) and its title
  // line's boxes, whose width changes while a title is typed. After a render, a measure only when
  // the line changed (a box came or went, its text changed): a render that changed nothing there
  // forces no layout. A box that left the line is let go, so a detached node is not held.
  const watched = useRef<Element | null>(null);
  const boxes = useRef<Element[]>([]);
  const text = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = header.current;
    let dirty = false;
    if (watched.current !== el) {
      ro.current?.disconnect();
      ro.current = null;
      boxes.current = [];
      text.current = null;
      watched.current = el;
      dirty = true;
      if (el && typeof ResizeObserver !== 'undefined') {
        ro.current = new ResizeObserver(() => measure.current());
        ro.current.observe(el);
      }
    }
    const line = el?.querySelector('.page-row-title-line');
    const now = line ? [...line.children] : [];
    for (const k of boxes.current) if (!now.includes(k)) ro.current?.unobserve(k);
    for (const k of now) if (!boxes.current.includes(k)) ro.current?.observe(k);
    if (now.length !== boxes.current.length || now.some((k, i) => k !== boxes.current[i])) {
      dirty = true;
    }
    boxes.current = now;
    const words = line?.textContent ?? null;
    if (words !== text.current) dirty = true;
    text.current = words;
    if (dirty) measure.current();
  });
  useLayoutEffect(
    () => () => {
      ro.current?.disconnect();
      ro.current = null;
      watched.current = null;
      boxes.current = [];
    },
    [],
  );
}

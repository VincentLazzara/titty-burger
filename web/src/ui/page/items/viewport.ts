// Where the library's scroll area shows a container of a collection page (WP-10.15), for drawing
// only the cards near it. As the library's useViewport, it measures on a scroll and when the
// scroll area or the container resizes; it also measures when anything between the two resizes,
// because the container then moves on the page without a scroll or a resize of its own (a row
// above it switched from a gallery to one line, a text block grew).
import { useEffect, useState, type RefObject } from 'react';
import type { Viewport } from '@/ui/library/useViewport';

export function useFieldViewport(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
): Viewport {
  const [v, setV] = useState<Viewport>({ top: 0, height: 800, width: 900 });
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const offset =
        inner.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      const next = {
        top: el.scrollTop - offset,
        height: el.clientHeight,
        width: inner.clientWidth,
      };
      setV((old) =>
        old.top === next.top && old.height === next.height && old.width === next.width ? old : next,
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    ro.observe(inner);
    for (let up = inner.parentElement; up && up !== el; up = up.parentElement) ro.observe(up);
    return () => {
      el.removeEventListener('scroll', schedule);
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller, content]);
  return v;
}

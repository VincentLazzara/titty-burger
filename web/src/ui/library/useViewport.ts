// The scroll position and size of the library's scroll area, for virtualized views.
import { useEffect, useState, type RefObject } from 'react';

export interface Viewport {
  top: number;
  height: number;
  width: number;
}

export function useViewport(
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
      setV({ top: el.scrollTop - offset, height: el.clientHeight, width: inner.clientWidth });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    ro.observe(inner);
    return () => {
      el.removeEventListener('scroll', schedule);
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller, content]);
  return v;
}

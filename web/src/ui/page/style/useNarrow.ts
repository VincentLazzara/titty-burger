// Whether the window is phone width (WP-10.15): the inspector is a bottom sheet there, so the
// Style panel's popovers open above their field instead of beside the rail.
import { useEffect, useRef, useState } from 'react';

const QUERY = '(max-width: 767px)';

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof matchMedia === 'function' && matchMedia(QUERY).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(QUERY);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * Where a Style panel popover opens: beside the inspector rail (clear of it, level with its field),
 * or above the field on a phone. Call `measure` when it opens; `ref` goes on its trigger.
 */
export function useFieldPlacement() {
  const narrow = useNarrow();
  const ref = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState(22);
  const measure = () => {
    const el = ref.current;
    const rail = el?.closest('[data-inspector]');
    if (!el || !rail) return;
    const gap = el.getBoundingClientRect().left - rail.getBoundingClientRect().left;
    setOffset(Math.max(8, Math.round(gap + 14)));
  };
  const content = narrow
    ? { side: 'top' as const, align: 'center' as const, sideOffset: 8 }
    : { side: 'left' as const, align: 'start' as const, sideOffset: offset };
  return { ref, measure, content };
}

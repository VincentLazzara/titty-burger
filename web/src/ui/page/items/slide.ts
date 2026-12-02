// A card's slide to its new place (WP-10.15): left and top take the new place at once, so dnd-kit
// and the arrow keys read the layout there (dnd/cells.ts), and the card is drawn moving there with
// a translate from where it was drawn (FLIP), which the compositor runs without a layout per frame.
// A slide that starts while another runs starts from where the card is drawn at that moment, so a
// card that changes its mind mid-drag never jumps. With reduced motion cards move at once.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { CSS_EASE_OUT, CSS_EASE_SPRING } from '@/ui/kit/motion';

// The page's --ease-out and --ease-spring (styles.css), for the Web Animations API.
const EASE_OUT = CSS_EASE_OUT;
const EASE_SPRING = CSS_EASE_SPRING;

const reduced = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The translate a running slide draws the element at now, in px. */
function drawnOffset(el: HTMLElement): { x: number; y: number } {
  const value = getComputedStyle(el).translate;
  if (!value || value === 'none') return { x: 0, y: 0 };
  const [x = '0', y = '0'] = value.split(/\s+/);
  const px = (v: string) => (v.endsWith('px') ? parseFloat(v) || 0 : 0);
  return { x: px(x), y: px(y) };
}

export function useSlide(
  ref: RefObject<HTMLElement | null>,
  x: number,
  y: number,
  spring: boolean,
): void {
  const last = useRef<{ x: number; y: number } | null>(null);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const before = last.current;
    last.current = { x, y };
    if (!el || !before || (before.x === x && before.y === y)) return;
    if (typeof el.animate !== 'function' || reduced()) return;
    const now = running.current ? drawnOffset(el) : { x: 0, y: 0 };
    running.current?.cancel();
    const dx = before.x + now.x - x;
    const dy = before.y + now.y - y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
      running.current = null;
      return;
    }
    const slide = el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], {
      duration: spring ? 460 : 260,
      easing: spring ? EASE_SPRING : EASE_OUT,
    });
    running.current = slide;
    slide.onfinish = () => {
      if (running.current === slide) running.current = null;
    };
  }, [ref, x, y, spring]);
  useLayoutEffect(
    () => () => {
      running.current?.cancel();
    },
    [],
  );
}

// A strip that scrolls sideways (WP-10.23, contract C12; audit #20, #40): snap points, a 32 px
// fade at each edge where more continues, and keycap arrow discs that show on hover or focus
// within, only under a fine pointer (a touch screen swipes). The arrow keys scroll it, or move
// along its items when one of them has the focus. Used by Home's collections strip, pins, film
// rolls, the style gallery and the page strips.
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { FINE_POINTER, matches, REDUCED_MOTION, useMedia } from './pointer';
import '@/styles/layout.css';

export interface EdgeScrollerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** What the strip holds, for screen readers. */
  label: string;
  /** Items snap to the strip's start (default on). */
  snap?: boolean;
  /** Space between items, in px. */
  gap?: number;
  className?: string;
  /** Classes of the scrolling track. */
  trackClassName?: string;
  children: ReactNode;
}

interface Edges {
  start: boolean;
  end: boolean;
}

export function EdgeScroller({
  label,
  snap = true,
  gap = 12,
  className,
  trackClassName,
  children,
  ...rest
}: EdgeScrollerProps) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edges>({ start: false, end: false });
  const fine = useMedia(FINE_POINTER);

  const measure = useCallback(() => {
    const el = track.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = { start: el.scrollLeft > 2, end: el.scrollLeft < max - 2 };
    setEdges((old) => (old.start === next.start && old.end === next.end ? old : next));
  }, []);

  useEffect(() => {
    const el = track.current;
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    }
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [measure, children]);

  const scroll = (dir: -1 | 1) => {
    const el = track.current;
    if (!el) return;
    el.scrollBy({
      left: dir * Math.max(160, el.clientWidth * 0.8),
      behavior: matches(REDUCED_MOTION) ? 'auto' : 'smooth',
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    rest.onKeyDown?.(e);
    if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const el = track.current;
    if (!el) return;
    const dir = e.key === 'ArrowLeft' ? -1 : 1;
    if (e.target === el) {
      e.preventDefault();
      scroll(dir);
      return;
    }
    // Focus on an item: the next item along takes it (and scrolls into view).
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;
    const items = Array.from(el.children) as HTMLElement[];
    const at = items.findIndex((c) => c.contains(target));
    const next = items[at + dir];
    const focusable =
      next &&
      (next.matches('a, button, [tabindex]')
        ? next
        : next.querySelector<HTMLElement>('a, button, [tabindex]:not([tabindex="-1"])'));
    if (focusable) {
      e.preventDefault();
      focusable.focus();
      focusable.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  };

  return (
    <div
      {...rest}
      data-edge-scroller=""
      data-fade-start={edges.start ? '' : undefined}
      data-fade-end={edges.end ? '' : undefined}
      className={cn('edge-scroller', className)}
      onKeyDown={onKeyDown}
    >
      <div
        ref={track}
        role="group"
        aria-label={label}
        tabIndex={0}
        className={cn('edge-scroller-track', trackClassName)}
        style={{ gap, scrollSnapType: snap ? 'x mandatory' : 'none' }}
      >
        {children}
      </div>
      {fine && (
        <>
          <EdgeArrow dir={-1} hidden={!edges.start} onClick={() => scroll(-1)} />
          <EdgeArrow dir={1} hidden={!edges.end} onClick={() => scroll(1)} />
        </>
      )}
    </div>
  );
}

function EdgeArrow({ dir, hidden, onClick }: { dir: -1 | 1; hidden: boolean; onClick(): void }) {
  const Icon = dir < 0 ? ChevronLeft : ChevronRight;
  const label = dir < 0 ? t('page.strip.back') : t('page.strip.more');
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-hidden={hidden || undefined}
      data-side={dir < 0 ? 'start' : 'end'}
      data-hidden={hidden ? '' : undefined}
      className="edge-arrow press-in"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <Icon className="size-4" aria-hidden strokeWidth={2.25} />
    </button>
  );
}

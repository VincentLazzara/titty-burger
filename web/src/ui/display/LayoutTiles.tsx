// The Layout panel's five tiles (07 §4.4; F12 addendum): a schematic of each layout, a radio
// group the arrow keys move through. Each schematic is a stencil: the tile's plate with the
// layout's shapes cut out of it, so the fill under it shows through. The chosen tile's fill is
// iridescent and its label an accent pill; the others are grey.
import { useRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { LAYOUTS, type Layout } from './settings';

type Rect = readonly [x: number, y: number, w: number, h: number, r?: number];

const W = 112;
const H = 72;

/** The shapes of each layout's schematic, in a 112 × 72 box. */
const SHAPES: Record<Layout, readonly Rect[]> = {
  grid: [0, 1, 2, 3].flatMap((c) => [
    [10 + c * 24, 10, 20, 20, 3],
    [13 + c * 24, 32.5, 12, 2, 1],
    [10 + c * 24, 39, 20, 20, 3],
    [13 + c * 24, 61.5, 12, 2, 1],
  ]) as Rect[],
  masonry: [
    [10, 10, 28, 22, 3],
    [10, 36, 28, 26, 3],
    [42, 10, 28, 12, 3],
    [42, 26, 28, 20, 3],
    [42, 50, 28, 12, 3],
    [74, 10, 28, 30, 3],
    [74, 44, 28, 18, 3],
  ],
  justified: [
    [10, 10, 34, 15, 2.5],
    [48, 10, 22, 15, 2.5],
    [74, 10, 28, 15, 2.5],
    [10, 28.5, 20, 15, 2.5],
    [34, 28.5, 40, 15, 2.5],
    [78, 28.5, 24, 15, 2.5],
    [10, 47, 28, 15, 2.5],
    [42, 47, 26, 15, 2.5],
  ],
  list: [0, 1, 2, 3].flatMap((r) => [
    [10, 10 + r * 13.5, 10, 10, 2.5],
    [25, 13 + r * 13.5, r % 2 ? 46 : 58, 4, 2],
    [88, 13 + r * 13.5, 14, 4, 2],
  ]) as Rect[],
  film: [
    ...Array.from({ length: 11 }, (_, i): Rect => [11 + i * 8.4, 13, 4, 3, 1]),
    ...[0, 1, 2, 3].map((i): Rect => [10 + i * 24, 20, 20, 32, 2]),
    ...Array.from({ length: 11 }, (_, i): Rect => [11 + i * 8.4, 56, 4, 3, 1]),
  ],
};

function rounded([x, y, w, h, r = 0]: Rect): string {
  if (!r) return `M${x},${y}h${w}v${h}h${-w}z`;
  return (
    `M${x + r},${y}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}` +
    `a${r},${r} 0 0 1 ${-r},${r}h${-(w - 2 * r)}a${r},${r} 0 0 1 ${-r},${-r}` +
    `v${-(h - 2 * r)}a${r},${r} 0 0 1 ${r},${-r}z`
  );
}

/** The plate with the layout's shapes cut out (even-odd), drawn over the tile's fill. */
export function stencil(layout: Layout): string {
  return `M0,0h${W}v${H}h${-W}z` + SHAPES[layout].map(rounded).join('');
}

export function LayoutTiles({
  value,
  onChange,
  label,
  options = LAYOUTS,
}: {
  value: Layout;
  onChange(layout: Layout): void;
  label: string;
  /** The layouts the view offers (Auctions has no Film). */
  options?: readonly Layout[];
}) {
  const group = useRef<HTMLDivElement>(null);
  const LIST = options;
  const move = (e: KeyboardEvent) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : e.key === 'Home'
            ? -LIST.length
            : e.key === 'End'
              ? LIST.length
              : 0;
    if (!step) return;
    e.preventDefault();
    const at = LIST.indexOf(value);
    const next =
      Math.abs(step) > 1
        ? LIST[step < 0 ? 0 : LIST.length - 1]
        : LIST[(at + step + LIST.length) % LIST.length];
    onChange(next);
    requestAnimationFrame(() =>
      group.current?.querySelector<HTMLElement>(`[data-layout-tile="${next}"]`)?.focus(),
    );
  };
  return (
    <div ref={group} role="radiogroup" aria-label={label} className="layout-tiles" onKeyDown={move}>
      {LIST.map((layout) => {
        const on = layout === value;
        return (
          <button
            key={layout}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-layout-tile={layout}
            data-selected={on ? '' : undefined}
            className="layout-tile press-in"
            onClick={() => onChange(layout)}
          >
            <span className="layout-tile-art" aria-hidden>
              <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
                <path d={stencil(layout)} fillRule="evenodd" />
              </svg>
            </span>
            <span className={cn('layout-tile-label', on && 'is-on')}>{t(`layout.${layout}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

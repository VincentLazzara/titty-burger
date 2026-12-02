// The card under the pointer while it is dragged (WP-10.15, ADR-0013 §3; the user, 2026-11-07, of
// Bleep: "the grabbed card lifts and follows the cursor"). It rises a little, tilts, casts a deep
// shadow and leans into the way it moves on a spring; a selection drags as a stack with its
// count. It keeps the shape of its layout (a list line, a film frame, a tile, a library card)
// and takes the size and shape of the slot it would drop into, around the point that was grabbed,
// so it stays under the pointer, easing from the size it had (it never starts its lift again). On the drop it settles flat again while dnd-kit flies it into
// its new place. Over a collection outside the page (a sidebar row, 2026-11-29) it shrinks to a
// token beside the pointer, so the row it would drop on shows lit. It is hidden from assistive
// tech (a copy of the card; the live region speaks for the drag). With reduced motion it neither
// tilts, leans nor eases between sizes or places.
import type { Row } from '@saver/extension/sync/merge';
import { animate, motion, useMotionValue, useReducedMotion, useSpring } from 'motion/react';
import { useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { t } from '@/messages/t';
import { Card } from '@/ui/library/Card';
import { Tile, type TileVariant } from '../items/Tile';
import type { Slot } from './slot';
import { DroppingContext } from './state';
import { easeLayout, easeOut } from '@/ui/kit/motion';

const noop = () => {};

/** The longest side of the card while it waits beside the pointer, and its gap from it. */
export const ASIDE_SIZE = 96;
const ASIDE_GAP = 14;

const CORNERS = [
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
] as const;

/**
 * Gives a selection's sheets the corners of the frame they lie behind (d2-drag, V1g): a catalog
 * card is 1.6 times rounder than a card, a film frame 3 px, a list line 2 px more, so one radius
 * for every sheet poked out at a catalog card's corners. Read from the frame as drawn, so a frame
 * whose shape changes with the slot it would drop into keeps its sheets matched.
 */
function matchSheets(root: HTMLElement | null) {
  const frame = root?.querySelector<HTMLElement>('.page-lifted-card .card-frame');
  if (!root || !frame) return;
  const drawn = getComputedStyle(frame);
  for (const sheet of root.querySelectorAll<HTMLElement>('.page-lifted-sheet'))
    for (const corner of CORNERS) sheet.style[corner] = drawn[corner];
}

/** The card's shape shrunk to a token beside the pointer, keeping its proportions. */
export function asideSlot(shape: Slot): Slot {
  const k = Math.min(1, ASIDE_SIZE / Math.max(shape.width, shape.height, 1));
  return { ...shape, width: Math.round(shape.width * k), height: Math.round(shape.height * k) };
}

export function LiftedCard({
  item,
  count,
  width,
  height,
  natural,
  variant = 'tile',
  fitted = false,
  target = null,
  grab = { x: 0.5, y: 0.5 },
  aside = false,
}: {
  item: Row;
  count: number;
  /** The size it was picked up at (media height for a tile, the whole card for masonry). */
  width: number;
  height: number;
  /** A masonry card (the library's Card), else a row tile. */
  natural: boolean;
  /** The tile shape of the container it comes from. */
  variant?: TileVariant;
  /** That container sizes a note's tile to its words (Tile `fitted`). */
  fitted?: boolean;
  /** The slot it would drop into; null keeps the size it was picked up at. */
  target?: Slot | null;
  /** The grabbed point, as fractions of the card picked up. */
  grab?: { x: number; y: number };
  /** Over a collection outside the page: a token below and right of the pointer. */
  aside?: boolean;
}) {
  const dropping = useContext(DroppingContext);
  const reduce = useReducedMotion();
  const lean = useSpring(0, { stiffness: 320, damping: 24, mass: 0.6 });
  useEffect(() => {
    if (reduce) return;
    let lastX: number | null = null;
    let lastT = 0;
    let idle = 0;
    const move = (e: PointerEvent | TouchEvent) => {
      const x = 'touches' in e ? (e.touches[0]?.clientX ?? null) : e.clientX;
      if (x === null) return;
      const now = performance.now();
      if (lastX !== null && now > lastT) {
        const v = (x - lastX) / (now - lastT);
        lean.set(Math.max(-7, Math.min(7, v * 4.5)));
      }
      lastX = x;
      lastT = now;
      window.clearTimeout(idle);
      idle = window.setTimeout(() => lean.set(0), 90);
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('touchmove', move);
      window.clearTimeout(idle);
    };
  }, [lean, reduce]);
  useEffect(() => {
    if (dropping) lean.set(0);
  }, [dropping, lean]);

  const own: Slot = { width, height, variant, natural, fitted };
  const shape: Slot = aside ? asideSlot(target ?? own) : (target ?? own);
  // A new slot: the card takes its size at once and is drawn from the size it had on the screen
  // (FLIP: the scale it was at, mid-ease too), easing to it without overshoot. Nothing remounts,
  // so the lift (its rise and tilt) stays as it is and does not spring again: no wobble.
  const scaleX = useMotionValue(1);
  const scaleY = useMotionValue(1);
  const drawn = useRef({ width: shape.width, height: shape.height });
  useLayoutEffect(() => {
    const was = drawn.current;
    drawn.current = { width: shape.width, height: shape.height };
    if (was.width === shape.width && was.height === shape.height) return;
    const fromX = (was.width * scaleX.get()) / shape.width;
    const fromY = (was.height * scaleY.get()) / shape.height;
    scaleX.set(fromX);
    scaleY.set(fromY);
    if (reduce) {
      scaleX.set(1);
      scaleY.set(1);
      return;
    }
    const ease = { type: 'spring', stiffness: 420, damping: 40, mass: 0.7 } as const;
    const runs = [animate(scaleX, 1, ease), animate(scaleY, 1, ease)];
    return () => runs.forEach((r) => r.stop());
  }, [shape.width, shape.height, reduce, scaleX, scaleY]);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (count > 1) matchSheets(body.current);
  }, [count, shape.variant, shape.natural, shape.fitted, shape.width, shape.height]);
  const gx = Math.min(1, Math.max(0, grab.x));
  const gy = Math.min(1, Math.max(0, grab.y));
  // Shifted so the grabbed point stays under the pointer (aside: the token's corner just past
  // it); on the drop it lines up with the slot dnd-kit flies the overlay to.
  const shift = aside
    ? { x: gx * width + ASIDE_GAP, y: gy * height + ASIDE_GAP }
    : { x: gx * (width - shape.width), y: gy * (height - shape.height) };
  const origin = aside ? '0% 0%' : `${gx * 100}% ${gy * 100}%`;
  const lifted = !dropping;
  return (
    <motion.div
      data-lifted=""
      data-aside={aside ? '' : undefined}
      // A picture of the card being dragged: the card itself keeps its name, and dnd-kit's live
      // region says where it is and what letting go does (PageDnd's announcements).
      aria-hidden
      className="page-lifted relative"
      style={{ width: shape.width, height: shape.height, transformOrigin: origin }}
      initial={false}
      animate={dropping ? { x: 0, y: 0 } : shift}
      transition={
        reduce ? { duration: 0 } : dropping ? easeLayout : aside ? easeOut : { duration: 0 }
      }
    >
      <motion.div
        className="relative size-full"
        style={{ transformOrigin: origin, scaleX, scaleY }}
      >
        <motion.div
          ref={body}
          className="relative size-full"
          style={{ transformOrigin: origin }}
          initial={{ scale: 1, rotate: 0 }}
          animate={
            reduce
              ? { scale: 1, rotate: 0 }
              : lifted
                ? { scale: 1.04, rotate: -1.5 }
                : { scale: 1, rotate: 0 }
          }
          transition={{ type: 'spring', stiffness: 420, damping: 26, mass: 0.7 }}
        >
          {count > 1 && (
            <>
              <span aria-hidden className="page-lifted-sheet" style={{ rotate: '5deg' }} />
              <span aria-hidden className="page-lifted-sheet" style={{ rotate: '-3.5deg' }} />
            </>
          )}
          <motion.div
            className="page-lifted-card relative size-full"
            data-dropping={dropping ? '' : undefined}
            style={{ rotate: lean }}
          >
            {shape.natural ? (
              <Card
                item={item}
                width={shape.width}
                height={shape.height}
                selected={false}
                onPointer={noop}
                onOpen={noop}
              />
            ) : (
              <Tile
                item={item}
                width={shape.width}
                height={shape.height}
                media={shape.height}
                fitted={shape.fitted}
                variant={shape.variant}
                captions={false}
                selected={false}
                onPointer={noop}
                onOpen={noop}
              />
            )}
          </motion.div>
          {count > 1 && (
            <motion.span
              initial={{ scale: 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: 'spring', stiffness: 500, damping: 22 }}
              className="absolute -top-2.5 -right-2.5 z-10 grid h-7 min-w-7 place-items-center rounded-full bg-mark px-2 text-[12.5px] font-semibold text-white tabular-nums shadow-[0_4px_14px_-2px_rgb(0_0_0/0.35)] ring-[2.5px] ring-surface"
              aria-label={t('page.drag.count', { count })}
            >
              {count}
            </motion.span>
          )}
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

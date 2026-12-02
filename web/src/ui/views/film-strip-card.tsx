// FilmStripCard from opensourceui.in (https://opensourceui.in/components/film-strip), MIT,
// © 2026 Bidyut Kundu (web/THIRD_PARTY_NOTICES.md). Adapted for the web library (WP-10.7): plain
// <img> instead of next/image; frames are library items with their own content; the strip
// scrolls sideways and its sprocket holes run along the top and bottom edges, so a roll can hold
// any number of frames; a frame opens its item and shows the selection. Frames rise and brighten
// under the pointer and show their title (WP-10.13). The strip sits in an EdgeScroller (WP-10.23,
// audit #20): soft edges where it continues, arrows under a fine pointer, the arrow keys.
import type { Row } from '@saver/extension/sync/merge';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useCardDragProps } from '@/ui/library/drag';
import { EdgeScroller } from '@/ui/layout/EdgeScroller';

export interface Frame {
  key: string;
  content: ReactNode;
  label?: string;
  selected?: boolean;
  onOpen?: () => void;
  onPointer?: (e: React.MouseEvent) => void;
  onActivate?: (e: React.MouseEvent) => void;
  /** The frame's item and the selection: the frame drags them (C13). */
  drag?: { item: Row; selection: ReadonlySet<string> };
}

export type FilmStripCardProps = Readonly<
  {
    frames: Frame[];
    label?: string;
    /** Frame size in px (width; height is 1.25×). */
    frameWidth?: number;
    footer?: ReactNode;
  } & ComponentPropsWithoutRef<'div'>
>;

const HOLE_PITCH = 18;

function Sprockets({ count, className }: { count: number; className: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-x-0 flex h-3 justify-between px-2',
        className,
      )}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="my-auto h-1.5 w-2 rounded-sm bg-neutral-700" />
      ))}
    </div>
  );
}

export const FilmStripCard = forwardRef<HTMLDivElement, FilmStripCardProps>(
  ({ className, frames, label, frameWidth = 112, footer, ...props }, ref) => {
    const width = frames.length * (frameWidth + 4) + 32;
    const holes = Math.max(8, Math.round(width / HOLE_PITCH));
    return (
      <div ref={ref} data-slot="film-strip-card" className={cn('font-mono', className)} {...props}>
        {label && (
          <p className="mb-2 text-[10px] tracking-widest text-neutral-400 uppercase">{label}</p>
        )}
        <EdgeScroller label={label ?? ''} snap={false} gap={0} className="w-fit max-w-full">
          <div
            className="relative rounded-sm bg-neutral-900 px-4 py-4 shadow-lg"
            style={{ width: Math.max(width, 0) }}
          >
            <Sprockets count={holes} className="top-0.5" />
            <Sprockets count={holes} className="bottom-0.5" />
            <div className="flex gap-1">
              {frames.map((frame, frameNumber) =>
                frame.drag ? (
                  <DraggableFrame
                    key={frame.key}
                    frame={frame}
                    drag={frame.drag}
                    number={frameNumber}
                    frameWidth={frameWidth}
                  />
                ) : (
                  <FrameBox
                    key={frame.key}
                    frame={frame}
                    number={frameNumber}
                    frameWidth={frameWidth}
                  />
                ),
              )}
              {footer}
            </div>
          </div>
        </EdgeScroller>
      </div>
    );
  },
);

FilmStripCard.displayName = 'FilmStripCard';

function DraggableFrame({
  drag,
  ...props
}: {
  frame: Frame;
  drag: NonNullable<Frame['drag']>;
  number: number;
  frameWidth: number;
}) {
  const dragProps = useCardDragProps(drag.item, drag.selection);
  return <FrameBox {...props} dragProps={dragProps} />;
}

function FrameBox({
  frame,
  number,
  frameWidth,
  dragProps,
}: {
  frame: Frame;
  number: number;
  frameWidth: number;
  dragProps?: object;
}) {
  return (
    <div
      {...dragProps}
      role="option"
      aria-selected={frame.selected ?? false}
      aria-label={frame.label}
      data-item={frame.key}
      tabIndex={-1}
      onMouseDown={frame.onPointer}
      onClick={frame.onActivate}
      onDoubleClick={frame.onOpen}
      className={cn(
        'film-frame group/frame relative shrink-0 cursor-pointer overflow-hidden border-2 border-neutral-800 bg-neutral-800 outline-none hover:border-neutral-600 focus-visible:border-neutral-400',
        frame.selected && 'border-mark hover:border-mark',
      )}
      style={{ width: frameWidth, height: Math.round(frameWidth * 1.25) }}
    >
      {frame.content}
      {frame.label && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 -translate-y-full truncate bg-gradient-to-b from-black/80 to-black/40 px-1.5 py-1 font-sans text-[10px] leading-tight text-white opacity-0 transition-[opacity,transform] duration-(--dur,200ms) ease-(--ease-out) group-hover/frame:translate-y-0 group-hover/frame:opacity-100 group-focus-visible/frame:translate-y-0 group-focus-visible/frame:opacity-100 motion-reduce:translate-y-0"
        >
          {frame.label}
        </span>
      )}
      <span className="absolute bottom-0.5 left-0.5 bg-black/60 px-1 text-[8px] text-white">
        {String(number + 1).padStart(2, '0')}
      </span>
    </div>
  );
}

// The faces of words on paper (07 §4.5): the notepad (Home's note face), the journal page and the
// sticky note. Each line's count comes from layout.ts and every block is set at that height, so
// the face is as tall as the masonry counted. Recipes after opensourceui.in's notepad-card,
// journal-writing-card and sticky-note-polaroid-frame (MIT, © 2026 Bidyut Kundu), on Saver tokens.
import type { Row } from '@saver/extension/sync/merge';
import { Bookmark, Check } from 'lucide-react';
import type { CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { shortDay } from '@/ui/library/format';
import { faceKind } from './ids';
import { JOURNAL, NOTEPAD, STICKY, savedMs, typeLabel, type FaceLayout } from './layout';
import { stickyColor, type NoteLine } from './text';

const kindLabel = (item: Row) =>
  faceKind(item) === 'text' ? t('face.quote') : typeLabel(item.type);

const fade = (cut: boolean): CSSProperties | undefined =>
  cut
    ? {
        maskImage: 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)',
        WebkitMaskImage: 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)',
      }
    : undefined;

/** One line block of a paper face: text, or a to-do with its box. */
function Line({ line, lines, height }: { line: NoteLine; lines: number; height: number }) {
  const clamp: CSSProperties = {
    height: lines * height,
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: lines,
    overflow: 'hidden',
  };
  if (line.kind === 'todo')
    return (
      <div data-todo={line.done ? 'done' : 'open'} className="flex min-w-0 items-start gap-2">
        <span
          aria-hidden
          data-done={line.done ? '' : undefined}
          className="face-todo mt-[7px] grid size-2.5 shrink-0 place-items-center"
        >
          {line.done && <Check className="size-2" strokeWidth={4} />}
        </span>
        <span
          className={cn('min-w-0 flex-1 break-words', line.done && 'face-todo-done')}
          style={clamp}
        >
          {line.text}
        </span>
      </div>
    );
  return (
    <div className="break-words" style={clamp}>
      {line.text}
    </div>
  );
}

/** Notes (Home): ruled paper, a mono "NOV 3 · NOTE" header, the heading, then the lines. */
export function NotepadFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const N = NOTEPAD;
  return (
    <div
      data-face-body="notepad"
      className="face-notepad flex size-full flex-col text-left"
      style={{ padding: `${N.top}px ${N.padX}px 0` }}
    >
      <div
        className="face-notepad-head shrink-0 truncate"
        style={{ height: N.header - 7, marginBottom: 7 }}
      >
        {t('face.day', { day: shortDay(savedMs(item)), kind: kindLabel(item) })}
      </div>
      <div className="face-rules min-h-0 flex-1" style={fade(layout.cut)}>
        {layout.heading && (
          <h3
            className="font-display text-[17px] leading-6 font-medium tracking-[-0.01em] break-words"
            style={{
              height: layout.headingLines * N.line,
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: layout.headingLines,
              overflow: 'hidden',
            }}
          >
            {layout.heading}
          </h3>
        )}
        <div className="font-display text-[15px] leading-6">
          {layout.blocks.map((b, i) => (
            <Line key={i} line={b.line} lines={b.lines} height={N.line} />
          ))}
        </div>
      </div>
    </div>
  );
}

const journalDate = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
});

/** A journal page (collections): a header band, a rose margin line, 28 px ruled lines. */
export function JournalFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const J = JOURNAL;
  return (
    <div data-face-body="journal" className="face-journal flex size-full flex-col text-left">
      <div className="face-journal-band shrink-0 px-[14px] pt-[9px]" style={{ height: J.band }}>
        <div className="truncate text-[13px] leading-[18px] font-semibold">
          {layout.heading ?? kindLabel(item)}
        </div>
        <div className="face-journal-date mt-0.5 truncate text-[10px] leading-3">
          {journalDate.format(savedMs(item))}
        </div>
      </div>
      <div
        className="face-journal-lines relative min-h-0 flex-1"
        style={{ paddingTop: J.top, ...fade(layout.cut) }}
      >
        <span aria-hidden className="face-margin absolute inset-y-0 w-px" style={{ left: 14 }} />
        <div
          className="font-display text-[14px] leading-7"
          style={{ paddingLeft: J.textLeft, paddingRight: J.padRight }}
        >
          {layout.blocks.map((b, i) => (
            <Line key={i} line={b.line} lines={b.lines} height={J.line} />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * A paper clip, after opensourceui.in's sticky-note-polaroid-frame (MIT, © 2026 Bidyut Kundu;
 * the path is theirs).
 */
export function PaperClip({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg
      viewBox="0 0 24 56"
      aria-hidden
      className={cn('face-clip pointer-events-none overflow-visible', className)}
      style={style}
      fill="none"
    >
      <path
        d="M17 5.25C17 2.35 14.65 0 11.75 0C7.85 0 5 3.15 5 7.5V43.5C5 47.15 7.85 50 11.25 50C14.65 50 17 47.15 17 43.5V17.25C17 14.65 15.2 12.75 13 12.75C11.2 12.75 9.75 14.1 9.75 16V37.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

/**
 * A sticky note (2026-11-13, after the user's "note to self" card): a pad of cream paper (or a
 * pale tint from the item's id) with a second sheet showing 6 px behind it, a mono label ("NOV 12 ·
 * NOTE") with a bookmark, the heading, the lines in serif italic, to-dos with square boxes.
 */
export function StickyFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const S = STICKY;
  return (
    <div data-face-body="sticky" className="relative size-full">
      <div
        aria-hidden
        data-sticky-sheet={stickyColor(item.id)}
        className="face-sticky-sheet absolute"
        style={{ top: S.above + 6, left: S.side + 6, right: S.side, bottom: S.below - 6 }}
      />
      <div
        data-sticky={stickyColor(item.id)}
        className="face-sticky-paper absolute flex flex-col text-left"
        style={{
          top: S.above,
          left: S.side,
          right: S.side + 6,
          bottom: S.below,
          padding: `16px ${S.padX}px 0`,
        }}
      >
        <div
          className="face-sticky-head flex shrink-0 items-center gap-2 font-mono text-[10px] tracking-[0.14em] uppercase"
          style={{ height: 16, marginBottom: S.top - 32 }}
        >
          <span className="min-w-0 flex-1 truncate">
            {t('face.day', { day: shortDay(savedMs(item)), kind: kindLabel(item) })}
          </span>
          <Bookmark
            className="size-3.5 shrink-0"
            strokeWidth={1.6}
            fill={item.favorite ? 'currentColor' : 'none'}
            aria-hidden
          />
        </div>
        <div
          className="face-sticky-text min-h-0 font-display text-[14.5px] leading-[22px]"
          style={{
            height: layout.blocks.reduce((n, b) => n + b.lines, 0) * S.line,
            ...fade(layout.cut),
          }}
        >
          {layout.blocks.map((b, i) => (
            <div key={i} data-heading={i === 0 && layout.heading ? '' : undefined}>
              <Line line={b.line} lines={b.lines} height={S.line} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

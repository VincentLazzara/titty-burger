// Faces by what a page is (WP-10.55; kind_layout.ts counts every part and height drawn here):
// the reading card, the book, the poster and the recipe card. Each block takes exactly the height
// counted for it and clamps its words to the lines counted, so the masonry places them before any
// picture loads.
import type { Row } from '@saver/extension/sync/merge';
import { Play } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { playable } from '@/core/video';
import { useApp } from '@/ui/app/context';
import { AssetImage } from '@/ui/library/media';
import { BOOK, POSTER, READING, RECIPE, patternLayer, type KindParts } from './kind_layout';
import { coverTop, type FaceLayout } from './layout';
import { NoteSnippet } from './NoteSnippet';
import { tintOf } from './Picture';

/** Clamps a block of words to its counted lines and height. */
function clamp(lines: number, height: number): CSSProperties {
  return {
    height,
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: lines,
    overflow: 'hidden',
  };
}

/** The tint under a picture while it loads: the page's color, else the site's, faint. */
function loading(item: Row, parts: KindParts): string {
  return tintOf(item) ?? `color-mix(in srgb, ${parts.palette.base} 26%, var(--surface-2))`;
}

/** A typeset ground: the site's color lit from one corner, with its pattern over it. */
function Ground({ parts, className }: { parts: KindParts; className?: string }) {
  const { base, glow, ink } = parts.palette;
  const deep = `color-mix(in srgb, ${base} 72%, var(--f-kind-shade))`;
  const layer = patternLayer(parts.pattern, ink);
  return (
    <div
      aria-hidden
      data-ground={parts.pattern}
      className={cn('absolute inset-0', className)}
      style={{
        backgroundColor: base,
        backgroundImage: [
          `radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, ${glow} 70%, transparent), transparent 60%)`,
          `linear-gradient(160deg, ${base}, ${deep})`,
        ].join(', '),
      }}
    >
      {layer && (
        <span
          className="absolute inset-0"
          style={{ backgroundImage: layer.backgroundImage, backgroundSize: layer.backgroundSize }}
        />
      )}
    </div>
  );
}

export function KindFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const parts = layout.kindFace;
  if (!parts) return null;
  switch (parts.face) {
    case 'reading':
      return <ReadingFace item={item} parts={parts} />;
    case 'book':
      return <BookFace item={item} parts={parts} />;
    case 'poster':
      return <PosterFace item={item} parts={parts} />;
    default:
      return <RecipeFace item={item} parts={parts} />;
  }
}

/**
 * The reading card: the picture full bleed at its own shape, a soft scrim under the words, then
 * the kicker, the title in the display serif and the byline (no decorative arrow: the hover bar
 * opens the page, H10). Without a picture, the
 * site's color and a pattern.
 */
function ReadingFace({ item, parts }: { item: Row; parts: KindParts }) {
  const R = READING;
  const onDark = parts.picture || parts.palette.ink === 'light';
  return (
    <div
      data-face-body="reading"
      data-pictured={parts.picture ? '' : undefined}
      data-ink={onDark ? 'light' : 'dark'}
      className="face-reading relative size-full overflow-hidden"
    >
      {parts.picture ? (
        <AssetImage
          asset={parts.picture}
          tint={loading(item, parts)}
          alt=""
          className="absolute inset-0 size-full"
          imgClassName="card-img"
        />
      ) : (
        <Ground parts={parts} />
      )}
      {parts.picture && (
        <span
          aria-hidden
          className="face-reading-scrim pointer-events-none absolute inset-x-0 bottom-0"
          style={{ height: Math.min(parts.height, parts.words + 56) }}
        />
      )}
      <div
        data-reading-words=""
        className="absolute inset-x-0 bottom-0 min-w-0"
        style={{ padding: R.pad }}
      >
        {/* The kicker and title keep the room counted for them, and sit at its foot by the byline. */}
        <div
          data-reading-head=""
          className="flex flex-col justify-end"
          style={{
            height: (parts.kicker ? R.kicker + R.kickerGap : 0) + parts.titleLines * R.line,
          }}
        >
          {parts.kicker && (
            <div
              className="face-reading-kicker flex min-w-0 shrink-0 items-center gap-2 text-[11.5px] leading-4 font-medium tracking-[0.01em]"
              style={{ height: R.kicker, marginBottom: R.kickerGap }}
            >
              <span className="truncate">{parts.kicker}</span>
            </div>
          )}
          <div
            data-reading-title=""
            className="face-reading-title font-display shrink-0 text-[20px] leading-[24px] font-medium tracking-[-0.012em] text-pretty break-words"
            style={{ ...clamp(parts.titleLines, parts.titleLines * R.line), height: undefined }}
          >
            {parts.title}
          </div>
        </div>
        {parts.byline && (
          <div
            data-reading-byline=""
            className="face-reading-byline flex min-w-0 items-center gap-2 text-[12px] leading-4"
            style={{ height: R.byline, marginTop: R.bylineGap }}
          >
            <span className="truncate tabular-nums">{parts.byline}</span>
          </div>
        )}
        {parts.note && (
          <NoteSnippet
            snippet={parts.note}
            tone={onDark ? 'light' : 'inherit'}
            style={{ marginTop: R.noteGap }}
          />
        )}
      </div>
    </div>
  );
}

/** A book: its cover standing on a stage in the site's tint, a spine and page edges; or typeset. */
function BookFace({ item, parts }: { item: Row; parts: KindParts }) {
  const B = BOOK;
  const cover = parts.cover ?? { width: 80, height: 120 };
  return (
    <div
      data-face-body="book"
      className="flex size-full flex-col bg-surface"
      style={{ padding: `${B.inset}px ${B.inset}px 0` }}
    >
      <div
        data-book-stage=""
        className="face-book-stage relative flex shrink-0 justify-center overflow-hidden"
        style={{ height: parts.pic, '--kind-tint': parts.palette.base } as CSSProperties}
      >
        <span
          aria-hidden
          className="face-book-floor"
          style={{
            width: cover.width * 1.1,
            top: coverTop(parts) + cover.height - 7,
            bottom: 'auto',
          }}
        />
        {/* Between the corner controls' rooms (layout.ts coverTop): no control on its edge. */}
        <div
          data-cover={parts.picture ? 'picture' : 'typeset'}
          className="face-book card-img absolute overflow-hidden"
          style={{ ...cover, top: coverTop(parts) }}
        >
          {parts.picture ? (
            <AssetImage
              asset={parts.picture}
              tint={loading(item, parts)}
              alt=""
              className="size-full"
            />
          ) : (
            // The author goes on the cover only when the words below do not already say it.
            <TypesetCover
              parts={parts}
              author={parts.byline === parts.author ? null : parts.author}
            />
          )}
          <span aria-hidden className="face-book-spine pointer-events-none absolute inset-0" />
        </div>
      </div>
      <div className="min-w-0 px-1" style={{ paddingTop: B.textTop, paddingBottom: B.bottom }}>
        <div
          data-book-title=""
          className="font-display text-[16px] leading-[20px] font-medium tracking-[-0.008em] break-words text-ink"
          style={clamp(parts.titleLines, parts.titleLines * B.line)}
        >
          {parts.title}
        </div>
        {parts.byline && (
          <div
            className="truncate text-[12px] leading-[17px] text-muted"
            style={{ height: B.author }}
          >
            {parts.byline}
          </div>
        )}
        {parts.note && <NoteSnippet snippet={parts.note} style={{ marginTop: B.noteGap }} />}
      </div>
    </div>
  );
}

/** A cover with no picture: cloth in the site's color, a ruled frame, the title (and author). */
function TypesetCover({ parts, author }: { parts: KindParts; author: string | null }) {
  const light = parts.palette.ink === 'light';
  const small = (parts.cover?.width ?? 100) < 96;
  return (
    <div
      data-ink={light ? 'light' : 'dark'}
      className="face-typeset absolute inset-0 flex flex-col items-center px-[12%] text-center"
    >
      <Ground parts={parts} />
      <span aria-hidden className="face-typeset-frame absolute inset-[7%]" />
      <div
        className={cn(
          'font-display relative mt-[30%] font-medium text-balance break-words',
          small ? 'text-[12px] leading-[15px]' : 'text-[15px] leading-[18px]',
        )}
        style={clamp(small ? 4 : 5, (small ? 15 : 18) * (small ? 4 : 5))}
      >
        {parts.title}
      </div>
      {author && (
        <div className="face-typeset-author absolute inset-x-[13%] bottom-[13%] truncate text-[10px] leading-3">
          {author}
        </div>
      )}
    </div>
  );
}

/**
 * A poster crop, or a wide still with a play mark; typeset, a slate with the title in the display
 * serif and the year as a small kicker over it.
 */
function PosterFace({ item, parts }: { item: Row; parts: KindParts }) {
  const P = POSTER;
  const { library } = useApp();
  // A still's play mark only on what plays here (WP-10.60): a film's page or a Loom opens on its
  // site.
  const plays = parts.still && playable(item, library.assets.get(item.id));
  let picture: ReactNode;
  if (parts.picture) {
    picture = (
      <>
        <AssetImage
          asset={parts.picture}
          tint={loading(item, parts)}
          alt=""
          className="size-full"
          imgClassName="card-img"
        />
        {plays && (
          <span
            aria-hidden
            className="face-poster-play absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full"
          >
            <Play className="ml-0.5 size-4 fill-current" />
          </span>
        )}
      </>
    );
  } else {
    const light = parts.palette.ink === 'light';
    const type = slateType(parts.ratio * parts.pic, parts.pic);
    picture = (
      <div data-ink={light ? 'light' : 'dark'} className="face-typeset absolute inset-0">
        <Ground parts={parts} />
        <span aria-hidden className="face-slate-perf absolute inset-x-0 top-0" />
        <span aria-hidden className="face-slate-perf absolute inset-x-0 bottom-0" />
        {/* The words under the slate say the title and year again: read once (aria-hidden). */}
        <div
          data-slate=""
          aria-hidden
          className="absolute inset-x-[11%] top-1/2 flex -translate-y-1/2 flex-col items-center text-center"
        >
          {parts.year && (
            <span
              data-slate-year=""
              className="face-slate-year mb-2 font-mono text-[10.5px] leading-3 tracking-[0.2em] tabular-nums"
            >
              {parts.year}
            </span>
          )}
          <span
            data-slate-title=""
            className="font-display font-medium tracking-[-0.015em] text-balance break-words"
            style={{
              ...clamp(type.lines, type.lines * type.line),
              height: undefined,
              fontSize: type.size,
              lineHeight: `${type.line}px`,
            }}
          >
            {parts.title}
          </span>
        </div>
      </div>
    );
  }
  return (
    <div data-face-body="poster" className="flex size-full flex-col bg-surface">
      <div
        data-poster={parts.still ? 'still' : parts.picture ? 'poster' : 'typeset'}
        className="face-poster relative shrink-0 overflow-hidden"
        style={{ height: parts.pic }}
      >
        {picture}
      </div>
      <div className="min-w-0" style={{ padding: P.pad }}>
        <div
          data-poster-title=""
          className="font-display text-[16px] leading-[20px] font-medium tracking-[-0.008em] break-words text-ink"
          style={clamp(parts.titleLines, parts.titleLines * P.line)}
        >
          {parts.title}
        </div>
        {parts.byline && (
          <div
            className="truncate text-[12px] leading-4 text-muted tabular-nums"
            style={{ height: P.meta, marginTop: P.gap }}
          >
            {parts.byline}
          </div>
        )}
        {parts.note && <NoteSnippet snippet={parts.note} style={{ marginTop: P.noteGap }} />}
      </div>
    </div>
  );
}

/** A typeset poster's title size for its slate: larger on a larger slate, fewer lines when long. */
export function slateType(width: number, height: number) {
  const size = Math.round(Math.min(30, Math.max(17, width * 0.105)));
  const line = Math.round(size * 1.12);
  const lines = Math.max(2, Math.min(4, Math.floor((height * 0.62) / line)));
  return { size, line, lines };
}

/**
 * A recipe: its picture over an index card (the title, a red rule, the facts line, blue rules).
 * Without a picture the card leads with the kicker ("site · 45 min"), its blue rules stop under
 * the facts, and the hover bar's room at its foot stays plain.
 */
function RecipeFace({ item, parts }: { item: Row; parts: KindParts }) {
  const R = RECIPE;
  const kicker = parts.kicker ? R.kicker + R.kickerGap : 0;
  const ruleTop = R.pad + kicker + parts.titleLines * R.line + R.ruleGap + R.rule;
  return (
    <div data-face-body="recipe" className="flex size-full flex-col">
      {parts.picture && (
        <div className="relative shrink-0 overflow-hidden" style={{ height: parts.pic }}>
          <AssetImage
            asset={parts.picture}
            tint={loading(item, parts)}
            alt=""
            className="size-full"
            imgClassName="card-img"
          />
        </div>
      )}
      <div
        data-recipe-card=""
        className="face-recipe-card relative min-h-0 flex-1"
        style={{ padding: parts.picture ? R.pad : `${R.pad}px ${R.pad}px ${R.room}px` }}
      >
        {(parts.picture || parts.bylineLines > 0) && (
          <span
            aria-hidden
            data-recipe-lines=""
            className={cn(
              'face-recipe-lines pointer-events-none absolute inset-x-0',
              parts.picture && 'bottom-0',
            )}
            style={
              parts.picture
                ? { top: ruleTop }
                : { top: ruleTop, height: R.metaGap + parts.bylineLines * R.metaLine }
            }
          />
        )}
        {parts.kicker && (
          <div
            data-recipe-kicker=""
            className="face-recipe-kicker relative flex min-w-0 items-center gap-2 text-[11.5px] leading-4 font-medium tracking-[0.01em]"
            style={{ height: R.kicker, marginBottom: R.kickerGap }}
          >
            <span className="truncate">{parts.kicker}</span>
          </div>
        )}
        <div
          data-recipe-title=""
          className="font-display relative text-[17px] leading-[22px] font-medium tracking-[-0.01em] break-words"
          style={clamp(parts.titleLines, parts.titleLines * R.line)}
        >
          {parts.title}
        </div>
        <div
          aria-hidden
          className="face-recipe-rule relative"
          style={{ height: R.rule, marginTop: R.ruleGap }}
        />
        {parts.byline && (
          <div
            data-recipe-facts=""
            className="face-recipe-facts relative text-[12px] leading-[22px] font-medium tabular-nums"
            style={{
              ...clamp(parts.bylineLines, parts.bylineLines * R.metaLine),
              marginTop: R.metaGap,
            }}
          >
            {parts.byline}
          </div>
        )}
        {parts.note && (
          <NoteSnippet
            snippet={parts.note}
            tone="paper"
            className="relative"
            style={{ marginTop: R.noteGap }}
          />
        )}
      </div>
    </div>
  );
}

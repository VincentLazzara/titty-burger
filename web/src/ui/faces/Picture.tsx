// Faces with a picture (07 §4.5, R-18–R-20): images and snips with a glass caption (Home), a page's
// picture over its placard caption (Home), and the collection faces: plain, polaroid, slow
// polaroid and postcard. Their words sit inside the card, left aligned. The glass strip darkens on
// a light picture (`dominant_color` luminance over 0.6) so white words keep 4.5:1. After
// opensourceui.in's glass-overlay-image-card, sticky-note-polaroid-frame,
// slow-living-polaroid-card and stamp-postcard-card (MIT, © 2026 Bidyut Kundu), on Saver tokens.
import type { Row } from '@saver/extension/sync/merge';
import {
  BookOpen,
  FileText,
  Image as ImageIcon,
  Link2,
  NotebookPen,
  Play,
  Quote,
  ShoppingBag,
  Gavel,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { fileExtension, formatDate, siteName } from '@/ui/library/format';
import { SiteIcon } from '@/ui/library/marks';
import { AssetImage, hexColor, siteIcon } from '@/ui/library/media';
import { playable, storedVideo } from '@/core/video';
import { faceKind, type FaceKind } from './ids';
import {
  GLASS,
  PLAIN,
  POLAROID,
  POSTCARD,
  SLOW,
  savedMs,
  logoOf,
  pictureOf,
  type FaceLayout,
} from './layout';
import { NoteSnippet } from './NoteSnippet';
import { PaperClip } from './Paper';
import { PlacardCaption } from './Placard';
import { LogoPanel } from './Logo';
import { Plate } from './Catalog';
import { stickyColor, stickyTilt } from './text';
import { DurationChip, HoverVideo } from './Video';
import { displayTitle } from '../../core/text';

/** The tint under a picture while it loads: its color, faint. */
export function tintOf(item: Row, strength = 28): string | null {
  const color = hexColor(item.dominant_color);
  return color ? `color-mix(in srgb, ${color} ${strength}%, var(--surface-2))` : null;
}

/** Relative luminance of a `#rrggbb` color, 0–1. */
export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** A light picture: the glass darkens over it (07 §4.5). */
export function lightPicture(item: Row): boolean {
  const color = hexColor(item.dominant_color);
  return color ? luminance(color) > 0.6 : false;
}

const EXT_COLORS: Record<string, string> = {
  PDF: '#e5484d',
  DOC: '#2f6fde',
  DOCX: '#2f6fde',
  PAGES: '#f08c00',
  XLS: '#1f9d55',
  XLSX: '#1f9d55',
  CSV: '#1f9d55',
  NUMBERS: '#1f9d55',
  PPT: '#e8590c',
  PPTX: '#e8590c',
  KEY: '#2f6fde',
  ZIP: '#a17c12',
  TXT: '#6b7280',
  MD: '#6b7280',
};

/** A file: a sheet of paper with a folded corner and its extension. */
export function FileGlyph({ ext }: { ext: string | null }) {
  const color = (ext && EXT_COLORS[ext]) || 'var(--muted)';
  return (
    <div className="grid size-full place-items-center bg-surface-2">
      <div className="card-img relative aspect-[0.78] h-[58%] max-h-[120px] min-h-12 rounded-[6px] bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.08),0_8px_22px_-10px_rgb(0_0_0/0.35)] ring-1 ring-ink/6">
        <span
          aria-hidden
          className="absolute top-0 right-0 size-[26%] rounded-bl-[5px] bg-surface-2 shadow-[-1px_1px_1px_rgb(0_0_0/0.06)]"
        />
        <span aria-hidden className="absolute inset-x-[16%] top-[30%] space-y-[9%]">
          <span className="block h-[3px] rounded bg-ink/10" />
          <span className="block h-[3px] w-4/5 rounded bg-ink/10" />
          <span className="block h-[3px] w-3/5 rounded bg-ink/10" />
        </span>
        {ext && (
          <span
            className="absolute bottom-[12%] left-[-10%] rounded-[4px] px-1.5 py-[1px] text-[10px] font-bold tracking-[0.04em] text-white shadow-sm"
            style={{ background: color }}
          >
            {ext}
          </span>
        )}
      </div>
    </div>
  );
}

export function PlayMark() {
  return (
    <span
      aria-hidden
      className="absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-white/70 bg-black/45 text-white"
    >
      <Play className="ml-0.5 size-4 fill-current" />
    </span>
  );
}

/** The picture of a picture face, filling its box. */
export function FacePicture({
  item,
  layout,
  className,
  style,
}: {
  item: Row;
  layout: FaceLayout;
  className?: string;
  style?: CSSProperties;
}) {
  const { library } = useApp();
  const assets = library.assets.get(item.id);
  const kind = faceKind(item, assets);
  const video = storedVideo(item, assets);
  if (kind === 'product' || kind === 'lot')
    return (
      <div className={cn('catalog-plate relative overflow-hidden', className)} style={style}>
        <Plate item={item} />
      </div>
    );
  if (kind === 'file') {
    const original = assets?.find((a) => a.role === 'original');
    return (
      <div className={cn('relative overflow-hidden', className)} style={style}>
        <FileGlyph ext={fileExtension(item.title, original?.mime)} />
      </div>
    );
  }
  const asset = pictureOf(item, assets);
  const logo = asset ? null : logoOf(item, assets);
  if (logo) return <LogoPanel item={item} icon={logo} className={className} style={style} />;
  return (
    <div
      data-panel={
        kind === 'link' && asset
          ? asset.role === 'screenshot'
            ? 'screenshot'
            : 'preview'
          : undefined
      }
      className={cn('relative overflow-hidden', className)}
      style={style}
    >
      <AssetImage
        asset={asset}
        fit={layout.picFit}
        tint={tintOf(item) ?? 'var(--surface-2)'}
        alt={kind === 'image' ? (displayTitle(item) ?? t('card.image')) : ''}
        className="size-full"
        imgClassName="card-img"
        // A big card or tile loads the picture itself; a small one keeps the thumbnail.
        sharp
      />
      {playable(item, assets) && <PlayMark />}
      {video && <DurationChip item={item} />}
      {video && <HoverVideo video={video} />}
    </div>
  );
}

/** A picture with its caption: glass over it, plain or placard under it, or a sticky note. */
export function PictureFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const { library } = useApp();
  const caption = layout.caption ?? 'plain';
  const over = caption === 'glass' || caption === 'sticky';
  return (
    <div
      data-face-body={layout.face}
      data-caption-style={caption}
      className="relative flex size-full flex-col"
    >
      <FacePicture
        item={item}
        layout={layout}
        className={over ? 'absolute inset-0' : 'shrink-0'}
        style={over ? undefined : { height: layout.pic }}
      />
      {caption === 'glass' && layout.foot > 0 && (
        <div
          data-caption="glass"
          data-light={lightPicture(item) ? '' : undefined}
          data-hover-title={layout.hoverTitle ? '' : undefined}
          className="face-glass absolute text-left"
          style={{
            left: GLASS.inset,
            right: GLASS.inset,
            bottom: GLASS.inset,
            height: layout.foot,
            padding: `${GLASS.padY}px ${GLASS.padX}px`,
          }}
        >
          {layout.meta && (
            <div
              className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-white/80"
              style={{ height: GLASS.site }}
            >
              <SiteIcon icon={siteIcon(library.assets.get(item.id))} site={layout.meta} size="xs" />
              <span className="truncate">{layout.meta}</span>
            </div>
          )}
          {layout.snippet ? (
            <NoteSnippet snippet={layout.snippet} tone="light" />
          ) : (
            layout.title && (
              <div
                className="text-[13px] leading-[18px] font-medium break-words"
                style={{
                  height: layout.titleLines * GLASS.line,
                  display: '-webkit-box',
                  WebkitBoxOrient: 'vertical',
                  WebkitLineClamp: layout.titleLines,
                  overflow: 'hidden',
                }}
              >
                {layout.title}
              </div>
            )
          )}
        </div>
      )}
      {caption === 'sticky' && layout.sticky > 0 && <StickyOver item={item} layout={layout} />}
      {caption === 'placard' && <PlacardCaption layout={layout} />}
      {caption === 'plain' && layout.foot > 0 && (
        <div
          data-caption="plain"
          className="shrink-0 bg-surface text-left"
          style={{ height: layout.foot, padding: PLAIN.pad }}
        >
          {layout.title && (
            <div className="truncate text-[13px] leading-[18px] font-medium text-ink">
              {layout.title}
            </div>
          )}
          {layout.snippet && (
            <NoteSnippet
              snippet={layout.snippet}
              style={{ marginTop: layout.title ? PLAIN.gap : 0 }}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** A sticky note pinned over a picture's right side: the note, else the title. */
function StickyOver({ item, layout }: { item: Row; layout: FaceLayout }) {
  const text = layout.snippet?.text ?? layout.title;
  return (
    <div
      data-caption="sticky"
      data-sticky={stickyColor(item.id)}
      className="face-sticky-paper absolute"
      style={{
        top: 36,
        right: 8,
        width: layout.sticky,
        height: layout.sticky,
        transform: `rotate(${stickyTilt(item.id) * 2}deg)`,
        transformOrigin: 'top right',
      }}
    >
      <PaperClip className="absolute -top-3 left-[68%] h-10 w-[18px]" />
      <p
        className="face-cursive px-2.5 pt-6 text-[12.5px] leading-[17px] break-words"
        style={{
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: Math.max(1, Math.floor((layout.sticky - 34) / 17)),
          overflow: 'hidden',
        }}
      >
        {text}
      </p>
    </div>
  );
}

/** A polaroid (collections): a white matte, the picture, a handwritten line in a 36 px foot. */
export function PolaroidFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  return (
    <div data-face-body="polaroid" className="face-polaroid flex size-full flex-col">
      <FacePicture
        item={item}
        layout={layout}
        className="shrink-0"
        style={{ margin: `${POLAROID.matte}px ${POLAROID.matte}px 0`, height: layout.pic }}
      />
      <div
        className="face-cursive flex min-w-0 shrink-0 items-center px-3 text-left text-[15px]"
        style={{ height: POLAROID.foot }}
      >
        <span className="truncate" data-note-snippet={layout.snippet ? '' : undefined}>
          {layout.title}
        </span>
      </div>
    </div>
  );
}

/** A slow polaroid (collections): a warm matte, an italic line and the date in mono. */
export function SlowPolaroidFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const S = SLOW;
  return (
    <div data-face-body="slow_polaroid" className="face-slow flex size-full flex-col">
      <FacePicture
        item={item}
        layout={layout}
        className="shrink-0"
        style={{ margin: `${S.matte}px ${S.matte}px 0`, height: layout.pic }}
      />
      <div
        className="shrink-0 text-left"
        style={{ height: layout.foot, padding: `${S.top}px ${S.matte}px 0` }}
      >
        {layout.titleLines > 0 && (
          <div
            data-note-snippet={layout.snippet ? '' : undefined}
            className="font-display text-[15px] leading-5 break-words italic"
            style={{
              height: layout.titleLines * S.line,
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: layout.titleLines,
              overflow: 'hidden',
            }}
          >
            {layout.title}
          </div>
        )}
        <div
          className="face-slow-date font-mono text-[9px] leading-3 tracking-[0.16em] uppercase"
          style={{ marginTop: layout.titleLines ? S.dateGap : 0 }}
        >
          {formatDate(savedMs(item))}
        </div>
      </div>
    </div>
  );
}

const KIND_GLYPHS: Record<FaceKind, typeof ImageIcon> = {
  image: ImageIcon,
  link: Link2,
  note: NotebookPen,
  text: Quote,
  product: ShoppingBag,
  lot: Gavel,
  file: FileText,
};

/** A postcard (collections): the picture, then the message beside the address side. */
export function PostcardFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const P = POSTCARD;
  const Glyph =
    item.type === 'article' ? BookOpen : item.type === 'video' ? Play : KIND_GLYPHS[layout.kind];
  return (
    <div data-face-body="postcard" className="face-postcard flex size-full flex-col">
      <FacePicture
        item={item}
        layout={layout}
        className="shrink-0"
        style={{ height: layout.pic }}
      />
      <div
        className="face-postcard-back grid min-h-0 shrink-0 grid-cols-2 text-left"
        style={{ height: layout.foot }}
      >
        <div className="face-postcard-divider min-w-0" style={{ padding: P.pad }}>
          {layout.title && (
            <p
              data-note-snippet={layout.snippet ? '' : undefined}
              className="font-display text-[12.5px] leading-[18px] break-words italic"
              style={{
                height: layout.titleLines * P.line,
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: layout.titleLines,
                overflow: 'hidden',
              }}
            >
              {layout.title}
            </p>
          )}
        </div>
        <div className="flex min-w-0 flex-col" style={{ padding: P.pad }}>
          <span
            aria-hidden
            className="face-stamp grid h-11 w-9 shrink-0 place-items-center self-end"
          >
            <Glyph className="size-4" strokeWidth={1.6} />
          </span>
          <span className="face-postcard-from mt-1.5 truncate font-mono text-[9px] leading-3 tracking-[0.14em] uppercase">
            {t('face.from', { site: siteName(item) ?? layout.meta ?? '' })}
          </span>
          <span aria-hidden className="mt-1.5 flex flex-col gap-[9px]">
            <span className="face-rule block h-px" />
            <span className="face-rule block h-px" />
            <span className="face-rule block h-px" />
          </span>
        </div>
      </div>
    </div>
  );
}

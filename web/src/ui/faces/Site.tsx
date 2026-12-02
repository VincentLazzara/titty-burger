// The website card (face `site`): one of seven looks chosen by site_layout.ts from the page's
// picture, icon and kind. The words come from the page's metadata, cleaned for display; the
// user's note is never shown as the description (it shows as the note snippet, as on every face).
// No picture moves under the pointer, and nothing over one blurs what is under it: those layers
// split under the hover bar into the user's "little visual tears" (WP-10.58, V1c). A floating
// picture or an icon tile sits between the corner controls' rooms (site_layout.ts floatTop), and
// the words a panel prints at its foot step aside for the bar (faces.css).
import type { Row } from '@saver/extension/sync/merge';
import { ArrowUpRight, Play } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { playable } from '@/core/video';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { SiteIcon } from '@/ui/library/marks';
import { AssetImage } from '@/ui/library/media';
import type { FaceLayout } from './layout';
import { NoteSnippet } from './NoteSnippet';
import { clock, SITE, type SiteParts } from './site_layout';

const PANEL_RADIUS = 'rounded-[max(4px,calc(var(--radius-card)-4px))]';

function Ring() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-ink/8 ring-inset"
    />
  );
}

export function SiteFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const parts = layout.site;
  if (!parts) return null;
  const note = layout.snippet ? (
    <NoteSnippet
      snippet={layout.snippet}
      tone={parts.look === 'cover' ? 'light' : 'inherit'}
      style={{ marginTop: SITE.noteGap }}
    />
  ) : null;
  return (
    <div data-face-body="site" data-look={parts.look} className="relative size-full">
      <SiteLook item={item} layout={parts} note={note} />
    </div>
  );
}

function SiteLook({ item, layout, note }: { item: Row; layout: SiteParts; note: ReactNode }) {
  switch (layout.look) {
    case 'cover':
      return <CoverFace layout={layout} note={note} />;
    case 'screenshot':
      return <ScreenshotFace layout={layout} note={note} />;
    case 'poster':
    case 'avatar':
      return <FloatFace layout={layout} note={note} />;
    default:
      return <PanelFace item={item} layout={layout} note={note} />;
  }
}

/** Video, hero and tile: an inset panel, then the site, title and description. */
function PanelFace({ item, layout, note }: { item: Row; layout: SiteParts; note: ReactNode }) {
  const L = SITE;
  const { library } = useApp();
  const { look: face, preview, icon, site } = layout;
  // A play mark only on what plays here (WP-10.60): a Loom or a TikTok page opens on its site.
  const plays = playable(item, library.assets.get(item.id));
  let panel: ReactNode;
  switch (face) {
    case 'video':
      panel = (
        <>
          <AssetImage
            asset={preview}
            tint="#0b0b0c"
            alt=""
            className="size-full"
            imgClassName="card-img"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/45 to-transparent"
          />
          {plays && (
            <span
              aria-hidden
              className="video-play absolute top-1/2 left-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white ring-1 ring-white/50"
            >
              <Play className="ml-0.5 size-[18px] fill-current" />
            </span>
          )}
          {layout.duration !== null && (
            <span
              data-duration=""
              className="face-duration absolute right-2 bottom-2 rounded-[5px] bg-black/75 px-1.5 py-[1px] text-[11px] font-semibold text-white tabular-nums"
            >
              {clock(layout.duration)}
            </span>
          )}
        </>
      );
      break;
    case 'hero':
      panel = (
        <AssetImage
          asset={preview}
          tint={tint(layout)}
          alt=""
          className="size-full"
          imgClassName="card-img"
        />
      );
      break;
    default:
      // tile: the site's icon as an app tile on its color. One flat panel, no blended grain, masked
      // dots or hover zoom: those layers split into GPU tiles under the hover bar and showed as
      // hairlines (WP-10.58). An icon narrower than 64 px keeps its own size (Logo.tsx). The icon
      // stands between the controls' rooms, over the bar's (floatTop).
      panel = (
        <div className="relative size-full" style={gradient(layout, 0.92)}>
          <span
            data-float=""
            className="absolute left-1/2 -translate-x-1/2"
            style={{ top: layout.floatTop }}
          >
            <SiteIcon
              icon={icon}
              site={site}
              size="lg"
              className={cn('relative', smallIcon(icon) && 'p-3')}
            />
          </span>
        </div>
      );
  }
  const byline =
    face === 'video' && layout.author ? `${layout.author} · ${site}` : (layout.author ?? null);
  return (
    <div
      className="flex size-full flex-col bg-surface"
      style={{ padding: `${L.inset}px ${L.inset}px 0` }}
    >
      <div
        data-panel={preview ? (preview.role === 'screenshot' ? 'screenshot' : 'preview') : 'icon'}
        data-look={face}
        className={cn('relative shrink-0 overflow-hidden', PANEL_RADIUS)}
        style={{ height: layout.panel }}
      >
        {panel}
        <Ring />
      </div>
      <div className="min-w-0 px-1" style={{ paddingTop: L.textTop, paddingBottom: L.bottom }}>
        <div
          className="flex items-center gap-1.5 text-[11.5px] leading-4 text-muted"
          style={{ height: L.site }}
        >
          <SiteIcon icon={icon} site={site} size="xs" />
          <span className="truncate">{byline && face !== 'video' ? site : (byline ?? site)}</span>
          {byline && face !== 'video' && (
            <span className="min-w-0 truncate text-muted/80">· {byline}</span>
          )}
          {item.type === 'video' && face !== 'video' && (
            <Play className="ml-auto size-3 shrink-0" aria-hidden />
          )}
        </div>
        <div
          className={cn(
            'text-[14px] leading-[19px] font-semibold tracking-[-0.008em] break-words text-ink',
            layout.titleLines > 1 ? 'line-clamp-2' : 'truncate',
          )}
          style={{ marginTop: L.titleGap, height: layout.titleLines * L.titleLine }}
        >
          {layout.title || t('card.untitled')}
        </div>
        {layout.description && (
          <p
            className={cn(
              'text-[12.5px] leading-[17px] break-words text-muted',
              layout.descLines > 1 ? 'line-clamp-2' : 'truncate',
            )}
            style={{ marginTop: L.descGap, height: layout.descLines * L.descLine }}
          >
            {layout.description}
          </p>
        )}
        {note}
      </div>
    </div>
  );
}

/**
 * A page with its screenshot (the "screenshot cover", approved 2026-11-14; LIB-15 puts it before
 * the preview image): the top of the page as it was saved, full bleed at 16:10 with no window
 * drawn round it, the site's icon and address on a small dark chip at its foot; then "author · N
 * min read" (else the site's name), the title and the description. The picture holds still on hover (no zoom, so no
 * seams under the hover bar, WP-10.58), and the chip steps aside for the bar (faces.css).
 */
function ScreenshotFace({ layout, note }: { layout: SiteParts; note: ReactNode }) {
  const L = SITE;
  const { preview, icon, site } = layout;
  return (
    <div className="flex size-full flex-col bg-surface">
      <div
        data-panel="screenshot"
        data-look="screenshot"
        className="relative shrink-0 overflow-hidden"
        style={{ height: layout.panel }}
      >
        <AssetImage
          asset={preview}
          fit="top"
          alt=""
          title={t('media.pageScreenshot')}
          className="size-full"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-ink/8"
        />
        <span
          data-site-chip=""
          className="face-site-chip absolute bottom-2.5 left-2.5 flex h-6 min-w-0 items-center gap-1.5 rounded-full pr-[9px] pl-[5px] text-[11px] leading-none"
        >
          <SiteIcon icon={icon} site={site} size="xs" className="size-3.5 rounded-[3px]" />
          <span className="truncate">{layout.hostLabel ?? site}</span>
        </span>
      </div>
      <div
        className="min-w-0"
        style={{
          padding: `${L.shotTop}px ${L.shotPadX}px ${L.shotBottom}px`,
        }}
      >
        <div
          data-byline={layout.byline ? '' : undefined}
          className="truncate text-[12px] leading-4 text-muted"
          style={{ height: L.site }}
        >
          {layout.byline ?? site}
        </div>
        <div
          className={cn(
            'text-[14px] leading-[19px] font-semibold tracking-[-0.008em] break-words text-ink',
            layout.titleLines > 1 ? 'line-clamp-2' : 'truncate',
          )}
          style={{ marginTop: L.shotGap, height: layout.titleLines * L.titleLine }}
        >
          {layout.title || t('card.untitled')}
        </div>
        {layout.description && (
          <p
            className={cn(
              'text-[12.5px] leading-[17px] break-words text-muted',
              layout.descLines > 1 ? 'line-clamp-2' : 'truncate',
            )}
            style={{ marginTop: L.shotGap, height: layout.descLines * L.descLine }}
          >
            {layout.description}
          </p>
        )}
        {note}
      </div>
    </div>
  );
}

/**
 * Poster and avatar: the picture floats on a soft blur of itself (album-cover style); the title
 * and site sit centered under it.
 */
function FloatFace({ layout, note }: { layout: SiteParts; note: ReactNode }) {
  const L = SITE;
  const { preview, icon, site } = layout;
  const avatar = layout.look === 'avatar';
  const box: CSSProperties = layout.float ?? {};
  return (
    <div
      className="flex size-full flex-col bg-surface"
      style={{ padding: `${L.inset}px ${L.inset}px 0` }}
    >
      <div
        data-panel="preview"
        data-look={layout.look}
        className={cn('relative shrink-0 overflow-hidden', PANEL_RADIUS)}
        style={{ height: layout.panel, background: tint(layout) }}
      >
        <AssetImage
          asset={preview}
          tint="transparent"
          alt=""
          aria-hidden
          className="absolute inset-[-24%] opacity-80 blur-2xl saturate-[1.6]"
        />
        <span aria-hidden className="absolute inset-0 bg-surface/25" />
        {/* Between the corner controls' rooms (floatTop): no control lies on its edge (V1a). */}
        <div
          data-float=""
          className={cn(
            'card-img absolute left-1/2 -translate-x-1/2 overflow-hidden shadow-[0_2px_6px_rgb(0_0_0/0.18),0_18px_40px_-12px_rgb(0_0_0/0.55)]',
            avatar ? 'rounded-full ring-[3px] ring-white/80' : 'rounded-[6px]',
          )}
          style={{ ...box, top: layout.floatTop }}
        >
          <AssetImage asset={preview} tint="transparent" alt="" className="size-full" />
        </div>
        <Ring />
      </div>
      <div
        className="min-w-0 px-2 text-center"
        style={{ paddingTop: L.centerTop, paddingBottom: L.bottom }}
      >
        <div
          className={cn(
            'text-[14px] leading-[19px] font-semibold tracking-[-0.008em] break-words text-ink',
            layout.titleLines > 1 ? 'line-clamp-2' : 'truncate',
          )}
          style={{ height: layout.titleLines * L.titleLine }}
        >
          {layout.title || t('card.untitled')}
        </div>
        <div
          className="flex items-center justify-center gap-1.5 text-[12px] leading-[17px] text-muted"
          style={{ height: L.centerSite }}
        >
          <SiteIcon icon={icon} site={site} size="xs" className="scale-90" />
          <span className="truncate">{layout.hostLabel ?? site}</span>
        </div>
        {note && <div className="text-left">{note}</div>}
      </div>
    </div>
  );
}

/** Nothing to show but words: a typeset cover in the site's colors. */
function CoverFace({ layout, note }: { layout: SiteParts; note: ReactNode }) {
  const L = SITE;
  const { icon, site, palette } = layout;
  const light = palette.ink === 'light';
  const initial = (site || layout.title || '·')
    .replace(/^the\s+/i, '')
    .charAt(0)
    .toUpperCase();
  return (
    <div
      data-panel="cover"
      data-look="cover"
      className={cn('relative size-full overflow-hidden', light ? 'text-white' : 'text-[#141414]')}
      style={{ ...gradient(layout, 1), padding: L.coverPad }}
    >
      <span
        aria-hidden
        className={cn(
          'font-display pointer-events-none absolute -right-[0.08em] -bottom-[0.32em] text-[200px] leading-none font-semibold select-none',
          light ? 'text-white/[0.09]' : 'text-black/[0.07]',
        )}
      >
        {initial}
      </span>
      <div className="relative flex items-center gap-2" style={{ height: L.coverHead }}>
        <SiteIcon
          icon={icon}
          site={site}
          size="sm"
          className={cn(
            'shadow-sm',
            icon
              ? 'bg-white p-[3px]'
              : light
                ? 'bg-white/20 text-white'
                : 'bg-black/10 text-black/70',
          )}
        />
        <span
          className={cn(
            'truncate text-[12px] font-medium tracking-[0.01em]',
            light ? 'text-white/85' : 'text-black/70',
          )}
        >
          {site}
        </span>
      </div>
      <div
        className="font-display relative overflow-hidden text-[23px] leading-[27px] font-medium tracking-[-0.012em] text-balance break-words"
        style={{
          marginTop: L.coverGap,
          height: layout.titleLines * L.coverLine,
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: layout.titleLines,
        }}
      >
        {layout.title || t('card.untitled')}
      </div>
      {layout.description && (
        <p
          className={cn(
            'relative overflow-hidden text-[12.5px] leading-[18px]',
            light ? 'text-white/75' : 'text-black/65',
          )}
          style={{
            marginTop: L.coverDescGap,
            height: layout.descLines * L.coverDescLine,
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: layout.descLines,
          }}
        >
          {layout.description}
        </p>
      )}
      {note && <div className="relative">{note}</div>}
      <div aria-hidden style={{ height: layout.coverFoot }} />
      {layout.hostLabel && (
        // It steps aside for the hover bar, which rides the same foot (faces.css).
        <span
          data-host-label=""
          className={cn(
            'absolute bottom-[14px] left-[18px] flex items-center gap-1 text-[11px] font-medium tracking-[0.02em]',
            light ? 'text-white/70' : 'text-black/55',
          )}
        >
          {layout.hostLabel}
          <ArrowUpRight className="size-3" aria-hidden />
        </span>
      )}
    </div>
  );
}

function tint(layout: SiteParts): string {
  return `color-mix(in srgb, ${layout.palette.base} 22%, var(--surface-2))`;
}

/** The site's colors as a lit gradient: a glow in one corner, the base deepening across. */
/** An icon narrower than 64 px (a favicon): shown at 32 px in the tile, not blown up. */
const smallIcon = (icon: Row | null): boolean => {
  const width = Number(icon?.width) || 0;
  return width > 0 && width < 64;
};

function gradient(layout: SiteParts, strength: number): CSSProperties {
  const { base, glow } = layout.palette;
  const deep = `color-mix(in srgb, ${base} 78%, black)`;
  return {
    backgroundColor: base,
    backgroundImage: [
      `radial-gradient(110% 80% at 8% 0%, color-mix(in srgb, ${glow} ${Math.round(strength * 85)}%, transparent), transparent 62%)`,
      `radial-gradient(90% 70% at 100% 100%, ${deep}, transparent 70%)`,
      `linear-gradient(155deg, ${base}, ${deep})`,
    ].join(', '),
  };
}

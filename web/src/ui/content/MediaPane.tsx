// The left side of the overlay: what the item is. An image at full size, an article in the
// reader, a video's transcript, a note's text, a file to download, a saved web page (WP-10.12).
// Content that is not ready says so and how to get it (READ-01, READ-02, TEST-10, TEST-11). A
// product or lot shows its newest cut-out on the catalog plate (WP-10.19), and its original photo
// is always one press away (SHOP-07: "Preserve the original image"): the version strip under the
// picture (WP-10.63, ADR-0021 §3) previews the original, the cut-out and each effect, and shows
// the one the card shows. On a phone its controls sit
// inside the picture with 12 px insets and 40 px targets (audit #48). Reading (WP-10.55): an
// article or a bookmark whose readable copy is ready opens in Read, with Page one press away and
// a serif or sans face; a bookmark without one offers "Make readable" (reader switch on), says
// while the copy is being made, and shows the server's message when it could not be made.
//
// Never "No image was saved" (Direction A, approved 2026-11-14): the pane shows the first of
// 1. its picture; a page screenshot in a simple browser frame with the site in its bar, labeled a
//    screenshot, and "As you saw it when you saved it · {date}" under it;
// 2. for an article with its readable copy, the copy's opening on a paper sheet, which opens Read;
// 3. the page placard: the site's icon, site · domain, title, description and "Open site", on the
//    site's theme color (else its color). Pictures and products without a picture get it too.
import type { Row } from '@saver/extension/sync/merge';
import {
  ArrowUpRight,
  BookOpen,
  Camera,
  Download,
  ExternalLink,
  FileText,
  LoaderCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { canMakeReadable, readerPhase } from '@/core/reading';
import { createdMs, timeOf } from '@/core/scope';
import { isVideoMime, storedVideo } from '@/core/video';
import { displayTitle } from '@/core/text';
import { useApp } from '@/ui/app/context';
import { t } from '@/messages/t';
import { Button } from '@/ui/kit/button';
import { Segmented, SegmentedItem } from '@/ui/kit/controls';
import { cn } from '@/lib/cn';
import { formatBytes, formatDateTime, host, siteName, sourceLine } from '@/ui/library/format';
import { SiteIcon } from '@/ui/library/marks';
import {
  aspect,
  chosenAsset,
  hexColor,
  previewAsset,
  shownAsset,
  siteIcon,
  useAssetUrl,
  useKnownThumbnail,
} from '@/ui/library/media';
import { effectsEditor } from '@/ui/library/effects_editor';
import { OnCardPill, VersionStrip } from '@/ui/library/VersionStrip';
import { shownVersionId, versionsOf } from '@/ui/library/versions';
import { downloadAsset } from '@/ui/library/organize/download';
import { act } from '@/ui/library/organize/errors';
import {
  articleImageIds,
  dataUrl,
  READER_FONTS,
  readerDocument,
  readerHeader,
  READER_SANDBOX,
  type ReaderFont,
} from './reader';
import { LinkedVideoPane, StoredVideoPane } from './VideoPlayer';

export function MediaPane({ item }: { item: Row }) {
  const { library } = useApp();
  const assets = library.assets.get(item.id);
  const reading = library.index.reading.get(item.id);
  const transcript = library.index.transcripts.get(item.id);
  // A stored video (WP-10.60), and an older file that is one (a Mac import), plays here.
  const video = storedVideo(item, assets);
  if (video) {
    const name = (item.title as string) || t('type.video');
    return (
      <StoredVideoPane
        key={item.id}
        item={item}
        video={video}
        transcript={transcript}
        assets={assets ?? []}
        download={<DownloadButton asset={video} name={name} />}
      />
    );
  }
  switch (item.type) {
    case 'article':
    case 'bookmark':
      return <ReadingPane key={item.id} item={item} reading={reading} assets={assets ?? []} />;
    case 'video':
      return (
        <LinkedVideoPane key={item.id} item={item} transcript={transcript} assets={assets ?? []} />
      );
    case 'note':
      return (
        <div className="grid size-full place-items-center overflow-y-auto p-8 md:p-14">
          <div className="w-full max-w-[62ch] rounded-2xl bg-surface px-8 py-9 text-[17px] leading-[1.65] whitespace-pre-wrap shadow-(--card-shadow) md:px-12 md:py-12">
            {(item.body_md as string) || (item.title as string) || t('card.emptyNote')}
          </div>
        </div>
      );
    case 'text':
      return (
        <div className="grid size-full place-items-center overflow-y-auto p-8 md:p-16">
          <figure className="max-w-[34ch] text-center">
            <span aria-hidden className="font-display block text-[44px] leading-none text-muted/60">
              {'“'}
            </span>
            <blockquote className="font-display my-3 text-[27px] leading-[1.35] tracking-[-0.01em] whitespace-pre-wrap md:text-[32px]">
              {(item.body_md as string) || (item.title as string) || t('card.emptyNote')}
            </blockquote>
            <span aria-hidden className="font-display block text-[44px] leading-none text-muted/60">
              {'”'}
            </span>
            {sourceLine(item) && (
              <figcaption className="mt-5 text-[13px] text-muted">{sourceLine(item)}</figcaption>
            )}
          </figure>
        </div>
      );
    case 'file':
      return <FilePane item={item} assets={assets ?? []} />;
    case 'link':
      return <LinkPane item={item} assets={assets} />;
    default:
      return <ImagePane key={item.id} item={item} assets={assets} />;
  }
}

function ImagePane({ item, assets }: { item: Row; assets: Row[] | undefined }) {
  const { library } = useApp();
  const product = library.products.get(item.id);
  // Its versions (WP-10.63, ADR-0021 §3): the strip under the picture previews each, and the
  // original is always one press away (SHOP-07). With the effects editor (WP-10.64) a picture with
  // only its original gets the strip too, for its "New effect" tile.
  const versions = useMemo(() => versionsOf(item, assets), [item, assets]);
  const shownId = shownVersionId(item, assets, product, versions);
  const strip = versions.length > 1 || (effectsEditor.available && versions.length > 0);
  const [view, setView] = useState<string | null>(null);
  const viewing = strip
    ? (versions.find((v) => v.id === view) ?? versions.find((v) => v.id === shownId) ?? versions[0])
    : null;
  const asset = viewing ? viewing.asset : shownAsset(item, assets, product);
  // A cut-out (the card image, or the raw one) sits on the catalog plate.
  const onPlate = asset?.role === 'polished' || asset?.role === 'cutout';
  const { cache } = useApp();
  const { url, failed } = useAssetUrl(asset?.role === 'screenshot' ? null : asset);
  // Already here when the overlay opened (loaded ahead, or opened before): no fade.
  const sha = (asset?.sha256 as string | undefined) ?? null;
  const [instant] = useState(() => Boolean(sha && cache?.known?.(sha)));
  // While the full picture loads, the card's thumbnail stands in for it at the same size.
  const thumb = useKnownThumbnail(asset?.role === 'screenshot' ? null : asset, assets);
  if (!asset) {
    const arriving = (assets ?? []).some((a) => a.state === 'pending_upload');
    if (arriving) return <Notice text={t('media.arriving')} />;
    // No picture at all: the page placard, as a link without one shows.
    return (
      <div className="size-full" data-pane="image" data-fallback="placard">
        <Placard item={item} assets={assets} />
      </div>
    );
  }
  if (asset.role === 'screenshot') {
    return (
      <div className="size-full overflow-y-auto" data-pane="image" data-fallback="screenshot">
        <div className="flex min-h-full flex-col items-center justify-center gap-3 px-5 py-5 md:gap-4 md:px-[72px] md:py-12">
          <ScreenshotFrame item={item} shot={asset} assets={assets} />
        </div>
      </div>
    );
  }
  const src = url ?? thumb;
  const image = src ? (
    <img
      src={src}
      alt={(item.title as string) ?? ''}
      data-asset-id={String(asset.id)}
      data-standin={url ? undefined : ''}
      className={cn(
        !instant && !thumb && 'img-fade',
        'max-h-full max-w-full object-contain',
        // The stand-in fills the space the picture takes when it is larger than the pane (most).
        !url || onPlate ? 'size-full' : 'rounded-lg shadow-[0_4px_30px_-6px_rgb(0_0_0/0.25)]',
      )}
    />
  ) : null;
  return (
    <div data-pane="image" className="flex size-full flex-col">
      <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center p-6 md:p-12">
        {image && onPlate ? (
          <div className="catalog-frame grid aspect-square max-h-full w-full max-w-[min(100%,72vh)] place-items-center">
            <div className="catalog-plate grid size-full place-items-center overflow-hidden">
              {image}
            </div>
          </div>
        ) : image ? (
          image
        ) : failed ? (
          <Notice text={t('image.unavailable')} />
        ) : (
          <LoaderCircle
            className="size-5 animate-spin text-muted"
            aria-label={t('media.loading')}
          />
        )}
        {viewing && viewing.id === shownId && <OnCardPill />}
      </div>
      {strip && viewing && (
        <VersionStrip
          item={item}
          details={product}
          versions={versions}
          viewing={viewing.id}
          shownId={shownId}
          onView={setView}
        />
      )}
    </div>
  );
}

function DownloadButton({
  asset,
  name,
  className,
}: {
  asset: Row;
  name: string;
  className?: string;
}) {
  const { account, cache, notify } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      className={className}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await downloadAsset(
            cache,
            asset,
            name,
            isVideoMime(asset.mime) ? account.blobs : undefined,
          );
        } catch {
          notify(t('media.downloadFailed'), 'error');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download />
      {t('media.download', { size: formatBytes(Number(asset.bytes) || 0) })}
    </Button>
  );
}

function FilePane({ item, assets }: { item: Row; assets: Row[] }) {
  const original = assets.find((a) => a.role === 'original');
  return (
    <div className="grid size-full place-items-center p-8 text-center">
      <div>
        <FileText className="mx-auto size-12 text-muted" aria-hidden />
        <p className="mt-3 text-[15px] font-medium">{(item.title as string) || t('card.file')}</p>
        {original?.state === 'uploaded' ? (
          <DownloadButton
            asset={original}
            name={(item.title as string) || 'file'}
            className="mt-4"
          />
        ) : (
          <p className="mt-2 text-[13px] text-muted">
            {original ? t('media.arriving') : t('media.noFile')}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * A saved web page (LIB-15, ADR-0013 §2): its page screenshot in a browser frame, else its
 * preview image; with neither, the opening of its readable copy (`opening`) or the page placard.
 * Its title, description and Open site are in the details column too; the user's note is there
 * alone, never here as the page's description.
 */
function LinkPane({
  item,
  assets,
  actions,
  note,
  opening,
}: {
  item: Row;
  assets: Row[] | undefined;
  /** More buttons (Make readable). */
  actions?: ReactNode;
  /** A line under them (the readable copy's state). */
  note?: ReactNode;
  /** What stands in for a picture before the placard (the readable copy's opening). */
  opening?: ReactNode;
}) {
  const list = (assets ?? []).filter(
    (a) => a.state === 'uploaded' && a.deleted_at == null && String(a.mime).startsWith('image/'),
  );
  // A version the user chose (items.shown_asset_id, ADR-0021 §1) wins over the page screenshot, as
  // it does on the card (the WP-10.63 review); previewAsset returns it first.
  const chosen = chosenAsset(item, assets);
  const shot = chosen
    ? chosen.role === 'screenshot'
      ? chosen
      : null
    : (list.find((a) => a.role === 'screenshot') ?? null);
  const preview = shot ? null : previewAsset(item, assets);
  const site = siteName(item);
  if (!shot && !preview) {
    return (
      <div className="size-full" data-pane="link" data-fallback={opening ? 'reader' : 'placard'}>
        {opening ?? <Placard item={item} assets={assets} actions={actions} note={note} />}
      </div>
    );
  }
  return (
    <div className="size-full overflow-y-auto" data-pane="link">
      <div className="mx-auto flex min-h-full w-full flex-col items-center justify-center gap-3 px-5 py-5 md:gap-4 md:px-[72px] md:py-12">
        {shot ? (
          <ScreenshotFrame item={item} shot={shot} assets={assets} />
        ) : (
          <div className="w-full max-w-[860px] overflow-hidden rounded-2xl bg-surface shadow-(--card-shadow) ring-1 ring-ink/6">
            <PageImage asset={preview!} alt={t('media.pagePreview', { site: site ?? '' })} hero />
          </div>
        )}
        {(actions || note) && (
          <div className="flex w-full max-w-[700px] flex-col items-center text-center">
            {actions && <div className="flex flex-wrap justify-center gap-2.5">{actions}</div>}
            {note}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The page placard: the site's icon on a white tile, "site · domain", the title, the description
 * and Open site, on the site's theme color (else its color), filling the pane. No letter in a
 * frame, no "No image was saved".
 */
function Placard({
  item,
  assets,
  actions,
  note,
}: {
  item: Row;
  assets: Row[] | undefined;
  actions?: ReactNode;
  note?: ReactNode;
}) {
  const icon = siteIcon(assets);
  const site = siteName(item);
  const domain = host(item);
  const title = displayTitle(item) || (item.source_title as string) || site;
  const description =
    typeof item.source_description === 'string' ? item.source_description.trim() : '';
  const href =
    typeof item.source_url === 'string' && /^https?:/i.test(item.source_url)
      ? item.source_url
      : null;
  return (
    <div
      className="grid size-full place-items-center overflow-y-auto px-6 py-10 md:px-[72px]"
      style={{ background: siteBackdrop(item) }}
    >
      <div data-panel="text" className="flex w-full max-w-[420px] flex-col items-start gap-3">
        {/* The site's own icon on its white tile; without one, no letter in a frame. */}
        {icon && (
          <span className="grid size-14 place-items-center rounded-[13px] bg-white shadow-[0_1px_2px_rgb(0_0_0/0.08)]">
            <SiteIcon icon={icon} site={site} size="md" className="size-[42px] rounded-[5px]" />
          </span>
        )}
        <span className="flex min-w-0 max-w-full items-center gap-1.5 text-[12px] text-ink/65">
          <span className="truncate">{site ?? t(`type.${item.type as string}`)}</span>
          {domain && domain !== site && (
            <>
              <span aria-hidden>{'·'}</span>
              <span className="truncate">{domain}</span>
            </>
          )}
        </span>
        <h2 className="font-display text-[24px] leading-[1.15] tracking-[-0.012em] break-words md:text-[28px]">
          {title || t('card.untitled')}
        </h2>
        {description && (
          <p className="text-[13px] leading-[1.5] break-words text-ink/70">{description}</p>
        )}
        {href || actions ? (
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            {href ? <OpenLink href={href} /> : null}
            {actions}
          </div>
        ) : null}
        {note}
      </div>
    </div>
  );
}

/** The tint of a page without a picture: its theme color (else its color) on the pane. */
function siteBackdrop(item: Row): string {
  const color = hexColor(item.source_theme_color) ?? hexColor(item.dominant_color);
  if (!color) return 'color-mix(in srgb, var(--ink) 4%, var(--surface-2))';
  return `linear-gradient(160deg, color-mix(in srgb, ${color} 32%, var(--surface-2)), color-mix(in srgb, ${color} 10%, var(--surface-2)))`;
}

/**
 * A page screenshot in a simple browser frame: three quiet dots and the site in its bar, then the
 * page; labeled a screenshot in the bar (screenshots are always labeled), and under it "As you saw
 * it when you saved it" with the time it was taken.
 */
function ScreenshotFrame({
  item,
  shot,
  assets,
}: {
  item: Row;
  shot: Row;
  assets: Row[] | undefined;
}) {
  const icon = siteIcon(assets);
  const site = siteName(item);
  const domain = host(item) ?? site ?? '';
  const taken = timeOf(shot.created_at) ?? createdMs(item);
  return (
    <figure
      data-frame="browser"
      className="m-0 flex w-full max-w-[700px] flex-col items-center gap-4"
    >
      <div className="w-full overflow-hidden rounded-xl bg-surface shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_30px_60px_-20px_rgb(0_0_0/0.45)]">
        <div className="flex h-[34px] items-center gap-3 bg-[color-mix(in_srgb,var(--ink)_9%,var(--surface))] px-3">
          <span aria-hidden className="flex shrink-0 gap-1.5">
            <span className="size-[9px] rounded-full bg-ink/20" />
            <span className="size-[9px] rounded-full bg-ink/20" />
            <span className="size-[9px] rounded-full bg-ink/20" />
          </span>
          <div
            aria-label={t('media.pageAddress')}
            className="flex h-[22px] min-w-0 flex-1 items-center gap-[7px] rounded-[7px] bg-surface px-2.5 text-[11.5px] text-muted"
          >
            <SiteIcon icon={icon} site={site} size="xs" className="size-3 rounded-[2px]" />
            <span className="truncate">{domain}</span>
          </div>
          <span className="shrink-0 font-mono text-[10px] font-medium tracking-[0.06em] text-muted uppercase">
            {t('media.screenshot')}
          </span>
        </div>
        <div className="max-h-[min(64vh,860px)] overflow-y-auto overscroll-contain bg-surface-2">
          <PageImage asset={shot} alt={t('media.pageScreenshot')} />
        </div>
      </div>
      <figcaption className="flex items-center gap-2 text-[12px] text-muted">
        <Camera aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
        {t('media.asSaved', { date: formatDateTime(taken) })}
      </figcaption>
    </figure>
  );
}

/** An image at the pane's width, its height known from the row so nothing jumps as it loads. */
function PageImage({ asset, alt, hero = false }: { asset: Row; alt: string; hero?: boolean }) {
  const { url, failed } = useAssetUrl(asset);
  const ratio = aspect(asset);
  const shape = hero ? Math.min(Math.max(ratio ?? 1.9, 1.2), 2.6) : (ratio ?? 1.6);
  return (
    <div
      className={cn('relative w-full', hero && 'max-h-[56vh]')}
      style={{ aspectRatio: String(shape) }}
    >
      {url ? (
        <img
          src={url}
          alt={alt}
          draggable={false}
          className={cn(
            'img-fade absolute inset-0 size-full',
            hero ? 'object-cover' : 'object-cover object-top',
          )}
        />
      ) : failed ? (
        <div className="absolute inset-0 grid place-items-center">
          <span className="text-[13px] text-muted">{t('image.unavailable')}</span>
        </div>
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <LoaderCircle
            className="size-5 animate-spin text-muted"
            aria-label={t('media.loading')}
          />
        </div>
      )}
    </div>
  );
}

function OpenLink({ href }: { href: string }) {
  return (
    <Button
      asChild
      variant="primary"
      className="h-[34px] rounded-full px-3.5 text-[12.5px] font-semibold"
    >
      <a href={href} target="_blank" rel="noreferrer noopener">
        {t('overlay.action.openSite')}
        <ArrowUpRight strokeWidth={2} />
      </a>
    </Button>
  );
}

const READER_FONT_KEY = 'saver.reader.font';

/** The reader's face, kept per browser (a convenience: without storage it is serif). */
function useReaderFont(): [ReaderFont, (f: ReaderFont) => void] {
  const [font, setFont] = useState<ReaderFont>(() => {
    try {
      return localStorage.getItem(READER_FONT_KEY) === 'sans' ? 'sans' : 'serif';
    } catch {
      return 'serif';
    }
  });
  return [
    font,
    (next) => {
      setFont(next);
      try {
        localStorage.setItem(READER_FONT_KEY, next);
      } catch {
        // Remembering the face is a convenience.
      }
    },
  ];
}

/**
 * An article or a bookmark. With its readable copy ready: Read (the copy) or Page (the saved web
 * page), and the face. Without one: the saved page, with "Make readable" when it can be offered,
 * a line while the copy is being made, or the server's message when it could not be made.
 */
function ReadingPane({
  item,
  reading,
  assets,
}: {
  item: Row;
  reading: Row | undefined;
  assets: Row[];
}) {
  const { library, organize, notify } = useApp();
  const phase = readerPhase(reading);
  const [mode, setMode] = useState<'read' | 'page'>('read');
  const [font, setFont] = useReaderFont();
  const [asking, setAsking] = useState(false);
  if (phase === 'available' && reading) {
    return (
      <div className="relative size-full" data-pane="reading" data-reader-mode={mode}>
        {mode === 'read' ? (
          <ArticleFrame item={item} reading={reading} assets={assets} font={font} />
        ) : (
          <LinkPane
            item={item}
            assets={assets}
            opening={
              <ReaderOpening
                item={item}
                reading={reading}
                assets={assets}
                onOpen={() => setMode('read')}
              />
            }
          />
        )}
        <div className="absolute top-3 left-3 flex flex-wrap gap-2 md:top-4 md:left-4">
          <Segmented
            type="single"
            value={mode}
            aria-label={t('reader.mode')}
            onValueChange={(v) => v && setMode(v as 'read' | 'page')}
            className="bg-surface/80 shadow-sm backdrop-blur-md"
            data-reader-modes=""
          >
            <SegmentedItem value="read">{t('reader.mode.read')}</SegmentedItem>
            <SegmentedItem value="page">{t('reader.mode.page')}</SegmentedItem>
          </Segmented>
          {mode === 'read' && (
            <Segmented
              type="single"
              value={font}
              aria-label={t('reader.font')}
              onValueChange={(v) => v && setFont(v as ReaderFont)}
              className="bg-surface/80 shadow-sm backdrop-blur-md"
              data-reader-fonts=""
            >
              <SegmentedItem value="serif" className="font-display">
                {t('reader.font.serif')}
              </SegmentedItem>
              <SegmentedItem value="sans">{t('reader.font.sans')}</SegmentedItem>
            </Segmented>
          )}
        </div>
      </div>
    );
  }
  const offer = canMakeReadable(item, library.index, library.ai.reader);
  const actions = offer ? (
    <Button
      className="h-10 rounded-full px-5"
      disabled={asking}
      data-make-readable=""
      onClick={async () => {
        setAsking(true);
        await act(notify, () => organize.makeReadable(item.id), t('reader.started'));
        setAsking(false);
      }}
    >
      <BookOpen />
      {t('reader.makeReadable')}
    </Button>
  ) : null;
  let note: ReactNode = null;
  if (phase === 'link_saved' || phase === 'preparing') {
    note = (
      <p
        className="mt-4 flex items-center gap-2 text-[13px] text-muted"
        data-reader-state="preparing"
        role="status"
      >
        <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
        {t('reader.preparing')}
      </p>
    );
  } else if (phase === 'failed' || phase === 'unsupported') {
    const said = typeof reading?.error === 'string' ? reading.error.trim() : '';
    note = (
      <p className="mt-4 text-[13px] text-muted" data-reader-state={phase} role="status">
        {said || t(`reader.${phase}`)}
      </p>
    );
  }
  return <LinkPane item={item} assets={assets} actions={actions} note={note} />;
}

/** The first paragraphs of an article's readable copy, as plain text (at most `max` characters). */
export function openingParagraphs(html: string, max = 900): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  let used = 0;
  for (const p of doc.querySelectorAll('p')) {
    const text = (p.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text || p.closest('section, figure, figcaption, aside, nav')) continue;
    out.push(text);
    used += text.length;
    if (used >= max || out.length >= 4) break;
  }
  return out;
}

/**
 * A readable article with no picture: the opening of its readable copy on a paper sheet, which
 * opens Read. While the copy loads it shows its header; when it cannot be read, the placard.
 */
function ReaderOpening({
  item,
  reading,
  assets,
  onOpen,
}: {
  item: Row;
  reading: Row;
  assets: Row[];
  onOpen(): void;
}) {
  const { cache } = useApp();
  const html = assets.find((a) => a.id === reading.html_asset_id && a.state === 'uploaded');
  const [text, setText] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const key = html ? `${html.sha256}|${html.bucket}|${html.storage_path}` : null;
  useEffect(() => {
    if (!html) return;
    let alive = true;
    cache
      .text({
        sha256: html.sha256 as string,
        bucket: html.bucket as string,
        storage_path: html.storage_path as string,
        mime: 'text/html',
      })
      .then((source) => alive && setText(openingParagraphs(source)))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [cache, key]); // the file, not the rows it came from
  if (!html || failed || (text !== null && text.length === 0)) {
    return <Placard item={item} assets={assets} />;
  }
  const header = readerHeader(item, reading);
  const kicker = [header.kicker, header.meta].filter(Boolean).join(' · ');
  return (
    <div className="relative grid size-full justify-items-center overflow-hidden px-5 pt-10 md:px-[72px]">
      <button
        type="button"
        onClick={onOpen}
        aria-label={t('media.openReader')}
        data-reader-opening=""
        className="group flex h-full w-full max-w-[560px] flex-col gap-3 overflow-hidden rounded-t-[10px] bg-(--paper) px-7 pt-7 text-left text-(--paper-ink) shadow-[0_20px_40px_-16px_rgb(0_0_0/0.35)] ring-1 ring-(--paper-rule) transition-transform duration-(--dur) ease-(--ease-out) hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none md:px-[30px]"
      >
        {kicker && (
          <span className="font-mono text-[10px] font-medium tracking-[0.06em] text-(--paper-muted) uppercase">
            {kicker}
          </span>
        )}
        {header.title && (
          <span className="font-display text-[24px] leading-[1.2] tracking-[-0.01em]">
            {header.title}
          </span>
        )}
        {text === null ? (
          <LoaderCircle aria-hidden className="mt-2 size-4 animate-spin text-(--paper-muted)" />
        ) : (
          text.map((p, i) => (
            <span key={i} className="font-display block text-[15px] leading-[1.65] opacity-85">
              {p}
            </span>
          ))
        )}
      </button>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-linear-to-b from-transparent to-surface-2"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute bottom-6 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-surface px-3.5 py-1.5 text-[12.5px] font-medium shadow-(--card-shadow)"
      >
        <BookOpen className="size-3.5" />
        {t('media.openReader')}
      </span>
    </div>
  );
}

/** The saved article in the sandboxed frame (reader.ts), in the theme's colors. */
function ArticleFrame({
  item,
  reading,
  assets,
  font,
}: {
  item: Row;
  reading: Row;
  assets: Row[];
  font: ReaderFont;
}) {
  const { cache, prefs } = useApp();
  const html = assets.find((a) => a.id === reading.html_asset_id && a.state === 'uploaded');
  const [loaded, setLoaded] = useState<{ source: string; urls: Map<string, string> } | null>(null);
  const [failed, setFailed] = useState(false);
  // Every sync of the item or its assets gives new rows; the frame is drawn again only when what
  // it shows changed. The article and its images load (and are encoded) only when the file or an
  // image changed; the header, the face and the theme only rebuild the document's text.
  const htmlKey = html ? `${html.sha256}|${html.bucket}|${html.storage_path}` : null;
  const imageRows = assets.filter((a) => a.role === 'article_image' && a.state === 'uploaded');
  const imagesKey = imageRows
    .map((a) => `${a.id}|${a.sha256}|${a.bucket}|${a.storage_path}|${a.mime}`)
    .sort()
    .join(',');
  const file = useMemo(() => html, [htmlKey]);
  const images = useMemo(() => new Map(imageRows.map((a) => [a.id, a])), [imagesKey]);
  const now = readerHeader(item, reading);
  const header = useMemo(
    () => now,
    [now.kicker, now.title, now.meta], // the header's text, not the rows it came from
  );
  // The frame is drawn again when the theme changes, so its colors follow it.
  const look = `${prefs?.theme}|${prefs?.preset}|${prefs?.accent}`;

  useEffect(() => {
    if (!file) return;
    let alive = true;
    (async () => {
      const source = await cache.text({
        sha256: file.sha256 as string,
        bucket: file.bucket as string,
        storage_path: file.storage_path as string,
        mime: 'text/html',
      });
      const urls = new Map<string, string>();
      for (const id of articleImageIds(source)) {
        const a = images.get(id);
        if (!a) continue;
        try {
          const blob = await cache.blob({
            sha256: a.sha256 as string,
            bucket: a.bucket as string,
            storage_path: a.storage_path as string,
            mime: a.mime as string,
          });
          urls.set(id, await dataUrl(blob));
        } catch {
          // An image that cannot load is left out, never replaced.
        }
      }
      if (alive) setLoaded({ source, urls });
    })().catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [cache, file, images]);

  const doc = useMemo(() => {
    if (!loaded) return null;
    const root = document.documentElement;
    const css = getComputedStyle(root);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return readerDocument(
      loaded.source,
      (id) => loaded.urls.get(id) ?? null,
      {
        ink: v('--ink'),
        muted: v('--muted'),
        bg: v('--surface-2'),
        accent: v('--accent'),
        line: v('--line'),
        paper: v('--f-paper'),
        paperInk: v('--f-paper-ink'),
        recipeRule: v('--f-recipe-rule'),
        recipeMargin: v('--f-recipe-margin'),
        font: READER_FONTS[font],
        scheme: root.dataset.theme === 'dark' ? 'dark' : 'light',
      },
      header,
    );
  }, [loaded, header, font, look]); // `look`: the theme's colors, read through the computed style

  if (!html) return <Notice text={t('reading.arriving')} />;
  if (failed)
    return (
      <Notice
        text={t('reading.failedHere')}
        action={
          item.source_url
            ? { href: String(item.source_url), label: t('media.openLink') }
            : undefined
        }
      />
    );
  if (!doc) return <Notice text={t('media.loading')} spin />;
  return (
    <iframe
      title={(item.title as string) || t('reading.title')}
      sandbox={READER_SANDBOX}
      srcDoc={doc}
      className="size-full border-0"
      referrerPolicy="no-referrer"
      data-reader-frame=""
    />
  );
}

function Notice({
  text,
  action,
  spin,
}: {
  text: string;
  action?: { href: string; label: string };
  spin?: boolean;
}) {
  return (
    <div className="grid size-full place-items-center p-8 text-center">
      <div className="max-w-[44ch]">
        {spin && (
          <LoaderCircle className="mx-auto mb-3 size-5 animate-spin text-muted" aria-hidden />
        )}
        <p className="text-[14px] text-muted">{text}</p>
        {action && (
          <Button asChild className="mt-5 rounded-full">
            <a href={action.href} target="_blank" rel="noreferrer noopener">
              <ExternalLink />
              {action.label}
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}

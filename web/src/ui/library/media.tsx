// Images from the display cache (blobs/cache.ts): which asset a card or the overlay shows, and an
// <img> that loads it when it comes into view. Web pages (WP-10.12) show their page screenshot,
// else their preview image, else their article's image; their site icon goes beside the site's
// name. Products and auction lots (WP-10.19) show their newest cut-out (`polished`) unless the item
// uses its original (`product_details.polish_params.use_original`), else the original.
//
// Image versions (WP-10.63, ADR-0021 §1): an item shows the version `items.shown_asset_id` names
// when it is valid (a live, uploaded image of the same item, of a role that may be shown), on every
// surface: chosenAsset() comes first in shownAsset (fullAsset), cardAsset, catalogAsset, previewAsset
// and videoPoster. Otherwise the rule is today's. The raw cut-out (`cutout`) and baked effects
// (`effect`) are versions only: no fallback ever shows one. The cases are pinned in
// tools/fixtures/shown-image-cases.json (vitest:shown_image), which SaverCore adopts later.
import { thumbnailSize } from '@saver/extension/blob/thumbnail';
import type { Row } from '@saver/extension/sync/merge';
import { ImageOff } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';
import { compareCreated } from '@/core/instant';
import { storedVideo } from '@/core/video';
import { t } from '@/messages/t';
import { useLive } from '@/data/live';
import { useApp } from '@/ui/app/context';

const uploaded = (a: Row) => a.state === 'uploaded' && a.deleted_at == null;
const imageish = (a: Row) => typeof a.mime === 'string' && a.mime.startsWith('image/');
/** Roles `items.shown_asset_id` may name (migration 0045's check; ADR-0021 §1). */
export const SHOWN_ROLES: ReadonlySet<string> = new Set([
  'original',
  'screenshot',
  'preview',
  'polished',
  'cutout',
  'effect',
]);
/** Versions made from the item's picture: shown only when chosen, never by a fallback. */
export const VERSION_ROLES: ReadonlySet<string> = new Set(['cutout', 'effect']);
const version = (a: Row) => VERSION_ROLES.has(a.role as string);

/**
 * The version `items.shown_asset_id` names, when it is one the item may show: live, uploaded, an
 * image, the same item's, of a SHOWN_ROLES role. Null otherwise (none chosen, deleted, another
 * item's, still uploading, not a picture): the item shows its picture by today's rule.
 */
export function chosenAsset(item: Row, assets: Row[] | undefined): Row | null {
  const id = item.shown_asset_id;
  if (typeof id !== 'string' || !id) return null;
  const a = (assets ?? []).find((x) => x.id === id);
  return a &&
    uploaded(a) &&
    imageish(a) &&
    a.item_id === item.id &&
    SHOWN_ROLES.has(a.role as string)
    ? a
    : null;
}
const area = (a: Row) => (Number(a.width) || 0) * (Number(a.height) || 0);
/** Items that are a web page: their card is the page's preview (LIB-15, ADR-0013 §2). */
const WEBSITE = new Set(['bookmark', 'link', 'article', 'video']);
export const isWebsite = (item: Row) => WEBSITE.has(item.type as string);
/** Items shown as catalog cards, with a cut-out when there is one (WP-10.19). */
export const isListing = (item: Row) => item.type === 'product' || item.type === 'auction';

/** A site's chosen icon (role `icon`), shown beside its name; never a card's main image. */
export function siteIcon(assets: Row[] | undefined): Row | null {
  return (assets ?? []).find((a) => uploaded(a) && a.role === 'icon' && imageish(a)) ?? null;
}

/**
 * What a saved web page looks like: its page screenshot, else its preview image (`og:image`),
 * else any other picture it has (an older save's cover), else the largest image of its article.
 * The icon is not a preview.
 */
export function previewAsset(item: Row, assets: Row[] | undefined): Row | null {
  const chosen = chosenAsset(item, assets);
  if (chosen) return chosen;
  const list = (assets ?? []).filter(
    (a) =>
      uploaded(a) && a.role !== 'icon' && !version(a) && (a.role === 'thumbnail' || imageish(a)),
  );
  const articleImage =
    list
      .filter((a) => a.role === 'article_image')
      .reduce<Row | null>((best, a) => (best && area(best) >= area(a) ? best : a), null) ?? null;
  return (
    list.find((a) => a.role === 'screenshot') ??
    list.find((a) => a.role === 'preview') ??
    list.find((a) => a.role === 'thumbnail') ??
    list.find((a) => a.id === item.cover_asset_id) ??
    list.find((a) => a.role === 'polished' || a.role === 'original') ??
    articleImage
  );
}

/** Pictures a cover thumbnail is made from (acquire/save.ts writeCover); never a cut-out. */
const THUMBNAIL_SOURCES = new Set(['screenshot', 'preview', 'original']);

/**
 * The thumbnail made from `picture` (review 2026-11-08: cards loaded full-size screenshots):
 * the cover's thumbnail is written right after its picture (writeCover), at thumbnailSize of it
 * (tools/fixtures/thumbnail-cases). So it is the first thumbnail after the picture (UUIDv7 ids
 * sort by creation), and only when its size is the picture's scaled: a thumbnail of another
 * picture (an older cover, a cover set without one) is never shown in its place. Null when there
 * is none, or it is not uploaded.
 */
export function thumbnailOf(picture: Row | null, assets: Row[] | undefined): Row | null {
  if (!picture || !THUMBNAIL_SOURCES.has(picture.role as string)) return null;
  const width = Number(picture.width);
  const height = Number(picture.height);
  if (!(width > 0 && height > 0)) return null;
  const id = String(picture.id);
  let next: Row | null = null;
  for (const a of assets ?? []) {
    if (a.role !== 'thumbnail' || a.item_id !== picture.item_id || a.deleted_at != null) continue;
    if (String(a.id) <= id) continue;
    if (!next || String(a.id) < String(next.id)) next = a;
  }
  if (!next || !uploaded(next)) return null;
  const size = thumbnailSize(width, height);
  return Number(next.width) === size.width && Number(next.height) === size.height ? next : null;
}

/** The newest cut-out of an item (03: a Re-run or new params add one; older rows stay). */
export function polishedAsset(assets: Row[] | undefined): Row | null {
  let best: Row | null = null;
  for (const a of assets ?? []) {
    if (!uploaded(a) || a.role !== 'polished' || !imageish(a)) continue;
    if (!best || newer(a, best)) best = a;
  }
  return best;
}

// By the instant, not the text (core/instant.ts): a cut-out just made here has no created_at yet.
function newer(a: Row, b: Row): boolean {
  const c = compareCreated(a, b);
  if (c !== 0) return c > 0;
  const s = Number(a.seq) - Number(b.seq);
  if (Number.isFinite(s) && s !== 0) return s > 0;
  return String(a.id) > String(b.id);
}

/** The item's own photo: its cover, else an original image. Never a cut-out. */
/** Roles of a picture as saved that `shown_asset_id` may name (0045's version roles, less the made ones). */
const ORIGINAL_ROLES = new Set(['original', 'screenshot', 'preview']);

export function originalAsset(item: Row, assets: Row[] | undefined): Row | null {
  const list = (assets ?? []).filter((a) => uploaded(a) && imageish(a) && !version(a));
  return (
    // The cover only when it is a picture an item may show (0045): a stored video's cover is its
    // poster thumbnail, which "Use original" could not choose and effects should not start from.
    list.find((a) => a.id === item.cover_asset_id && ORIGINAL_ROLES.has(a.role as string)) ??
    list.find((a) => a.role === 'original') ??
    null
  );
}

/** The user chose the original photo over a cut-out (DEC-09). */
export function usesOriginal(product: Row | undefined): boolean {
  const params = product?.polish_params as Record<string, unknown> | null | undefined;
  return params?.use_original === true;
}

/** The small image of a product or lot without its cut-out: thumbnail, cover, an original. */
function plainCardAsset(item: Row, assets: Row[] | undefined): Row | null {
  const list = (assets ?? []).filter((a) => uploaded(a) && !version(a));
  return (
    list.find((a) => a.role === 'thumbnail') ??
    list.find(
      (a) =>
        a.id === item.cover_asset_id && imageish(a) && a.role !== 'icon' && a.role !== 'polished',
    ) ??
    list.find(
      (a) =>
        (a.role === 'original' || a.role === 'screenshot' || a.role === 'preview') && imageish(a),
    ) ??
    null
  );
}

/**
 * A catalog card's picture: the newest cut-out unless the item uses its original, else the
 * original. Without the item's details row (`product`) a cut-out is still shown: the row is what
 * says "use the original", and a missing row says nothing.
 */
export function catalogAsset(
  item: Row,
  assets: Row[] | undefined,
  product: Row | undefined,
): { asset: Row | null; polished: boolean } {
  // A chosen version sits on the plate as the cut-out does when it is one (transparent).
  const chosen = chosenAsset(item, assets);
  if (chosen) return { asset: chosen, polished: chosen.role === 'polished' };
  const cut = usesOriginal(product) ? null : polishedAsset(assets);
  if (cut) return { asset: cut, polished: true };
  return { asset: plainCardAsset(item, assets) ?? siteIcon(assets), polished: false };
}

/**
 * A stored video's poster (WP-10.60): its cover (the thumbnail web capture and the extension
 * make, or a screenshot of the player the extension keeps as the cover without a thumbnail),
 * else a thumbnail, a screenshot or a preview image. Never the video. Null when it has none yet.
 */
export function videoPoster(item: Row, assets: Row[] | undefined): Row | null {
  const chosen = chosenAsset(item, assets);
  if (chosen) return chosen;
  const list = (assets ?? []).filter(
    (a) => uploaded(a) && a.role !== 'icon' && a.role !== 'original' && !version(a) && imageish(a),
  );
  return (
    list.find((a) => a.id === item.cover_asset_id) ??
    list.find((a) => a.role === 'thumbnail') ??
    list.find((a) => a.role === 'screenshot') ??
    list.find((a) => a.role === 'preview') ??
    null
  );
}

/**
 * The small image of a card: for a web page its preview; for a product or lot its catalog
 * picture when its details row is given (else the original, as before cut-outs); otherwise the
 * thumbnail, else the cover, else an original, screenshot or preview image. A site icon only when
 * nothing else is.
 */
export function cardAsset(item: Row, assets: Row[] | undefined, product?: Row): Row | null {
  // A chosen version: its own bytes (versions have no thumbnail; they are at most 2048 px).
  const chosen = chosenAsset(item, assets);
  if (chosen) return chosen;
  if (storedVideo(item, assets)) return videoPoster(item, assets);
  if (isWebsite(item)) return previewAsset(item, assets) ?? siteIcon(assets);
  if (isListing(item) && product) return catalogAsset(item, assets, product).asset;
  const list = (assets ?? []).filter((a) => uploaded(a) && !version(a));
  return (
    list.find((a) => a.role === 'thumbnail') ??
    list.find((a) => a.id === item.cover_asset_id && imageish(a) && a.role !== 'icon') ??
    list.find(
      (a) =>
        (a.role === 'polished' ||
          a.role === 'original' ||
          a.role === 'screenshot' ||
          a.role === 'preview') &&
        imageish(a),
    ) ??
    siteIcon(assets)
  );
}

/**
 * What an item shows (ADR-0021 §1, the one rule; tools/fixtures/shown-image-cases.json): the
 * version `shown_asset_id` names when it is valid (chosenAsset), else today's picture: a web page
 * its screenshot, else its preview image; a product or lot with its details row its newest
 * uploaded cut-out unless it uses its original, else its photo; anything else its cover, else
 * polished, else an original, screenshot or preview image, else the card image. A cut-out still
 * being made again (a padding change) leaves the newest uploaded one in place (phase-7 QA #2).
 * Never a version by fallback. `details` is the item's product_details row.
 */
export function shownAsset(item: Row, assets: Row[] | undefined, details?: Row): Row | null {
  return chosenAsset(item, assets) ?? picture(item, assets, details);
}

/** The large image of the overlay, a page header's or backdrop's picture: shownAsset. */
export const fullAsset = shownAsset;

/** Today's picture (before image versions): shownAsset without a chosen version. */
function picture(item: Row, assets: Row[] | undefined, product?: Row): Row | null {
  const list = (assets ?? []).filter((a) => uploaded(a) && !version(a));
  if (isWebsite(item)) {
    return (
      list.find((a) => a.role === 'screenshot' && imageish(a)) ??
      list.find((a) => a.role === 'preview' && imageish(a)) ??
      list.find((a) => a.id === item.cover_asset_id && imageish(a) && a.role !== 'icon') ??
      cardAsset(item, assets)
    );
  }
  if (isListing(item) && product) {
    const cut = usesOriginal(product) ? null : polishedAsset(assets);
    if (cut) return cut;
    return originalAsset(item, assets) ?? cardAsset(item, assets);
  }
  return (
    list.find((a) => a.id === item.cover_asset_id && imageish(a) && a.role !== 'icon') ??
    list.find((a) => a.role === 'polished') ??
    list.find((a) => a.role === 'original' && imageish(a)) ??
    list.find((a) => a.role === 'screenshot') ??
    list.find((a) => a.role === 'preview' && imageish(a)) ??
    cardAsset(item, assets)
  );
}

/**
 * Where an item's cut-out is (03 polish states; WP-10.19): `waiting` for its photo to upload,
 * `queued`, `running` in this tab, `failed` ("Couldn't isolate the item"), `ready`, `original`
 * (the user chose the original), `disabled`, or `none` (no cut-out asked for). Null when the item
 * cannot have one: not a product or lot, or no photo of its own.
 */
export type CutoutState =
  'none' | 'waiting' | 'queued' | 'running' | 'ready' | 'failed' | 'original' | 'disabled';

export function cutoutState(
  item: Row,
  product: Row | undefined,
  assets: Row[] | undefined,
  running: boolean,
): CutoutState | null {
  if (!isListing(item) || !originalAsset(item, assets)) return null;
  if (usesOriginal(product)) return 'original';
  switch (product?.polish_state) {
    case 'waiting_for_input':
      return 'waiting';
    case 'pending':
      return running ? 'running' : 'queued';
    case 'failed':
      return 'failed';
    case 'ready':
      return 'ready';
    case 'disabled':
      return 'disabled';
    default:
      return running ? 'running' : 'none';
  }
}

// The item this tab is cutting out now: the cut-out queue sets it (data/cutouts.ts runCutouts,
// phase-7 QA #1); the overlay says "Cutting out…" for it.
export { setCutoutRunning, useCutoutRunning } from '@/data/cutouts';

/** A `#rrggbb` color from a row field, or null. */
export function hexColor(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

/** Width over height of an asset, when its row says. */
export function aspect(asset: Row | null): number | null {
  const w = Number(asset?.width);
  const h = Number(asset?.height);
  return w > 0 && h > 0 ? w / h : null;
}

/** The item an asset belongs to, or null (a page backdrop's picture). */
const ownerOf = (asset: Row | null) => (asset?.item_id as string | null | undefined) ?? null;

/**
 * The blob: URL of an asset's bytes. When the asset changes to another picture of the same item
 * (a new cut-out, a padding or shadow change), the URL of the one before stays until the new one
 * is ready, so there is no empty frame between them (phase-7 QA #2); another item's picture is
 * never kept in its place.
 */
export function useAssetUrl(
  asset: Row | null,
  visible = true,
): { url: string | null; failed: boolean } {
  const { cache } = useApp();
  const [state, setState] = useState<{
    sha: string | null;
    owner: string | null;
    url: string | null;
    failed: boolean;
  }>({ sha: null, owner: null, url: null, failed: false });
  const sha = (asset?.sha256 as string | undefined) ?? null;
  const owner = ownerOf(asset);
  // Already made in this tab (shown before, or loaded ahead): the URL at once, in the first frame.
  const hit = sha ? (cache?.known?.(sha) ?? null) : null;
  useEffect(() => {
    if (!asset || !sha || !visible || hit) return;
    let alive = true;
    cache
      .url({
        sha256: sha,
        bucket: asset.bucket as string,
        storage_path: asset.storage_path as string,
        mime: asset.mime as string,
      })
      .then((url) => alive && setState({ sha, owner, url, failed: false }))
      .catch(() => alive && setState({ sha, owner, url: null, failed: true }));
    return () => {
      alive = false;
    };
  }, [cache, asset, sha, owner, visible, hit]);
  // The last picture shown, from either path, so a held one is kept like a loaded one.
  const last = useRef<{ owner: string | null; url: string } | null>(null);
  if (!sha) return { url: null, failed: false };
  const now = hit ?? (state.sha === sha ? state.url : null);
  if (now) {
    last.current = { owner, url: now };
    return { url: now, failed: false };
  }
  if (state.sha === sha) return { url: null, failed: state.failed };
  // The new picture is on its way: keep the same item's picture until it is ready. A picture of
  // no item (a page backdrop, a style preview) is never kept for the next one.
  if (last.current && owner !== null && last.current.owner === owner)
    return { url: last.current.url, failed: false };
  return { url: null, failed: false };
}

/** A page cover's collection_media row (WP-10.35) as this browser holds it, following changes. */
export function useMediaRow(id: string | null): Row | null {
  const { account } = useApp();
  return useLive(
    async () => (id ? await account.store.row('collection_media', id) : null),
    [account, id],
    null,
  );
}

/**
 * A page cover's collection_media row not uploaded yet (WP-10.35, ADR-0018 §7): a blob: URL of
 * the bytes this browser holds, or null (another browser shows the empty band until the upload).
 */
function useLocalMedia(media: Row | null, visible: boolean): string | null {
  const { account } = useApp();
  const [state, setState] = useState<{ id: string; url: string } | null>(null);
  const id = media && media.state !== 'uploaded' ? media.id : null;
  const mime = (media?.mime as string | undefined) ?? 'image/jpeg';
  useEffect(() => {
    if (!id || !visible) return;
    let alive = true;
    let made: string | null = null;
    account.store
      .getBytes(id)
      .then((bytes) => {
        if (!alive || !bytes) return;
        made = URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
        setState({ id, url: made });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [account, id, mime, visible]);
  return id && state?.id === id ? state.url : null;
}

/**
 * A collection_media row's picture as a URL (WP-10.65: a page's styled background): this
 * browser's bytes before the upload, the display cache's once uploaded.
 */
export function useMediaUrl(media: Row | null, visible = true): string | null {
  const local = useLocalMedia(media, visible);
  const remote = useAssetUrl(media && media.state === 'uploaded' ? media : null, visible);
  return local ?? remote.url;
}

/** A box wider or taller than this (CSS px) may load the picture itself (`sharp`). */
export const SHARP_ABOVE = 400;

/**
 * Whether a picture drawn in `box` (CSS px, cover fit) should load the picture itself rather than
 * its thumbnail (review 2026-11-29: a 930 px tile showed the 512 px thumbnail, soft): only a box
 * over SHARP_ABOVE whose drawn width in device pixels passes the thumbnail's by a tenth. A small
 * box keeps the thumbnail, so a grid of cards never fetches originals.
 */
export function wantsFull(
  box: { w: number; h: number },
  ratio: number,
  picture: Record<string, unknown>,
  thumb: Record<string, unknown>,
): boolean {
  if (Math.max(box.w, box.h) <= SHARP_ABOVE) return false;
  const pw = Number(picture.width);
  const ph = Number(picture.height);
  const tw = Number(thumb.width);
  if (!(pw > 0 && ph > 0 && tw > 0)) return false;
  // Cover fit: the picture is drawn at least as wide as the box, and as tall.
  const drawn = Math.max(box.w, box.h * (pw / ph)) * Math.max(1, ratio);
  return drawn > tw * 1.1;
}

/**
 * An asset image that loads near the viewport, with a quiet placeholder until then. `media`, a
 * page cover's collection_media row, takes the asset's place: its signed URL once uploaded, as
 * for assets, and this browser's bytes before. A picture with a thumbnail made from it loads the
 * thumbnail (cards, pinned tiles, list rows), unless `full` asks for the picture itself.
 */
export function AssetImage({
  asset,
  media,
  className,
  tint,
  fit = 'cover',
  full = false,
  sharp = false,
  imgClassName,
  ...img
}: {
  asset: Row | null;
  media?: Row | null;
  tint?: string | null;
  /** `top`: cover, anchored at the top (a page screenshot shows its header). */
  fit?: 'cover' | 'top' | 'contain';
  /** The full picture even when it has a thumbnail (a page's cover band). */
  full?: boolean;
  /** Measured: the picture itself when the box is big enough to need it (wantsFull). */
  sharp?: boolean;
  imgClassName?: string;
} & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>) {
  const { library, cache } = useApp();
  const owner = ownerOf(asset);
  const thumb =
    full || !asset || owner === null ? null : thumbnailOf(asset, library?.assets?.get(owner));
  const ref = useRef<HTMLDivElement>(null);
  const [big, setBig] = useState(false);
  // Measured before the picture loads (the observer that loads it fires after this), so a big box
  // fetches only the picture itself.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!sharp || !thumb || !asset || !el) return;
    const measure = () =>
      setBig(
        wantsFull(
          { w: el.clientWidth, h: el.clientHeight },
          window.devicePixelRatio || 1,
          asset,
          thumb,
        ),
      );
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sharp, thumb, asset]);
  const small = big ? null : thumb;
  const shown = small ?? asset;
  const shownSha = (shown?.sha256 as string | undefined) ?? null;
  // A picture this tab already holds shows in the first frame, with no fade: drawn again after a
  // scroll, or loaded ahead, it was not "just loaded" (feedback 2026-11-17).
  // Decided for each picture when it first comes here: a later picture not held yet still loads
  // near the screen and fades in (and decodes off the main thread).
  const held = useRef<{ sha: string | null; known: boolean } | null>(null);
  if (held.current?.sha !== shownSha) {
    held.current = {
      sha: shownSha,
      known: Boolean(!media && shownSha && cache?.known?.(shownSha)),
    };
  }
  const ready = held.current.known;
  const [seen, setNear] = useState(false);
  const near = seen || ready;
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    // The margin counts from the library's main scroller (LibraryScreen), not the window. With the
    // window as the root, the scroller's clip comes first and the margin never applies, so a
    // picture just past the pane's edge (a cover band scrolled up, the next rows of cards) waited
    // until it was on screen (web_cover_upload, 2026-11-29). Outside it (an overlay), the window.
    const io = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setNear(true),
      { root: el.closest('.main-scroll'), rootMargin: '1200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const local = useLocalMedia(media ?? null, near);
  const remote = useAssetUrl(media ? (media.state === 'uploaded' ? media : null) : shown, near);
  const url = local ?? remote.url;
  const failed = !local && remote.failed;
  return (
    <div
      ref={ref}
      className={cn('relative overflow-hidden', className)}
      style={{ background: tint ?? 'var(--surface-2)' }}
      // Where the picture is (screenshots wait for it, look-prod-copy.spec.ts).
      data-picture={url ? 'shown' : failed ? 'failed' : 'waiting'}
    >
      {url && (
        <img
          src={url}
          draggable={false}
          decoding={ready ? 'sync' : 'async'}
          className={cn(
            !ready && 'img-fade',
            'absolute inset-0 size-full',
            fit === 'contain' ? 'object-contain' : 'object-cover',
            fit === 'top' && 'object-top',
            imgClassName,
          )}
          {...img}
        />
      )}
      {failed && (
        <div
          className="absolute inset-0 grid place-items-center text-muted"
          title={t('image.unavailable')}
        >
          <ImageOff className="size-5" aria-label={t('image.unavailable')} />
        </div>
      )}
    </div>
  );
}

/** An asset row as the display cache takes it, or null when it has no bytes to fetch. */
export function cacheRef(a: Row | null | undefined) {
  if (!a || !uploaded(a) || typeof a.sha256 !== 'string') return null;
  return {
    sha256: a.sha256,
    bucket: a.bucket as string,
    storage_path: a.storage_path as string,
    mime: a.mime as string | undefined,
  };
}

/**
 * The pictures a card of `item` most likely draws (its picture, as its thumbnail when it has
 * one, and its site's icon), for loading ahead. A face that draws another one just loads it when
 * drawn, as before.
 */
export function cardPictures(item: Row, assets: Row[] | undefined, product?: Row): Row[] {
  // The product row too: a product's or lot's card shows its catalog picture (the cut-out).
  const main = cardAsset(item, assets, product);
  const small = main ? thumbnailOf(main, assets) : null;
  const icon = siteIcon(assets);
  return [small ?? main, icon].filter((a): a is Row => Boolean(a));
}

/**
 * Loads the pictures of the cards about to scroll in (feedback 2026-11-17: "every single time,
 * the cards are empty, then they populate"): views pass the items in the band past the drawn
 * cards; the cache fetches them behind what is on screen, so a card shows its picture when it
 * comes into view. Runs when the browser is idle, once per new set of items.
 */
export function useLookAhead(items: readonly Row[]): void {
  const { cache, library } = useApp();
  const key = items.map((i) => i.id).join(',');
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => {
    if (!key || !cache?.prefetch) return;
    const run = () =>
      cache.prefetch(
        latest.current.flatMap((i) =>
          cardPictures(i, library?.assets?.get(i.id), library?.products?.get(i.id)).map(cacheRef),
        ),
      );
    const idle = (globalThis as { requestIdleCallback?: typeof requestIdleCallback })
      .requestIdleCallback;
    if (idle) {
      const id = idle(run, { timeout: 300 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(run, 50);
    return () => clearTimeout(id);
  }, [key, cache, library]);
}

/**
 * The overlay's neighbours load their pictures while one is open, so the arrow keys show the next
 * picture at once instead of a spinner.
 */
export function usePrefetchShown(items: readonly (Row | null | undefined)[]): void {
  const { cache, library } = useApp();
  const key = items.map((i) => i?.id ?? '').join(',');
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => {
    if (!key.replace(/,/g, '') || !cache?.prefetch) return;
    const id = setTimeout(() => {
      cache.prefetch(
        latest.current.map((i) =>
          i
            ? cacheRef(shownAsset(i, library?.assets?.get(i.id), library?.products?.get(i.id)))
            : null,
        ),
      );
    }, 120);
    return () => clearTimeout(id);
  }, [key, cache, library]);
}

/**
 * A blob: URL this tab already holds of the asset's thumbnail (the card showed it): the overlay
 * shows it, sharp enough, while the full picture loads, instead of a spinner.
 */
export function useKnownThumbnail(asset: Row | null, assets: Row[] | undefined): string | null {
  const { cache } = useApp();
  const thumb = asset ? thumbnailOf(asset, assets) : null;
  const sha = (thumb?.sha256 as string | undefined) ?? null;
  return sha ? (cache?.known?.(sha) ?? null) : null;
}

// The pictures of library items on a whiteboard (WP-10.16, ADR-0013 §3: "drawn from the display
// cache"). An item with a picture shows its card image from the display cache, as a data: URL
// (Excalidraw keeps files as data URLs; the CSP allows data: images). An item without one (a note,
// a link with only a site icon) or one this browser cannot show shows an index card drawn here:
// its kind and site, its title and the start of its text. Each browser makes its own, so the
// board stores no image bytes; every board on the page shares them. A picture is keyed by what it
// shows (the asset's sha, or the card's title, edit time and the board's light or dark), so a new
// one is made again and replaces the old file on the board. The index card is drawn in the board's
// theme: a pale card on a dark board would glare (review of WP-10.16). A product or lot shows its
// transparent cut-out once it is ready, unless the item uses its original (WP-10.19, phase-6 QA 2).
// Excalidraw draws a file into its element's box, so a picture of another shape (a square cut-out
// where a 4:3 photo was) would be stretched: refitItems re-fits the element to it first, when the
// element still has the shape it was pinned with (never one the user stretched or locked).
import type { Row } from '@saver/extension/sync/merge';
import type { DisplayCache } from '@/blobs/cache';
import { instantKey } from '@/core/instant';
import { elementItem, type BoardElement, type BoardFile } from '@/core/page/board';
import { t } from '@/messages/t';
import { excerpt, siteName } from '@/ui/library/format';
import { aspect, cardAsset, catalogAsset, hexColor, isListing, siteIcon } from '@/ui/library/media';
import { tileTitle } from '../items/Tile';
import { CARD_ASPECT, clampAspect } from './scene';

export interface ItemPicture {
  /** What the picture shows (pictureKey): a different key is a different picture. */
  key: string;
  dataURL: string;
  mimeType: string;
  /** Width over height. */
  aspect: number;
  /** An index card drawn here (no picture, or one this browser could not load). */
  card?: boolean;
}

/** Image types Excalidraw draws (its IMAGE_MIME_TYPES). */
const DRAWABLE = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/svg+xml',
]);

const memo = new Map<string, Promise<ItemPicture>>();

export function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

async function naturalAspect(blob: Blob): Promise<number | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const a = bitmap.width / bitmap.height;
    bitmap.close();
    return Number.isFinite(a) && a > 0 ? a : null;
  } catch {
    return null;
  }
}

const ref = (a: Row) => ({
  sha256: a.sha256 as string,
  bucket: a.bucket as string,
  storage_path: a.storage_path as string,
  mime: a.mime as string,
});

/**
 * The asset an item's board picture is made from, when it has one Excalidraw can draw: a
 * product's or lot's catalog picture (its cut-out unless it uses its original), else its card's.
 */
function drawable(
  item: Row | undefined,
  assets: Row[] | undefined,
  product: Row | undefined,
): Row | null {
  const asset = !item
    ? null
    : isListing(item)
      ? catalogAsset(item, assets, product).asset
      : cardAsset(item, assets);
  return asset && asset.role !== 'icon' && DRAWABLE.has(String(asset.mime)) && asset.sha256
    ? asset
    : null;
}

export type BoardTheme = 'light' | 'dark';

/**
 * What an item's board picture shows: its picture's sha, or its card's title and edit time in
 * the board's theme. `product` is a product's or lot's details row (it says "use the original").
 */
export function pictureKey(
  itemId: string,
  item: Row | undefined,
  assets: Row[] | undefined,
  theme: BoardTheme = 'light',
  product?: Row,
) {
  const usable = drawable(item, assets, product);
  if (usable) return `${itemId}:${String(usable.sha256)}`;
  // The instant, not its spelling: the sync's echo of the same updated_at drew the card again.
  const shows = item ? `${tileTitle(item)}:${instantKey(item.updated_at)}` : 'gone';
  return `${itemId}:card:${theme === 'dark' ? 'dark:' : ''}${shows}`;
}

/**
 * The items whose pictures the scene needs and this browser does not hold as they are now: none
 * yet, or an older one (a new picture, a card's new title). `asked` has `item|key` of the ones
 * being made.
 */
export function picturesToMake(
  elements: readonly BoardElement[],
  held: ReadonlyMap<string, ItemPicture>,
  asked: ReadonlySet<string>,
  keyOf: (itemId: string) => string,
): { item: string; key: string }[] {
  const out: { item: string; key: string }[] = [];
  const seen = new Set<string>();
  for (const e of elements) {
    const item = elementItem(e);
    if (e.type !== 'image' || e.isDeleted || !item || seen.has(item)) continue;
    seen.add(item);
    const key = keyOf(item);
    if (held.get(item)?.key === key || asked.has(`${item}|${key}`)) continue;
    out.push({ item, key });
  }
  return out;
}

/**
 * The files the board needs from the pictures held: a missing file is added, and a file that
 * shows an older picture is `stale` (Excalidraw never replaces a file: it is removed, then added).
 */
export function pictureFiles(
  elements: readonly BoardElement[],
  files: Readonly<Record<string, { dataURL: string } | undefined>>,
  held: ReadonlyMap<string, ItemPicture>,
  now = Date.now(),
): { add: BoardFile[]; stale: string[] } {
  const add: BoardFile[] = [];
  const stale: string[] = [];
  const done = new Set<string>();
  for (const e of elements) {
    const item = elementItem(e);
    if (e.type !== 'image' || e.isDeleted || !item || typeof e.fileId !== 'string') continue;
    const id = e.fileId;
    const pic = held.get(item);
    if (done.has(id) || !pic) continue;
    done.add(id);
    const have = files[id];
    if (have && have.dataURL === pic.dataURL) continue;
    if (have) stale.push(id);
    add.push({ id, dataURL: pic.dataURL, mimeType: pic.mimeType, created: now });
  }
  return { add, stale };
}

/** Shapes closer than this (2 %) are the same: an element's size is rounded to whole units. */
const SAME_SHAPE = 0.02;

export interface RefitContext {
  /**
   * The picture the item shows now (pictureKey). A held picture of another key is out of date:
   * fitting to it would undo what a browser holding the new one wrote, back and forth (phase-6
   * review 3).
   */
  keyOf: (itemId: string) => string;
  /**
   * For an element made before elements recorded their shape (`customData.aspect`): the shapes
   * pinning the item could have given it (its pictures' shapes). The index card's shape always
   * counts. Without it only the card's does.
   */
  shapesOf?: (itemId: string) => readonly number[];
  /**
   * True when this browser knows the picture a key names (pictureKnown). An element another
   * browser fitted to a picture this one has not pulled yet (`customData.fit`) is left alone: the
   * picture held here is the older one, not the newer (phase-6 review 3). Without it every
   * picture counts as known.
   */
  knows?: (key: string) => boolean;
  now?: number;
}

const sameShape = (a: number, b: number) => Math.abs(Math.log(a / b)) < SAME_SHAPE;

/** The shape an element was pinned with and still has, or null when that is not sure. */
function pinnedShape(e: BoardElement, box: number, shapes: readonly number[]): number | null {
  const made = Number(e.customData?.aspect);
  if (Number.isFinite(made) && made > 0) return sameShape(box, made) ? made : null;
  // Made before shapes were recorded: only a box shape pinning gave it, never one it was
  // stretched to (phase-6 review 2).
  return [CARD_ASPECT, ...shapes].map(clampAspect).find((a) => sameShape(box, a)) ?? null;
}

/**
 * The item images whose picture has another shape than the one they were pinned with, re-fitted
 * to it: centred where they were, their long side kept, with a new version so the board writes
 * them. Only an element whose box still has the shape it was pinned with re-fits (resized evenly
 * is fine): one the user stretched keeps its shape, and so do a locked or cropped one and one
 * arrows are bound to (they would be left pointing at the old box). An index card (a picture not
 * loaded here) or a picture the item no longer shows never re-fits, so a browser offline or behind
 * does not reshape the board for everyone.
 */
export function refitItems(
  elements: readonly BoardElement[],
  held: ReadonlyMap<string, ItemPicture>,
  ctx: RefitContext,
): BoardElement[] {
  const now = ctx.now ?? Date.now();
  const out: BoardElement[] = [];
  for (const e of elements) {
    const item = elementItem(e);
    const pic = item ? held.get(item) : undefined;
    if (e.type !== 'image' || e.isDeleted || !item || !pic || pic.card) continue;
    if (e.locked === true || e.crop != null) continue;
    if (Array.isArray(e.boundElements) && e.boundElements.length) continue;
    if (pic.key !== ctx.keyOf(item)) continue;
    const fitted = e.customData?.fit;
    if (typeof fitted === 'string' && fitted !== pic.key && ctx.knows && !ctx.knows(fitted))
      continue;
    const width = Number(e.width);
    const height = Number(e.height);
    if (!(width > 0 && height > 0)) continue;
    const was = pinnedShape(e, width / height, ctx.shapesOf?.(item) ?? []);
    if (was === null) continue;
    const want = clampAspect(pic.aspect);
    if (sameShape(want, was)) continue;
    const long = Math.max(width, height);
    const w = want >= 1 ? long : Math.round(long * want);
    const h = want >= 1 ? Math.round(long / want) : long;
    out.push({
      ...e,
      x: Number(e.x) + (width - w) / 2,
      y: Number(e.y) + (height - h) / 2,
      width: w,
      height: h,
      customData: { ...e.customData, aspect: want, fit: pic.key },
      version: e.version + 1,
      versionNonce: Math.floor(Math.random() * 2 ** 31),
      updated: now,
    });
  }
  return out;
}

/** True when `key` (a pictureKey of the item) names one of the item's pictures this browser has. */
export function pictureKnown(key: string, itemId: string, assets: Row[] | undefined): boolean {
  const prefix = `${itemId}:`;
  if (!key.startsWith(prefix)) return false;
  const sha = key.slice(prefix.length);
  return (assets ?? []).some((a) => a.sha256 === sha);
}

/** The shapes of an item's pictures (its assets with a known size): what pinning it could give. */
export function pictureShapes(assets: Row[] | undefined): number[] {
  const out: number[] = [];
  for (const a of assets ?? []) {
    if (a.deleted_at != null || a.role === 'icon') continue;
    const shape = aspect(a);
    if (shape !== null) out.push(shape);
  }
  return out;
}

/** The picture an item shows on a board, made once per item and picture. */
export function itemPicture(
  itemId: string,
  item: Row | undefined,
  assets: Row[] | undefined,
  cache: DisplayCache,
  theme: BoardTheme = 'light',
  product?: Row,
): Promise<ItemPicture> {
  const usable = drawable(item, assets, product);
  const key = pictureKey(itemId, item, assets, theme, product);
  let p = memo.get(key);
  if (!p) {
    p = (async (): Promise<ItemPicture> => {
      if (usable) {
        try {
          const blob = await cache.blob(ref(usable));
          const dataURL = await blobToDataURL(blob);
          const a = aspect(usable) ?? (await naturalAspect(blob)) ?? 1;
          return { key, dataURL, mimeType: blob.type || String(usable.mime), aspect: a };
        } catch {
          // Not reachable now (offline, evicted): the card says what it is.
        }
      }
      const icon = item ? siteIcon(assets) : null;
      const iconURL = icon?.sha256
        ? await cache
            .blob(ref(icon))
            .then(blobToDataURL)
            .catch(() => null)
        : null;
      return { key, ...(await drawCard(item, iconURL, theme)), card: true };
    })();
    memo.set(key, p);
    // A failure is not kept: the next look tries again.
    p.catch(() => memo.delete(key));
  }
  return p;
}

const CARD_W = 1024;
const CARD_H = Math.round(CARD_W / CARD_ASPECT);
const PAD = 72;

function fontStack(): string {
  try {
    const ui = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim();
    return ui || 'system-ui, sans-serif';
  } catch {
    return 'system-ui, sans-serif';
  }
}

/** Lines of `text` that fit `width`, at most `max`, the last one cut with an ellipsis. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const fits = (s: string) => ctx.measureText(s).width <= width;
  const lines: string[] = [];
  let line = '';
  for (const raw of text.replace(/\s+/g, ' ').trim().split(' ')) {
    let word = raw;
    // A word wider than the card breaks where it must.
    while (!fits(word) && word.length > 1) {
      let cut = word.length - 1;
      while (cut > 1 && !fits(word.slice(0, cut))) cut -= 1;
      if (line) lines.push(line);
      line = '';
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (!line || fits(next)) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= max) return lines;
  const out = lines.slice(0, max);
  let last = out[max - 1];
  while (last && !fits(`${last}…`)) last = last.slice(0, -1);
  out[max - 1] = `${last.trimEnd()}…`;
  return out;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** The index card's colors on a light and on a dark board. */
const CARD_COLORS: Record<
  BoardTheme,
  { paper: string; ink: string; muted: string; body: string; rule: string }
> = {
  light: {
    paper: '#fffdf8',
    ink: '#1d1e21',
    muted: '#8b8679',
    body: '#5d5a52',
    rule: 'rgba(60, 90, 140, 0.07)',
  },
  dark: {
    paper: '#26272b',
    ink: '#ecebe7',
    muted: '#9b978d',
    body: '#bdb9b0',
    rule: 'rgba(255, 255, 255, 0.06)',
  },
};

/** An index card for an item without a picture (or one that is gone), as a PNG data URL. */
async function drawCard(
  item: Row | undefined,
  iconURL: string | null,
  theme: BoardTheme,
): Promise<Omit<ItemPicture, 'key'>> {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  const font = fontStack();
  await document.fonts?.load(`680 84px ${font}`).catch(() => undefined);

  const { paper, ink, muted, body: bodyInk, rule } = CARD_COLORS[theme];
  const tint = item ? (hexColor(item.source_theme_color) ?? hexColor(item.dominant_color)) : null;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  // Faint ruled lines, as on an index card.
  ctx.strokeStyle = rule;
  ctx.lineWidth = 2;
  for (let y = 262; y < CARD_H - 30; y += 92) {
    ctx.beginPath();
    ctx.moveTo(PAD, y);
    ctx.lineTo(CARD_W - PAD, y);
    ctx.stroke();
  }
  ctx.fillStyle = tint ?? '#ec5b2a';
  ctx.globalAlpha = tint ? 0.9 : 0.75;
  ctx.fillRect(0, 0, CARD_W, 18);
  ctx.globalAlpha = 1;

  let x = PAD;
  const top = 118;
  if (iconURL) {
    const img = await loadImage(iconURL);
    if (img) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(PAD, top - 44, 56, 56, 12);
      ctx.clip();
      ctx.drawImage(img, PAD, top - 44, 56, 56);
      ctx.restore();
      x += 76;
    }
  }
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = muted;
  ctx.font = `650 36px ${font}`;
  const kind = item ? t(`type.${String(item.type)}`) : t('page.board.goneKind');
  const site = item ? siteName(item) : null;
  const label = [kind, site].filter(Boolean).join('  ·  ').toUpperCase();
  ctx.fillText(wrap(ctx, label, CARD_W - x - PAD, 1)[0] ?? '', x, top);

  const title = item ? tileTitle(item) : t('page.board.gone');
  ctx.fillStyle = item ? ink : muted;
  ctx.font = `680 84px ${font}`;
  const lines = wrap(ctx, title, CARD_W - PAD * 2, 3);
  let y = top + 124;
  for (const line of lines) {
    ctx.fillText(line, PAD, y);
    y += 96;
  }
  const body = !item
    ? ''
    : item.body_md
      ? excerpt(item.body_md, 400)
      : typeof item.source_description === 'string'
        ? item.source_description
        : '';
  if (body && body !== title && lines.length < 3) {
    ctx.fillStyle = bodyInk;
    ctx.font = `400 50px ${font}`;
    const room = Math.max(1, Math.floor((CARD_H - 40 - y) / 64) + 1);
    for (const line of wrap(ctx, body, CARD_W - PAD * 2, Math.min(3, room))) {
      ctx.fillText(line, PAD, y + 6);
      y += 64;
    }
  }
  return { dataURL: canvas.toDataURL('image/png'), mimeType: 'image/png', aspect: CARD_ASPECT };
}

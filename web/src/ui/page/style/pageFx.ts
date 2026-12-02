// The page effects pickers' plumbing (WP-10.65, ADR-0021 §4): the picture a header or background
// is styled from, its bytes, the effects worker's renders as image URLs with their mean colour,
// and the live preview the page shows while a picker is open (the mockups restyle the page itself
// as a tile is picked). Renders go to the worker one at a time, the page's own preview before the
// tiles, so the picture the user is looking at never waits behind six small ones; a render that a
// newer choice replaced while it waited never starts.
import type { Row } from '@saver/extension/sync/merge';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { EffectSpec, Rgba } from '@/core/effects/types';
import type { FxSource } from '@/core/page/media_fx';
import { averageColor } from '@/core/page/page_effects';
import type { PageStyle } from '@/core/page/style';
import { useApp } from '@/ui/app/context';
import { fullAsset, useMediaRow } from '@/ui/library/media';
import { renderEffectPreview } from '@/workers/effects_client';
import { AUTO_INK, tokenColor } from './tokens';

// -- the live preview ---------------------------------------------------------------------------

export type PreviewSlot = 'header' | 'background';
export interface PagePreview {
  url: string;
  /** Background only: the fade it is drawn with, in percent. */
  fade?: number;
}

const previews: Record<PreviewSlot, PagePreview | null> = { header: null, background: null };
const listeners = new Set<() => void>();

/** What the page draws in place of its header or background while a picker shows a choice. */
export function setPagePreview(slot: PreviewSlot, preview: PagePreview | null): void {
  const now = previews[slot];
  if (now?.url === preview?.url && now?.fade === preview?.fade) return;
  previews[slot] = preview;
  for (const l of listeners) l();
}

export function usePagePreview(slot: PreviewSlot): PagePreview | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => previews[slot],
    () => null,
  );
}

// -- sources ------------------------------------------------------------------------------------

/** A picture to style: the row whose bytes are read, and what the saved provenance names. */
export interface FxPicture {
  from: FxSource;
  /** An assets row, or a collection_media row when `media`. */
  row: Row;
  media: boolean;
  title: string;
}

/** The library item's picture as a source. */
export function useItemPicture(itemId: string | null): FxPicture | null {
  const { library } = useApp();
  const item = itemId ? library.index.byId.get(itemId) : undefined;
  const asset =
    item && item.deleted_at == null && item.purged_at == null
      ? fullAsset(item, library.assets.get(item.id))
      : null;
  return useMemo(
    () =>
      itemId && asset
        ? {
            from: { kind: 'item', id: itemId },
            row: asset,
            media: false,
            title: typeof item?.title === 'string' ? item.title : '',
          }
        : null,
    [itemId, asset, item?.title],
  );
}

/** An item's version (an assets row) by id, when this browser holds it. */
function useAssetRow(source: FxSource | null | undefined): Row | null {
  const { library } = useApp();
  if (source?.kind !== 'asset') return null;
  const list = library.assets.get(source.item_id) ?? [];
  return list.find((a) => a.id === source.id && a.deleted_at == null) ?? null;
}

/**
 * The picture a header is styled from: the source of the styled header on show (so effects never
 * stack), else the header itself (an uploaded cover or a library item's picture).
 */
export function useHeaderPicture(style: PageStyle): FxPicture | null {
  const fx = style.coverFx?.source ?? null;
  const fromItem = useItemPicture(fx?.kind === 'item' ? fx.id : (style.cover ?? null));
  const fromMedia = useMediaRow(fx?.kind === 'media' ? fx.id : null);
  const fromAsset = useAssetRow(fx);
  const current = useMediaRow(style.coverMedia);
  return useMemo(() => {
    if (fx?.kind === 'item' && fromItem) return fromItem;
    if (fx?.kind === 'media' && fromMedia && fromMedia.deleted_at == null)
      return { from: fx, row: fromMedia, media: true, title: '' };
    if (fx?.kind === 'asset' && fromAsset)
      return { from: fx, row: fromAsset, media: false, title: '' };
    if (style.coverMedia && current)
      return {
        from: { kind: 'media', id: style.coverMedia },
        row: current,
        media: true,
        title: '',
      };
    if (!style.coverMedia && fromItem) return fromItem;
    return null;
  }, [fx, fromItem, fromMedia, fromAsset, current, style.coverMedia]);
}

/** The picture a background is styled from: the item behind it (its source when baked). */
export function useBackgroundPicture(style: PageStyle): FxPicture | null {
  const b = style.backdrop;
  const source = b.kind === 'media' ? (b.fx?.source ?? null) : null;
  const itemId = b.kind === 'image' ? b.value : source?.kind === 'item' ? source.id : null;
  const fromItem = useItemPicture(itemId);
  const current = useMediaRow(b.kind === 'media' ? b.value : null);
  return useMemo(() => {
    if (fromItem) return fromItem;
    if (b.kind === 'media' && b.value && current)
      return { from: { kind: 'media', id: b.value }, row: current, media: true, title: '' };
    return null;
  }, [fromItem, current, b.kind, b.value]);
}

/** A picture's bytes as a Blob: this browser's for a media row not uploaded yet, else the cache's. */
export function usePictureBlob(picture: FxPicture | null): Blob | null {
  const { account, cache } = useApp();
  const [state, setState] = useState<{ key: string; blob: Blob } | null>(null);
  const row = picture?.row ?? null;
  const key = row ? `${row.id}:${String(row.sha256)}:${String(row.state)}` : null;
  useEffect(() => {
    if (!row || !key) return;
    let alive = true;
    const local = picture?.media && row.state !== 'uploaded';
    const load = local
      ? account.store
          .getBytes(row.id)
          .then((b) => (b ? new Blob([b.slice()], { type: String(row.mime) }) : null))
      : cache.blob({
          sha256: row.sha256 as string,
          bucket: row.bucket as string,
          storage_path: row.storage_path as string,
          mime: row.mime as string,
        });
    load.then((blob) => alive && blob && setState({ key, blob })).catch(() => undefined);
    return () => {
      alive = false;
    };
    // `key` names the row's bytes; the row object changes on every write, so it is not a dep.
  }, [account, cache, key]);
  return key && state?.key === key ? state.blob : null;
}

// -- colours ------------------------------------------------------------------------------------

/** The library's paper and ink, for a page that sets none (the effects' "page colours"). */
export function themeInks(): { ink: string; paper: string } {
  return { ink: tokenColor('--ink', AUTO_INK.light), paper: tokenColor('--surface', '#ffffff') };
}

/** The text colour the page shows (StylePanel's contrast check reads the same). */
export function pageText(style: PageStyle): string {
  const auto = style.docColor
    ? style.dark
      ? AUTO_INK.dark
      : AUTO_INK.light
    : tokenColor('--ink', AUTO_INK.light);
  return style.textColor ?? auto;
}

// -- renders ------------------------------------------------------------------------------------

interface Task {
  first: boolean;
  run(): void;
}
const queue: Task[] = [];
let running = false;

function next(): void {
  const task = queue.shift();
  running = task !== undefined;
  task?.run();
}

/**
 * Runs renders one after another, `first` ones (the page's preview) ahead of the rest; one aborted
 * while it waited never starts.
 */
function serial<T>(signal: AbortSignal, first: boolean, fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const task: Task = {
      first,
      run: () => {
        if (signal.aborted) {
          reject(new DOMException('aborted', 'AbortError'));
          next();
          return;
        }
        fn().then(resolve, reject).finally(next);
      },
    };
    const at = first ? queue.findIndex((t) => !t.first) : -1;
    queue.splice(at < 0 ? queue.length : at, 0, task);
    if (!running) next();
  });
}

export interface Rendered {
  url: string;
  /** The mean colour as it lies on the paper (readability). */
  average: string;
}

async function pictureOf(image: ImageBitmap | Rgba, under: string): Promise<Rendered> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2d context');
  let pixels: Rgba;
  if ('data' in image) {
    pixels = image;
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
      0,
      0,
    );
  } else {
    ctx.drawImage(image, 0, 0);
    image.close();
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height);
    pixels = { width: d.width, height: d.height, data: d.data };
  }
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.9));
  if (!blob) throw new Error('no preview');
  return { url: URL.createObjectURL(blob), average: averageColor(pixels, under) };
}

/**
 * The picture in an effect (or as it is, for a null spec), at most `maxSide` long, as an image URL
 * and its mean colour on `under`. A change aborts the render before; the URL before is revoked.
 */
export function useRendered(
  source: Blob | null,
  spec: EffectSpec | null,
  maxSide: number,
  under: string,
  first = false,
): Rendered | null {
  const [state, setState] = useState<{ key: string; out: Rendered } | null>(null);
  const specKey = spec ? JSON.stringify(spec) : 'plain';
  const key = source ? `${specKey}|${maxSide}|${under}` : null;
  useEffect(() => {
    if (!source || !key) return;
    const ctl = new AbortController();
    let made: Rendered | null = null;
    serial(ctl.signal, first, async () => {
      const image = spec
        ? await renderEffectPreview(source, spec, maxSide, ctl.signal)
        : await createImageBitmap(source, { resizeWidth: maxSide, resizeQuality: 'medium' });
      return pictureOf(image, under);
    })
      .then((out) => {
        if (ctl.signal.aborted) {
          URL.revokeObjectURL(out.url);
          return;
        }
        made = out;
        setState({ key, out });
      })
      .catch(() => undefined);
    return () => {
      ctl.abort();
      if (made) {
        const url = made.url;
        // The next render keeps the old picture until it is ready; then it can go.
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
    };
    // `key` stands for `spec`, which is a new object on each render, so it is not a dep.
  }, [source, key, first]);
  // The picture before stays until the next one is ready, so a slider drag never flashes empty.
  return state?.out ?? null;
}

// Still frames of live presets (WP-10.27, R-44): the theme gallery's swatches, Home's other
// collection cards, All collections' piles and the sidebar's selected row show a frame of the
// shader, not a live canvas. Each frame is drawn once per (preset, size, scheme) by a single
// offscreen mount at a fixed animation time, one at a time, and kept in memory as a data: URL
// (the CSP allows data: images), the newest 32 at most.
import { useEffect, useState } from 'react';
import { LIVE_PRESETS } from '@/core/page/style';
import type { Scheme } from './scheme';
import { hasWebGL2, loadPaper } from './webgl';

export const STILL_CACHE_SIZE = 32;
/** The animation time of every still frame, in ms: the same frame each time. */
export const STILL_FRAME = 9000;

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();

/** Sizes in steps of 32 px (32 to 1600), so a pixel's difference shares a frame. */
export function bucket(px: number): number {
  return Math.max(32, Math.min(1600, Math.ceil((Number.isFinite(px) ? px : 0) / 32) * 32));
}

const keyOf = (preset: string, w: number, h: number, scheme: Scheme) =>
  `${preset}|${bucket(w)}x${bucket(h)}|${scheme}`;

/** The frame if it is drawn already (and now the newest), else null. */
export function cachedStill(preset: string, w: number, h: number, scheme: Scheme): string | null {
  const key = keyOf(preset, w, h, scheme);
  const url = cache.get(key);
  if (url === undefined) return null;
  cache.delete(key);
  cache.set(key, url);
  return url;
}

function keep(key: string, url: string): void {
  cache.delete(key);
  cache.set(key, url);
  while (cache.size > STILL_CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

/** The still frame of live preset `preset` at about `w` × `h`; null without WebGL2 or on failure. */
export function requestStill(
  preset: string,
  w: number,
  h: number,
  scheme: Scheme,
): Promise<string | null> {
  const hit = cachedStill(preset, w, h, scheme);
  if (hit) return Promise.resolve(hit);
  if (!LIVE_PRESETS[preset] || !hasWebGL2()) return Promise.resolve(null);
  const key = keyOf(preset, w, h, scheme);
  const running = pending.get(key);
  if (running) return running;
  const job = queue
    .catch(() => undefined)
    .then(async () => {
      const again = cache.get(key);
      if (again) return again;
      const { snapshot } = await loadPaper();
      const url = await snapshot(preset, bucket(w), bucket(h), STILL_FRAME);
      keep(key, url);
      return url;
    })
    .catch(() => null)
    .finally(() => pending.delete(key));
  queue = job;
  pending.set(key, job);
  return job;
}

/** A still frame for a component: null until it is drawn (show the CSS gradient meanwhile). */
export function useStill(
  preset: string | null,
  w: number,
  h: number,
  scheme: Scheme,
): string | null {
  const [url, setUrl] = useState<{ key: string; url: string | null } | null>(null);
  const key = preset ? keyOf(preset, w, h, scheme) : null;
  const hit = preset ? cachedStill(preset, w, h, scheme) : null;
  useEffect(() => {
    if (!preset || !key || hit) return;
    let live = true;
    void requestStill(preset, w, h, scheme).then((u) => live && setUrl({ key, url: u }));
    return () => {
      live = false;
    };
  }, [key, hit]);
  if (hit) return hit;
  return url && url.key === key ? url.url : null;
}

export function resetStills(): void {
  cache.clear();
  pending.clear();
  queue = Promise.resolve();
}

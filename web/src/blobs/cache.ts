// The display cache of the web library (WP-10.4, ADR-0012). Cards need thumbnails and the overlay
// needs originals, but the engine's download() scans every asset and waits behind sync, and its
// bytes would mark content as on this device. So images are fetched here through the account's
// BlobStore (signed URL, session token, sha256 checked), kept in Cache Storage by sha256 with an
// LRU size cap, and shown as blob: URLs. The engine's own state is never touched.
import type { AssetRef, BlobStore } from '@saver/extension/blob/blobstore';
import type { WebLocalDB } from '@/prefs/db';

export const DEFAULT_CAP_BYTES = 500_000_000;
const PARALLEL = 6;
/** Look-ahead loads never take the last slots, so a card on screen always has room to load. */
const PREFETCH_PARALLEL = 4;
/** At most this many look-ahead loads wait; the oldest are dropped (they scrolled past). */
const PREFETCH_QUEUE = 120;

export interface CacheAsset {
  sha256: string;
  bucket: string;
  storage_path: string;
  mime?: string;
  state?: string;
}

interface Store {
  match(key: string): Promise<Blob | null>;
  put(key: string, blob: Blob): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Cache Storage, or memory where the browser refuses it (a private window). */
async function openStore(name: string): Promise<Store> {
  try {
    const cache = await caches.open(name);
    const url = (key: string) => `${location.origin}/__saver-cache/${key}`;
    return {
      async match(key) {
        const res = await cache.match(url(key));
        return res ? res.blob() : null;
      },
      async put(key, blob) {
        await cache.put(url(key), new Response(blob, { headers: { 'content-type': blob.type } }));
      },
      async delete(key) {
        await cache.delete(url(key));
      },
    };
  } catch {
    const memory = new Map<string, Blob>();
    return {
      match: async (key) => memory.get(key) ?? null,
      put: async (key, blob) => void memory.set(key, blob),
      delete: async (key) => void memory.delete(key),
    };
  }
}

/**
 * Decodes a look-ahead picture off screen, so the card that shows it paints it in its first frame
 * instead of an empty one while the browser decodes. Not images, or no Image here: nothing.
 */
async function decodeAhead(url: string, mime: string | undefined): Promise<void> {
  if (typeof Image === 'undefined' || (mime && !mime.startsWith('image/'))) return;
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => undefined);
}

export function cacheName(userId: string): string {
  return `saver-web-blobs-${userId}`;
}

export class DisplayCache {
  private store: Promise<Store>;
  private readonly urls = new Map<string, string>();
  /** The Blob behind each URL (the URL keeps it alive anyway), so nothing fetches a blob: URL. */
  private readonly held = new Map<string, Blob>();
  private readonly pending = new Map<string, Promise<string>>();
  private active = 0;
  private readonly queue: (() => void)[] = [];
  /** Look-ahead loads waiting (feedback 2026-11-17: cards scrolled to were empty, then filled). */
  private readonly ahead = new Map<string, CacheAsset>();
  private prefetching = 0;
  capBytes = DEFAULT_CAP_BYTES;

  constructor(
    readonly userId: string,
    private readonly blobs: Pick<BlobStore, 'download'>,
    private readonly index: WebLocalDB,
    open: (name: string) => Promise<Store> = openStore,
  ) {
    this.store = open(cacheName(userId));
  }

  /** A blob: URL for the asset's bytes, from the cache or the server. */
  url(asset: CacheAsset): Promise<string> {
    const known = this.urls.get(asset.sha256);
    if (known) {
      void this.touch(asset.sha256);
      return Promise.resolve(known);
    }
    let p = this.pending.get(asset.sha256);
    if (!p) {
      p = this.load(asset).finally(() => this.pending.delete(asset.sha256));
      this.pending.set(asset.sha256, p);
    }
    return p;
  }

  /**
   * The blob: URL of this sha256 if this tab already made it, at once (no promise): a card that
   * is drawn again after scrolling away shows its picture in the first frame, not an empty one.
   */
  known(sha256: string): string | null {
    return this.urls.get(sha256) ?? null;
  }

  /**
   * Loads these pictures before they are needed (the cards just past the screen, the overlay's
   * neighbours), behind anything on screen: at most PREFETCH_PARALLEL at once and only while a
   * slot is free. Pictures already here or on their way are skipped; a newer call goes first.
   */
  prefetch(assets: Iterable<CacheAsset | null | undefined>): void {
    const fresh: CacheAsset[] = [];
    for (const a of assets) {
      if (!a?.sha256 || !a.bucket || !a.storage_path) continue;
      if (this.urls.has(a.sha256) || this.pending.has(a.sha256)) continue;
      this.ahead.delete(a.sha256);
      fresh.push(a);
    }
    if (!fresh.length) return;
    // Newest first: what is about to scroll in matters more than what was asked for before.
    const rest = [...this.ahead.values()];
    this.ahead.clear();
    for (const a of [...fresh, ...rest].slice(0, PREFETCH_QUEUE)) this.ahead.set(a.sha256, a);
    this.pump();
  }

  private pump(): void {
    while (
      this.ahead.size &&
      this.prefetching < PREFETCH_PARALLEL &&
      this.active + this.queue.length < PARALLEL
    ) {
      const [sha, asset] = this.ahead.entries().next().value as [string, CacheAsset];
      this.ahead.delete(sha);
      if (this.urls.has(sha) || this.pending.has(sha)) continue;
      this.prefetching += 1;
      this.url(asset)
        .then((url) => decodeAhead(url, asset.mime))
        .catch(() => undefined)
        .finally(() => {
          this.prefetching -= 1;
          this.pump();
        });
    }
  }

  private async load(asset: CacheAsset): Promise<string> {
    const store = await this.store;
    let blob = await store.match(asset.sha256);
    if (!blob) {
      blob = await this.limited(() => this.blobs.download(asset as unknown as AssetRef));
      if (asset.mime && blob.type !== asset.mime) blob = new Blob([blob], { type: asset.mime });
      await store.put(asset.sha256, blob);
      await this.index.cache.put({
        sha: asset.sha256,
        bytes: blob.size,
        mime: blob.type,
        usedAt: Date.now(),
      });
      void this.evict();
    } else {
      void this.touch(asset.sha256);
    }
    const url = URL.createObjectURL(blob);
    this.urls.set(asset.sha256, url);
    this.held.set(asset.sha256, blob);
    return url;
  }

  /** The asset's bytes. The CSP's connect-src has no blob:, so this never fetches the URL. */
  async blob(asset: CacheAsset): Promise<Blob> {
    await this.url(asset);
    const blob = this.held.get(asset.sha256);
    if (!blob) throw new Error('evicted');
    return blob;
  }

  /**
   * The bytes of this sha256 if this tab or Cache Storage holds them, else null. Never downloads:
   * the cut-out queue takes a cover the grid already showed instead of fetching it again.
   */
  async peek(sha256: string): Promise<Blob | null> {
    const held = this.held.get(sha256);
    if (held) return held;
    try {
      return await (await this.store).match(sha256);
    } catch {
      return null;
    }
  }

  /** Text for the reader (article HTML, transcripts): cached like images. */
  async text(asset: CacheAsset): Promise<string> {
    return (await this.blob(asset)).text();
  }

  private async limited<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= PARALLEL) await new Promise<void>((r) => this.queue.push(r));
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.queue.shift()?.();
      this.pump();
    }
  }

  private async touch(sha: string): Promise<void> {
    await this.index.cache.update(sha, { usedAt: Date.now() }).catch(() => 0);
  }

  /** Drops the least recently used entries while the total is above the cap. */
  async evict(): Promise<void> {
    const entries = await this.index.cache.orderBy('usedAt').toArray();
    let total = entries.reduce((n, e) => n + e.bytes, 0);
    const store = await this.store;
    for (const e of entries) {
      if (total <= this.capBytes) break;
      await store.delete(e.sha);
      await this.index.cache.delete(e.sha);
      const url = this.urls.get(e.sha);
      if (url) URL.revokeObjectURL(url);
      this.urls.delete(e.sha);
      this.held.delete(e.sha);
      total -= e.bytes;
    }
  }

  async usage(): Promise<number> {
    return (await this.index.cache.toArray()).reduce((n, e) => n + e.bytes, 0);
  }

  close(): void {
    this.ahead.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.held.clear();
  }
}

/** Deletes this browser's image cache of an account (Sign Out). */
export async function deleteCache(userId: string): Promise<void> {
  try {
    await caches.delete(cacheName(userId));
  } catch {
    // No Cache Storage here: the memory store went with the page.
  }
}

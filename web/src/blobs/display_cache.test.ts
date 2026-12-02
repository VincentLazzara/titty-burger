// The display cache under the site's CSP: `connect-src` has no `blob:`, so the cache never fetches
// its own object URLs. Reader text and article images come straight from the cached Blob.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebLocalDB } from '@/prefs/db';
import { DisplayCache } from './cache';

function memoryStore() {
  const memory = new Map<string, Blob>();
  return async () => ({
    match: async (key: string) => memory.get(key) ?? null,
    put: async (key: string, blob: Blob) => void memory.set(key, blob),
    delete: async (key: string) => void memory.delete(key),
  });
}

const asset = { sha256: 'a'.repeat(64), bucket: 'assets', storage_path: 'u/a', mime: 'text/html' };

describe('display cache', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads text and bytes without fetching a blob: URL', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      throw new Error(`blocked by connect-src: ${url}`);
    });
    const download = vi.fn(async () => new Blob(['<p>hello</p>'], { type: 'text/html' }));
    const local = new WebLocalDB('u', { indexedDB: new IDBFactory(), IDBKeyRange });
    const cache = new DisplayCache('u', { download }, local, memoryStore());

    expect(await cache.text(asset)).toBe('<p>hello</p>');
    expect(await (await cache.blob(asset)).text()).toBe('<p>hello</p>');
    expect(download).toHaveBeenCalledTimes(1);
    cache.close();
  });

  it('peeks at bytes it holds without downloading anything (the cut-out queue reuses a cover)', async () => {
    const download = vi.fn(async () => new Blob(['cover'], { type: 'image/jpeg' }));
    const local = new WebLocalDB('u', { indexedDB: new IDBFactory(), IDBKeyRange });
    const store = memoryStore();
    const cache = new DisplayCache('u', { download }, local, store);
    expect(await cache.peek(asset.sha256)).toBeNull();
    expect(download).not.toHaveBeenCalled();
    await cache.url(asset);
    expect(await (await cache.peek(asset.sha256))!.text()).toBe('cover');
    // Kept in Cache Storage from an earlier visit, not yet shown in this tab.
    const again = new DisplayCache('u', { download }, local, store);
    expect(await (await again.peek(asset.sha256))!.text()).toBe('cover');
    expect(download).toHaveBeenCalledTimes(1);
    cache.close();
    again.close();
  });

  it('knows a URL it made at once, and loads ahead only behind what is on screen', async () => {
    const release: (() => void)[] = [];
    const asked: string[] = [];
    const download = vi.fn(
      (a: { sha256: string }) =>
        new Promise<Blob>((resolve) => {
          asked.push(a.sha256);
          release.push(() => resolve(new Blob(['x'], { type: 'image/jpeg' })));
        }),
    );
    const local = new WebLocalDB('u', { indexedDB: new IDBFactory(), IDBKeyRange });
    const cache = new DisplayCache('u', { download }, local, memoryStore());
    const ref = (n: number) => ({
      sha256: String(n).padStart(64, '0'),
      bucket: 'assets',
      storage_path: `u/${n}`,
      mime: 'image/jpeg',
    });
    // Six cards on screen take every slot.
    const shown = [1, 2, 3, 4, 5, 6].map((n) => cache.url(ref(n)));
    await vi.waitFor(() => expect(asked).toHaveLength(6));
    expect(cache.known(ref(1).sha256)).toBeNull();
    // The cards past the screen wait for a free slot.
    cache.prefetch([ref(7), ref(8), null, ref(1)]);
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toHaveLength(6);
    release.splice(0).forEach((r) => r());
    await Promise.all(shown);
    expect(cache.known(ref(1).sha256)).toMatch(/^blob:/);
    await vi.waitFor(() => expect(asked).toHaveLength(8));
    expect(asked.slice(6)).toEqual([ref(7).sha256, ref(8).sha256]);
    release.splice(0).forEach((r) => r());
    await vi.waitFor(() => expect(cache.known(ref(8).sha256)).toMatch(/^blob:/));
    // Already here: asking again fetches nothing.
    cache.prefetch([ref(7), ref(8)]);
    expect(download).toHaveBeenCalledTimes(8);
    cache.close();
  });
});

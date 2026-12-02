// vitest:tab_lock (WP-10.3): one tab holds the library; a second tab waits; "Use here" takes it
// and the first tab is told to stop its engine.
import { describe, expect, it } from 'vitest';
import { TabLock, watchPage, type Locks } from './lock';

/** The Web Locks rules the lock relies on: ifAvailable, steal, a queue of waiting requests (with
 * an abort signal), and a held lock until released. */
class FakeLocks implements Locks {
  private holder: { reject: (e: Error) => void; release: () => void } | null = null;
  private readonly waiting: (() => void)[] = [];

  request(
    _name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown>,
  ): Promise<unknown> {
    if (this.holder && options.ifAvailable) return callback(null);
    if (this.holder && options.steal) {
      this.holder.reject(new DOMException('stolen', 'AbortError'));
      this.holder = null;
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        const entry = {
          reject,
          release: () => {
            if (this.holder !== entry) return;
            this.holder = null;
            this.waiting.shift()?.();
          },
        };
        this.holder = entry;
        callback({ name: 'lock' }).then((v) => {
          entry.release();
          resolve(v);
        }, reject);
      };
      if (!this.holder) return grant();
      this.waiting.push(grant);
      options.signal?.addEventListener('abort', () => {
        const at = this.waiting.indexOf(grant);
        if (at >= 0) this.waiting.splice(at, 1);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  }
}

describe('tab lock', () => {
  it('lets one tab run the library and hands it over on Use here', async () => {
    const locks = new FakeLocks();
    const first = new TabLock(locks);
    const second = new TabLock(locks);
    let lost = 0;
    first.onLost(() => (lost += 1));

    expect(await first.acquire()).toBe(true);
    expect(await second.acquire()).toBe(false);
    expect(second.held).toBe(false);

    expect(await second.steal()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(second.held).toBe(true);
    expect(first.held).toBe(false);
    expect(lost).toBe(1);

    second.unlock();
    await new Promise((r) => setTimeout(r, 0));
    expect(await first.acquire()).toBe(true);
  });

  it('takes the lock when the other tab closes or reloads', async () => {
    const locks = new FakeLocks();
    const first = new TabLock(locks);
    const second = new TabLock(locks);
    expect(await first.acquire()).toBe(true);
    expect(await second.acquire()).toBe(false);

    const waited = second.wait();
    first.unlock(); // the first tab's page went away
    expect(await waited).toBe(true);
    expect(second.held).toBe(true);
  });

  it('stops waiting when Use here takes the lock', async () => {
    const locks = new FakeLocks();
    const first = new TabLock(locks);
    const second = new TabLock(locks);
    expect(await first.acquire()).toBe(true);
    const waited = second.wait();
    expect(await second.steal()).toBe(true);
    expect(await waited).toBe(false);
    expect(second.held).toBe(true);
    second.unlock();
    await new Promise((r) => setTimeout(r, 0));
    expect(second.held).toBe(false); // its old place in the queue is gone
  });

  it('answers the same for overlapping calls in one tab', async () => {
    const locks = new FakeLocks();
    const tab = new TabLock(locks);
    const [a, b] = await Promise.all([tab.acquire(), tab.acquire()]);
    expect([a, b]).toEqual([true, true]);
    expect(await tab.wait()).toBe(true); // a tab never waits for itself
    expect(tab.held).toBe(true);
  });

  it('frees the lock when the page goes away, and takes it again before a restored page runs', async () => {
    const locks = new FakeLocks();
    const page = new EventTarget();
    const first = new TabLock(locks);
    const other = new TabLock(locks);
    const restored: boolean[] = [];
    const unwatch = watchPage(page, first, (ok) => restored.push(ok));
    const show = (persisted: boolean) =>
      page.dispatchEvent(
        Object.defineProperty(new Event('pageshow'), 'persisted', { value: persisted }),
      );

    expect(await first.acquire()).toBe(true);
    page.dispatchEvent(new Event('pagehide'));
    expect(first.held).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(await other.acquire()).toBe(true); // another tab ran while this page sat in the cache

    show(false); // a fresh load runs the normal start
    show(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(restored).toEqual([false]);
    expect(first.held).toBe(false);

    other.unlock();
    await new Promise((r) => setTimeout(r, 0));
    show(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(restored).toEqual([false, true]);
    expect(first.held).toBe(true);
    unwatch();
  });

  it('stops telling a handler once it unsubscribes', async () => {
    const locks = new FakeLocks();
    const first = new TabLock(locks);
    let lost = 0;
    const off = first.onLost(() => (lost += 1));
    off();
    await first.acquire();
    await new TabLock(locks).steal();
    await new Promise((r) => setTimeout(r, 0));
    expect(lost).toBe(0);
  });
});

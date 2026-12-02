// One active tab per browser (WP-10.3). Each Account keeps its hybrid logical clock in memory
// (extension/src/sync/engine.ts), so two engines on one database could mint the same version.
// The tab that holds the Web Lock runs the engine; another tab waits, takes over when that tab
// closes or reloads, or takes the lock at once ("Use here").

export interface Locks {
  request(
    name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown>,
  ): Promise<unknown>;
}

export const LOCK_NAME = 'saver-web-library';

export class TabLock {
  private release: (() => void) | null = null;
  private waiting: AbortController | null = null;
  /** An acquire in flight: a second call in this tab gets its answer instead of competing. */
  private acquiring: Promise<boolean> | null = null;
  private lostHandlers: (() => void)[] = [];

  constructor(
    private readonly locks: Locks = navigator.locks as unknown as Locks,
    private readonly name = LOCK_NAME,
  ) {}

  get held(): boolean {
    return this.release !== null;
  }

  /** Called when another tab took the lock ("Use here" there). */
  onLost(handler: () => void): () => void {
    this.lostHandlers.push(handler);
    return () => {
      this.lostHandlers = this.lostHandlers.filter((h) => h !== handler);
    };
  }

  /** Takes the lock when no tab holds it. */
  acquire(): Promise<boolean> {
    if (this.held) return Promise.resolve(true);
    this.acquiring ??= this.take({ ifAvailable: true }).finally(() => (this.acquiring = null));
    return this.acquiring;
  }

  /** Takes the lock from the tab that holds it. */
  steal(): Promise<boolean> {
    this.waiting?.abort();
    return this.take({ steal: true });
  }

  /** Takes the lock when it comes free: the tab that holds it closed, reloaded or signed out. */
  wait(): Promise<boolean> {
    if (this.held) return Promise.resolve(true);
    this.waiting?.abort();
    const waiting = new AbortController();
    this.waiting = waiting;
    return this.take({ signal: waiting.signal }).finally(() => {
      if (this.waiting === waiting) this.waiting = null;
    });
  }

  private take(options: {
    ifAvailable?: boolean;
    steal?: boolean;
    signal?: AbortSignal;
  }): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let mine: (() => void) | null = null;
      this.locks
        .request(this.name, options, async (lock) => {
          if (!lock) {
            resolve(false);
            return;
          }
          await new Promise<void>((done) => {
            this.release = mine = done;
            resolve(true);
          });
        })
        .catch(() => {
          // A steal from another tab ends this request with an AbortError, and so does giving up
          // a wait (which never held the lock).
          if (mine && this.release === mine) {
            this.release = null;
            for (const handler of this.lostHandlers) handler();
          }
          resolve(false);
        });
    });
  }

  /** Lets another tab take the lock (Sign Out, page close). */
  unlock(): void {
    this.waiting?.abort();
    const release = this.release;
    this.release = null;
    release?.();
  }
}

/**
 * Frees the lock when the page goes away (close, reload, navigation), so a waiting tab takes
 * over. A page the browser brings back from its back-forward cache still has its old engine in
 * memory, so it must not run until it holds the lock again: `restored(true)` when it took the
 * lock, `restored(false)` when another tab has it now. Returns a function that stops watching.
 */
export function watchPage(
  page: EventTarget,
  lock: TabLock,
  restored: (held: boolean) => void,
): () => void {
  const hide = () => lock.unlock();
  const show = (e: Event) => {
    if (!(e as PageTransitionEvent).persisted) return;
    void lock.acquire().then(restored);
  };
  page.addEventListener('pagehide', hide);
  page.addEventListener('pageshow', show);
  return () => {
    page.removeEventListener('pagehide', hide);
    page.removeEventListener('pageshow', show);
  };
}

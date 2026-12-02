// The web library's sync loop (WP-10.3), the counterpart of the extension's background sync
// (extension/src/background/service.ts sync/syncOnce/connectRealtime): push, pull and upload for
// the active account, one run at a time; a call during a run starts one more run after it. Runs on
// start, every minute, when the tab becomes visible or the browser goes online, and when Realtime
// says the server has changes. Every result goes to the account's state, so the header can say
// when the library last synced and never show stale values as fresh.
import type { SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import { liveQuery, type Subscription } from 'dexie';
import {
  NetworkError,
  Offline,
  SessionInvalid,
  SyncStopped,
  type Account,
} from '@saver/extension/sync/engine';

export const SYNC_PERIOD_MS = 60_000;
export const TOKEN_PERIOD_MS = 5 * 60_000;
/** A change saved here is pushed this soon, so the Mac sees it without waiting for the minute. */
export const PUSH_DELAY_MS = 800;
/** Refresh the access token when it expires within this many seconds. */
export const REFRESH_MARGIN_SECONDS = 600;

export function syncError(e: unknown): string {
  if (e instanceof Offline) return 'offline';
  if (e instanceof SessionInvalid) return 'session';
  if (e instanceof SyncStopped) return e.message;
  if (e instanceof NetworkError) return 'network';
  return 'error';
}

export interface SyncLoopDeps {
  account: Account;
  client?: SupabaseClient;
  refreshIfDue?(marginSeconds: number): Promise<boolean>;
  online(): boolean;
  now(): number;
  /** After every run, so views can show the new state. */
  onRun?(): void;
}

export class SyncLoop {
  private running: Promise<void> | null = null;
  private again = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private channel: RealtimeChannel | null = null;
  private stopped = false;
  /** Each connect and each stop moves this on; a connect that was overtaken opens nothing. */
  private realtimeTurn = 0;
  private outbox: Subscription | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners: [EventTarget, string, () => void][] = [];

  constructor(readonly deps: SyncLoopDeps) {}

  /** Starts the timers, the page events and Realtime; runs once now. */
  start(target: { window?: EventTarget; document?: Document } = {}): void {
    this.stop();
    this.stopped = false;
    this.timers.push(setInterval(() => void this.sync(), SYNC_PERIOD_MS));
    if (this.deps.refreshIfDue) {
      this.timers.push(setInterval(() => void this.refreshToken(), TOKEN_PERIOD_MS));
    }
    const on = (t: EventTarget | undefined, name: string, fn: () => void) => {
      if (!t) return;
      t.addEventListener(name, fn);
      this.listeners.push([t, name, fn]);
    };
    on(target.window, 'online', () => {
      void this.sync();
      void this.connectRealtime();
    });
    on(target.window, 'focus', () => void this.sync());
    // The extension syncs after each write it handles; here a growing outbox is the signal.
    let pending = -1;
    this.outbox = liveQuery(() => this.deps.account.store.db.outbox.count()).subscribe({
      next: (count) => {
        if (pending >= 0 && count > pending) this.pushSoon();
        pending = count;
      },
      error: () => undefined,
    });
    on(target.document, 'visibilitychange', () => {
      if (target.document?.visibilityState === 'visible') void this.sync();
    });
    void this.sync();
    void this.connectRealtime();
  }

  private pushSoon(): void {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => void this.sync(), PUSH_DELAY_MS);
  }

  stop(): void {
    this.stopped = true;
    this.realtimeTurn++;
    clearTimeout(this.pushTimer);
    this.outbox?.unsubscribe();
    this.outbox = null;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const [t, name, fn] of this.listeners) t.removeEventListener(name, fn);
    this.listeners.length = 0;
    if (this.channel && this.deps.client) void this.deps.client.removeChannel(this.channel);
    this.channel = null;
  }

  /** One run, or one more after the current run. */
  sync(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.once().finally(() => {
      this.running = null;
      this.deps.onRun?.();
      if (this.again) {
        this.again = false;
        void this.sync();
      }
    });
    return this.running;
  }

  get busy(): boolean {
    return this.running !== null;
  }

  private async once(): Promise<void> {
    const account = this.deps.account;
    let error: string | null = null;
    try {
      await account.sync();
      await account.upload();
      await account.store.put('last_sync_at', new Date(this.deps.now()).toISOString());
    } catch (e) {
      error = syncError(e);
    }
    await account.store.put('last_sync_error', error);
  }

  private async refreshToken(): Promise<void> {
    if (!this.deps.online()) return;
    await this.deps.refreshIfDue?.(REFRESH_MARGIN_SECONDS).catch(() => false);
  }

  /** Pulls when the server broadcasts a seq above the cursor (02 §4). */
  async connectRealtime(): Promise<void> {
    const client = this.deps.client;
    const account = this.deps.account;
    if (!client || this.stopped) return;
    const turn = ++this.realtimeTurn;
    if (this.channel) {
      const old = this.channel;
      this.channel = null;
      await client.removeChannel(old);
    }
    if ((await account.sessionState()) !== 'valid' || !this.deps.online()) return;
    const session = (await client.auth.getSession()).data.session;
    if (turn !== this.realtimeTurn) return;
    if (session) client.realtime.setAuth(session.access_token);
    this.channel = client
      .channel(`user:${account.userId}`, { config: { private: true } })
      .on('broadcast', { event: 'changes' }, (message: { payload?: { seq?: unknown } }) => {
        const seq = Number(message.payload?.seq);
        if (Number.isFinite(seq)) {
          void account
            .onBroadcast(seq)
            .then((pulled) => pulled && this.deps.onRun?.())
            .catch(() => undefined);
        }
      })
      .subscribe();
  }
}

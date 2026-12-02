// Synced preferences (WP-10.28, R-52, ADR-0015 §5). The look of the library, Home's set, the film
// grouping and every view's Display settings follow the user between browsers through
// user_settings.web_prefs, a map merged per key on the server (0027). Its keys are flat: 'theme',
// 'preset', 'accent', 'font', 'cards', 'homeSet', 'rollGroup' and 'display.<view key>'. Everything
// else stays in this browser (prefs/prefs.ts keeps the whole record in WebLocalDB): keep offline,
// the cache size, cut-outs, the sidebar's state, the legacy collection styles and alert settings.
//
// The row is read as this browser holds it (the pulled row with its own writes on top), so a
// change from another browser applies as soon as it is pulled. Writes go through the engine, one
// key per changed preference, and make the row (id = the user's id) when there is none.
import type { Account } from '@saver/extension/sync/engine';
import { liveQuery } from 'dexie';
import { jsonbBytes } from '@/core/page/jsonb';
import type { WebLocalDB } from './db';
import {
  DEFAULT_PREFS,
  MAX_DISPLAY_KEYS,
  normalizeDisplay,
  normalizePrefs,
  validViewKey,
  type DisplaySettings,
  type Prefs,
} from './prefs';

/** The synced keys besides the Display ones. */
export const SYNCED_KEYS = [
  'theme',
  'preset',
  'accent',
  'font',
  'cards',
  'homeSet',
  'rollGroup',
] as const satisfies readonly (keyof Prefs)[];
type SyncedKey = (typeof SYNCED_KEYS)[number];

export const DISPLAY_PREFIX = 'display.';
/** The server's limit on web_prefs (0027): octet_length of its jsonb text. */
export const MAX_WEB_PREFS_BYTES = 16384;

export type SyncedMap = Record<string, unknown>;

const SEEDED = 'web_prefs_seeded';
/** Synced changes kept in this browser until the server can take them. */
const WAITING = 'web_prefs_waiting';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A synced value as an import would store it; undefined when it is not one. */
function checkedValue(key: SyncedKey, value: unknown): unknown {
  const checked = normalizePrefs({ [key]: value, display: {} })[key];
  return checked !== DEFAULT_PREFS[key] || same(value, DEFAULT_PREFS[key]) ? checked : undefined;
}

/** The synced keys of `prefs` as the flat map web_prefs stores. */
export function syncedMap(prefs: Prefs): SyncedMap {
  const out: SyncedMap = {};
  for (const key of SYNCED_KEYS) out[key] = prefs[key];
  for (const [view, display] of Object.entries(prefs.display)) {
    out[DISPLAY_PREFIX + view] = display;
  }
  return out;
}

/** The synced keys whose value differs between two records; a Display key that went is null. */
export function diffSynced(before: Prefs, after: Prefs): SyncedMap {
  const a = syncedMap(before);
  const b = syncedMap(after);
  const out: SyncedMap = {};
  for (const [key, value] of Object.entries(b)) if (!same(a[key], value)) out[key] = value;
  for (const key of Object.keys(a)) if (!(key in b)) out[key] = null;
  return out;
}

/**
 * `prefs` with a synced map over it. Values are checked as an import's are; a bad one leaves this
 * browser's value. Once this browser has written its own Display keys (`authoritative`), the map
 * holds every view's settings; before that, a view only this browser knows keeps its settings.
 */
export function applySynced(
  prefs: Prefs,
  map: SyncedMap | null,
  { authoritative }: { authoritative: boolean },
): Prefs {
  if (!map) return prefs;
  const next: Prefs = { ...prefs };
  for (const key of SYNCED_KEYS) {
    if (!(key in map)) continue;
    const value = checkedValue(key, map[key]);
    if (value !== undefined) (next as Record<SyncedKey, unknown>)[key] = value;
  }
  const display: Record<string, DisplaySettings> = authoritative ? {} : { ...prefs.display };
  for (const [key, value] of Object.entries(map)) {
    if (!key.startsWith(DISPLAY_PREFIX)) continue;
    const view = key.slice(DISPLAY_PREFIX.length);
    const d = validViewKey(view) ? normalizeDisplay(value) : null;
    if (d) display[view] = d;
    else if (value === null) delete display[view];
  }
  next.display = Object.fromEntries(Object.entries(display).slice(0, MAX_DISPLAY_KEYS));
  return next;
}

export class SyncedPrefs {
  constructor(
    readonly account: Account,
    readonly local: WebLocalDB,
  ) {}

  /** The synced map as this browser holds it; null before the row exists here. */
  async read(): Promise<SyncedMap | null> {
    const row = await this.account.store.row('user_settings', this.account.userId);
    return (row?.web_prefs as SyncedMap | null | undefined) ?? null;
  }

  /**
   * One map write of the changed keys (null removes a key). It makes the row when it is missing.
   * A write that would take the map over the server's limit is refused here, before the outbox.
   */
  async write(changes: SyncedMap): Promise<void> {
    if (!Object.keys(changes).length) return;
    await this.account.store.transaction(async () => {
      const merged: SyncedMap = { ...((await this.read()) ?? {}) };
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      if (jsonbBytes(merged) > MAX_WEB_PREFS_BYTES) {
        throw new RangeError('web_prefs would be over 16 KiB');
      }
      await this.account.write('user_settings', this.account.userId, { web_prefs: changes });
    });
  }

  /** Follows the row: `on` gets the map now and after every pull or write that changes it. */
  watch(on: (map: SyncedMap | null) => void): () => void {
    let last: string | undefined;
    const sub = liveQuery(() => this.read()).subscribe({
      next: (map) => {
        const text = JSON.stringify(map);
        if (text === last) return;
        last = text;
        on(map);
      },
      error: (e) => console.warn('web_prefs', e),
    });
    return () => sub.unsubscribe();
  }

  async isSeeded(): Promise<boolean> {
    return Boolean((await this.local.prefs.get(SEEDED))?.value);
  }

  /**
   * Once per browser, after a pull: the keys nobody has synced yet get this browser's own choices
   * (a value that is not the default). Keys another browser set are left alone. Returns the keys
   * written.
   */
  async seed(prefs: Prefs): Promise<SyncedMap> {
    if (await this.isSeeded()) return {};
    const map = (await this.read()) ?? {};
    const defaults = syncedMap(DEFAULT_PREFS);
    const missing: SyncedMap = {};
    for (const [key, value] of Object.entries(syncedMap(prefs))) {
      if (!(key in map) && !same(defaults[key], value)) missing[key] = value;
    }
    await this.write(missing);
    await this.local.prefs.put({ key: SEEDED, value: true });
    return missing;
  }
}

/**
 * The preferences of a signed-in tab (SignedIn): this browser's record with the synced map over
 * it. A change is shown and kept in this browser at once; its synced keys are written a moment
 * later as one map write, and until then they win over a pulled map. After the first successful
 * sync, this browser's own choices fill the keys nobody synced (SyncedPrefs.seed).
 */
export class PrefsSync {
  private current: Prefs = DEFAULT_PREFS;
  private seeded = false;
  private pending: SyncedMap = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<(prefs: Prefs) => void>();

  private supported = false;
  /** When this tab's session began: a sync must finish after it before seeding. */
  private readonly since = Date.now();

  constructor(
    readonly synced: SyncedPrefs,
    private readonly options: {
      delayMs?: number;
      onError?: (error: unknown) => void;
      /**
       * False when the server says it has no web_prefs column yet (a site deployed before its
       * migration): the changes then wait in this browser instead of failing on the server.
       */
      serverHasColumn?: () => Promise<boolean>;
    } = {},
  ) {}

  private async canWrite(): Promise<boolean> {
    if (!this.supported) this.supported = (await this.options.serverHasColumn?.()) ?? true;
    return this.supported;
  }

  get prefs(): Prefs {
    return this.current;
  }

  subscribe(fn: (prefs: Prefs) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private show(next: Prefs, keep = true): void {
    if (next === this.current) return;
    this.current = next;
    if (keep)
      void this.synced.local.prefs.put({ key: 'prefs', value: next }).catch(() => undefined);
    for (const fn of this.listeners) fn(next);
  }

  /** Reads this browser's record (a broken one is the defaults) and the synced map it holds. */
  async load(): Promise<Prefs> {
    const [rec, seeded, map, waiting] = await Promise.all([
      this.synced.local.prefs.get('prefs').catch(() => undefined),
      this.synced.isSeeded().catch(() => false),
      this.synced.read().catch(() => null),
      this.synced.local.prefs.get(WAITING).catch(() => undefined),
    ]);
    this.seeded = seeded;
    const held = waiting?.value;
    if (held && typeof held === 'object')
      this.pending = { ...(held as SyncedMap), ...this.pending };
    const over = Object.keys(this.pending).length ? { ...map, ...this.pending } : map;
    this.show(applySynced(normalizePrefs(rec?.value), over, { authoritative: seeded }), false);
    if (Object.keys(this.pending).length) void this.flush();
    return this.current;
  }

  private remote(map: SyncedMap | null): void {
    const over = Object.keys(this.pending).length ? { ...map, ...this.pending } : map;
    this.show(applySynced(this.current, over, { authoritative: this.seeded }));
  }

  /**
   * Follows the synced row, and seeds once after a sync of this session that succeeded. Returns
   * the stop. Only a last_sync_at from after this tab made its PrefsSync counts: a value left
   * from an earlier session says nothing about the row's map (a browser signed in before web_prefs
   * existed holds a row without it), so seeding then would overwrite keys another browser synced.
   */
  start(): () => void {
    const stopWatch = this.synced.watch((map) => this.remote(map));
    const store = this.synced.account.store;
    const sub = liveQuery(async () => ({
      at: await store.get<string | null>('last_sync_at', null),
      error: await store.get<string | null>('last_sync_error', null),
    })).subscribe({
      next: ({ at, error }) => {
        if (this.seeded || !at || error || !(Date.parse(at) >= this.since)) return;
        this.seeded = true;
        void this.canWrite()
          .then(async (ok) => {
            if (!ok) {
              this.seeded = false;
              return;
            }
            await this.flush();
            await this.synced.seed(this.current);
          })
          .then(() => this.synced.read())
          .then((map) => this.remote(map))
          .catch((e) => {
            this.seeded = false;
            this.options.onError?.(e);
          });
      },
      error: () => undefined,
    });
    return () => {
      stopWatch();
      sub.unsubscribe();
      void this.flush();
    };
  }

  /** Applies a change; its synced keys are written after `delayMs` (one write for a drag). */
  update(fn: (p: Prefs) => Prefs): Prefs {
    const before = this.current;
    const next = normalizePrefs(fn(before));
    const changes = diffSynced(before, next);
    this.show(next);
    if (Object.keys(changes).length) {
      Object.assign(this.pending, changes);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.flush(), this.options.delayMs ?? 300);
    }
    return next;
  }

  /** Writes the waiting synced keys now (or keeps them here while the server cannot take them). */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!Object.keys(this.pending).length) return;
    if (!(await this.canWrite())) {
      await this.synced.local.prefs
        .put({ key: WAITING, value: this.pending })
        .catch(() => undefined);
      return;
    }
    const changes = this.pending;
    this.pending = {};
    try {
      await this.synced.write(changes);
      await this.synced.local.prefs.delete(WAITING).catch(() => undefined);
    } catch (e) {
      // The change stays in this browser; the toast says it did not reach the others.
      this.options.onError?.(e);
    }
  }
}

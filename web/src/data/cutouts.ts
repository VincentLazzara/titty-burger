// The cut-out queue in a signed-in tab (WP-10.18, ADR-0014; WP-10.63, ADR-0021 §2):
// core/cutouts/queue.ts with this browser's network, the session's token, the account's BlobStore,
// the cut-out Web Worker, the `cutout` Edge Function (fal.ai's BiRefNet v2) and the user's setting. SignedIn starts it in the tab that holds the library lock and stops it when the
// tab lets go. It looks for work when product rows change (a save, a re-run, a sync), when the tab
// becomes visible, when the browser comes online, and every few minutes.
//
// For the catalog cards (WP-10.19): useCardCutout(item, details, assets) says what the card shows
// (core/cutouts/state.ts: `ready` with the polished asset, else the original and why), and
// useCutoutStatus() the queue's progress ("Cutting out 3 of 80").
//
// The setting (on or off) is this browser's, per account, in WebLocalDB under the key `cutouts`; it
// never syncs. It is on by default and nothing asks first (the user, 2026-12-01); only the Settings
// switch turns it off. The e2e build (--mode e2e) starts with cut-outs off, as no other spec serves
// the function, so only web_cutouts.spec.ts turns them on; it calls the real function, served on
// the test machine with a stub of fal (web/e2e/cutout_function.ts), at the build's
// __FUNCTIONS_URL__.
//
// A padding or shadow change composes again from the item's stored cut-out, which the claim hands
// out (no call to fal; this replaces the kept-mask cache of phase-6 QA #9). runCutouts tracks its
// queue (core/cutouts/active.ts) so Sign Out stops it before it forgets the account, and it says
// which item the queue is cutting out (setCutoutRunning: the overlay's "Cutting out…", phase-7
// QA #1). It also drops the caches the in-browser model left (legacyCutoutCaches), once a tab.
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { sha256Hex } from '@saver/extension/blob/sha256';
import { liveQuery } from 'dexie';
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { trackCutouts } from '@/core/cutouts/active';
import { dropLegacyCutoutCaches } from '@/core/cutouts/legacy';
import {
  CutoutQueue,
  PROTOCOL_VERSION,
  RpcError,
  type CoverInput,
  type CutoutStatus,
} from '@/core/cutouts/queue';
import { cutoutReply, dataUri } from '@/core/cutouts/remote';
import { cardCutout, type CardCutout } from '@/core/cutouts/state';
import { CutoutError, SERVICE_MESSAGE } from '@/core/cutouts/treatment';
import type { WebLocalDB } from '@/prefs/db';
import { WorkerRunner } from '@/workers/client';

declare const __CUTOUTS_DEFAULT__: 'on' | 'off';
declare const __FUNCTIONS_URL__: string;

/** The e2e build starts with cut-outs off, until the test turns them on. */
export const CUTOUTS_OFF_BY_DEFAULT =
  typeof __CUTOUTS_DEFAULT__ !== 'undefined' && __CUTOUTS_DEFAULT__ === 'off';

/**
 * Where the Edge Functions are: the project's /functions/v1, unless the build names another
 * (the e2e build serves the cutout function on the test machine, web/e2e/cutout_function.ts).
 */
export function functionsUrl(supabaseUrl: string): string {
  const own = typeof __FUNCTIONS_URL__ === 'string' ? __FUNCTIONS_URL__ : '';
  return (own || `${supabaseUrl.replace(/\/+$/, '')}/functions/v1`).replace(/\/+$/, '');
}

/**
 * The longest the cutout function may take (ADR-0021 §2): its own limit is under 100 s (fal 60 s,
 * then the mask's checks), so a call that never answers fails like a timeout, while the claim's
 * heartbeats go on.
 */
export const CUTOUT_TIMEOUT_MS = 100_000;
/**
 * How soon the queue looks after the pending rows change. Short: the queue runs one pass at a time
 * and a kick during a pass only asks for one more, so a burst of rows from a pull costs no more
 * than that (a padding or shadow change waited 1.5 s here; phase-7 integrator issue).
 */
export const KICK_DELAY_MS = 250;
/**
 * The longest an RPC of the queue may take (phase-8 R1): one that never answers fails like a
 * network error, so a stalled hand-back or claim never holds the queue until a reload.
 */
export const RPC_TIMEOUT_MS = 30_000;
/**
 * The longest an upload of a cut-out may take, before the time its bytes need (phase 9): a request
 * body cannot be watched for stalls as a download's can, so the limit grows with the upload's size
 * at UPLOAD_SLOWEST_BYTES_PER_S, and a large result on a slow line still finishes.
 */
export const UPLOAD_TIMEOUT_MS = 120_000;
/** The slowest upload the limit allows for: 32 KiB/s (about 0.26 Mbps). */
export const UPLOAD_SLOWEST_BYTES_PER_S = 32 * 1024;

/** The limit on an upload of `bytes`: the base limit plus their time at the slowest rate. */
export function uploadTimeoutMs(bytes: number): number {
  return UPLOAD_TIMEOUT_MS + Math.ceil((Math.max(0, bytes) / UPLOAD_SLOWEST_BYTES_PER_S) * 1000);
}
/** Covers kept in memory after their download, so the next change to the item skips it. */
const KEPT_COVERS = 4;
const SWEEP_MS = 3 * 60_000;
const LOW_BATTERY = 0.2;

/**
 * Cut-outs are on unless the Settings switch turned them off; nothing asks first. The user,
 * 2026-12-01, of the card that asked before photos went to fal.ai (WP-10.68 review, 2026-11-17):
 * "gets prompted EVERY fkn time. why would it NOT be on?" (21-decisions-and-risks.md, C-20).
 */
export interface CutoutSettings {
  enabled: boolean;
}

export const DEFAULT_CUTOUT_SETTINGS: CutoutSettings = { enabled: !CUTOUTS_OFF_BY_DEFAULT };

/**
 * The stored setting. Off only when the Settings switch turned it off: the switch stores
 * `chosen: true` (since 2026-12-01), and from 2026-11-17 a switch turned off after it was on
 * stored `agreed: true`. Any other `enabled: false` is read past as the default: the consent
 * card's "Not now" and the in-browser model's off (its `backend` and `noted` are gone, ADR-0021).
 */
export function normalizeCutoutSettings(raw: unknown): CutoutSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (r.enabled === true) return { enabled: true };
  if (r.enabled === false && (r.chosen === true || r.agreed === true)) return { enabled: false };
  return { ...DEFAULT_CUTOUT_SETTINGS };
}

/** Cut-outs run in this browser. */
export const cutoutsRun = (s: CutoutSettings): boolean => s.enabled;

export async function readCutoutSettings(local: WebLocalDB): Promise<CutoutSettings> {
  try {
    return normalizeCutoutSettings((await local.prefs.get('cutouts'))?.value);
  } catch {
    return { ...DEFAULT_CUTOUT_SETTINGS };
  }
}

/** Stores the Settings switch's choice (its only writer), marked as chosen. */
export function writeCutoutSettings(local: WebLocalDB, s: CutoutSettings): Promise<unknown> {
  return local.prefs
    .put({ key: 'cutouts', value: { enabled: s.enabled, chosen: true } })
    .catch(() => undefined);
}

type BatteryNavigator = {
  getBattery?: () => Promise<EventTarget & { level: number; charging: boolean }>;
};

/**
 * Battery low and not charging, where the browser tells (navigator.getBattery). `ended` is called
 * when that stops (plugged in, or charged past the mark), so the paused queue looks for work at
 * once instead of at its next sweep.
 */
export function batteryWatch(
  nav: BatteryNavigator = navigator as Navigator & BatteryNavigator,
  ended: () => void = () => undefined,
): () => boolean {
  let low = false;
  void nav
    .getBattery?.()
    .then((b) => {
      const read = () => {
        const was = low;
        low = !b.charging && b.level < LOW_BATTERY;
        if (was && !low) ended();
      };
      read();
      b.addEventListener('levelchange', read);
      b.addEventListener('chargingchange', read);
    })
    .catch(() => undefined);
  return () => low;
}

/**
 * Keeps the last `max` covers downloaded (by sha256: the download checked the bytes), so a padding
 * or shadow change right after a cut-out composes from the cover in memory instead of signing and
 * downloading it again. A failed download keeps nothing.
 */
export function memoCovers(
  download: (cover: CoverInput) => Promise<Blob>,
  max = KEPT_COVERS,
  cached?: (sha256: string) => Promise<Blob | null>,
): (cover: CoverInput) => Promise<Blob> {
  const kept = new Map<string, Blob>();
  return async (cover) => {
    const hit = kept.get(cover.sha256);
    if (hit) {
      kept.delete(cover.sha256);
      kept.set(cover.sha256, hit);
      return hit;
    }
    // The display cache's copy (the grid showed the original before its cut-out): checked by
    // sha256 when it was downloaded, so no second download.
    const blob = (await cached?.(cover.sha256).catch(() => null)) ?? (await download(cover));
    kept.set(cover.sha256, blob);
    for (const k of kept.keys()) {
      if (kept.size <= max) break;
      kept.delete(k);
    }
    return blob;
  };
}

export interface CutoutHooks {
  settings(): CutoutSettings;
  /** Bytes the display cache holds for this sha256, or null (never downloads). */
  cached?(sha256: string): Promise<Blob | null>;
  /** A job completed: pull now. */
  synced(): void;
}

export function browserCutoutQueue(account: Account, hooks: CutoutHooks): CutoutQueue {
  const base = account.env.supabaseUrl.replace(/\/+$/, '');
  const functions = functionsUrl(base);
  const token = async (refresh: boolean) =>
    (await account.sessionState()) === 'valid'
      ? account.tokens.accessToken(account.userId, refresh ? { refresh } : {})
      : null;
  /** fetch with the session; each attempt fails after `limit` ms (its body read included). */
  const authed = async (url: string, init: RequestInit, limit: number): Promise<Response> => {
    let res: Response | null = null;
    for (const refresh of [false, true]) {
      const t = await token(refresh);
      if (!t) throw new RpcError(401, 'no session');
      res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(limit),
        headers: {
          ...(init.headers as Record<string, string>),
          apikey: account.env.anonKey,
          authorization: `Bearer ${t}`,
        },
      });
      if (res.status !== 401) return res;
      await res.body?.cancel().catch(() => undefined);
    }
    return res!;
  };
  // Plugged in again: look for work now (the queue is made just below).
  let queue: CutoutQueue | null = null;
  const lowPower = batteryWatch(undefined, () => queue?.kick());
  queue = new CutoutQueue({
    account,
    async rpc(name, body) {
      const res = await authed(
        `${base}/rest/v1/rpc/${name}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ p: body }),
        },
        RPC_TIMEOUT_MS,
      );
      if (!res.ok) throw new RpcError(res.status, `${name}: HTTP ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    },
    download: memoCovers(
      (cover) =>
        account.blobs.download({
          bucket: cover.bucket as 'originals' | 'derived',
          storage_path: cover.path,
          sha256: cover.sha256,
        }),
      undefined,
      hooks.cached,
    ),
    async upload(path, blob) {
      const res = await authed(
        `${base}/storage/v1/object/derived/${path}`,
        {
          method: 'POST',
          headers: { 'content-type': blob.type || 'application/octet-stream', 'x-upsert': 'false' },
          body: blob,
        },
        uploadTimeoutMs(blob.size),
      );
      if (res.ok) return;
      const text = await res.text().catch(() => '');
      // The same bytes are already there (a repeated job): fine, the path is their hash.
      if ((res.status === 400 || res.status === 409) && /duplicate|already exists/i.test(text))
        return;
      throw new RpcError(res.status, `upload: HTTP ${res.status}`);
    },
    sha256: (blob) => sha256Hex(blob),
    async segment(keys, jpeg) {
      const image = await dataUri(jpeg, 'image/jpeg');
      let res: Response;
      try {
        res = await authed(
          `${functions}/cutout`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              protocol_version: PROTOCOL_VERSION,
              job_id: keys.job_id,
              claim_token: keys.claim_token,
              image,
            }),
          },
          CUTOUT_TIMEOUT_MS,
        );
      } catch (e) {
        // Offline, a timeout, a refused connection: a passing failure of the service.
        const what = e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network';
        throw new CutoutError('service_failed', `${SERVICE_MESSAGE} (${what})`, true);
      }
      const json: unknown = await res.json().catch(() => null);
      return cutoutReply(res.status, json, Date.now());
    },
    runner: new WorkerRunner(),
    enabled: () => cutoutsRun(hooks.settings()),
    online: () => navigator.onLine,
    visible: () => document.visibilityState === 'visible',
    lowPower,
    now: () => Date.now(),
    synced: hooks.synced,
  });
  return queue;
}

// The item this tab is cutting out now (cutouts brief ruling 4): runCutouts sets it from the
// queue's state; the overlay says "Cutting out…" for it (ui/library/media.tsx useCutoutRunning).
let runningId: string | null = null;
const runningListeners = new Set<() => void>();

/** Sets (or clears, with null) the item this tab is cutting out. */
export function setCutoutRunning(itemId: string | null): void {
  if (runningId === itemId) return;
  runningId = itemId;
  for (const fn of runningListeners) fn();
}

/** Whether this tab is cutting out the item now. */
export function useCutoutRunning(itemId: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      runningListeners.add(fn);
      return () => runningListeners.delete(fn);
    },
    () => runningId === itemId,
    () => false,
  );
}

/** The item a status says is being cut out: only while a job runs. */
const runningItem = (s: CutoutStatus) => (s.phase === 'running' ? s.itemId : null);

/** Starts the queue and its triggers; returns the function that stops both. */
export function runCutouts(
  queue: CutoutQueue,
  account: Account,
  target: Window = window,
  doc: Document = document,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => queue.kick(), KICK_DELAY_MS);
  };
  const kick = () => queue.kick();
  target.addEventListener('online', kick);
  target.addEventListener('offline', kick);
  doc.addEventListener('visibilitychange', kick);
  let last = '';
  const rows = liveQuery(async () => {
    const recs = await account.store.db.rows
      .where('entity')
      .equals('product_details')
      .filter((r) => r.data.polish_state === 'pending')
      .primaryKeys();
    return recs.map(String).sort().join(',');
  }).subscribe({
    next: (key) => {
      if (key !== last) soon();
      last = key;
    },
    error: () => undefined,
  });
  const sweep = setInterval(kick, SWEEP_MS);
  const unrunning = queue.subscribe(() => setCutoutRunning(runningItem(queue.status())));
  const untrack = trackCutouts(account.userId, queue);
  void dropLegacyCutoutCaches(account.userId);
  queue.start();
  setCutoutRunning(runningItem(queue.status()));
  return () => {
    untrack();
    clearTimeout(timer);
    clearInterval(sweep);
    target.removeEventListener('online', kick);
    target.removeEventListener('offline', kick);
    doc.removeEventListener('visibilitychange', kick);
    rows.unsubscribe();
    queue.stop();
    unrunning();
    setCutoutRunning(null);
  };
}

export interface CutoutsValue {
  queue: CutoutQueue;
  settings: CutoutSettings;
  setSettings(update: (s: CutoutSettings) => CutoutSettings): void;
}

export const CutoutsContext = createContext<CutoutsValue | null>(null);

export function useCutouts(): CutoutsValue | null {
  return useContext(CutoutsContext);
}

const IDLE: CutoutStatus = {
  phase: 'off',
  reason: null,
  engine: null,
  done: 0,
  total: 0,
  itemId: null,
};

/** The queue's progress in this tab. */
export function useCutoutStatus(): CutoutStatus {
  const queue = useCutouts()?.queue ?? null;
  const subscribe = useCallback(
    (onChange: () => void) => queue?.subscribe(onChange) ?? (() => undefined),
    [queue],
  );
  return useSyncExternalStore(subscribe, () => queue?.status() ?? IDLE);
}

/**
 * What a product or auction card shows: `ready` with the polished asset, or the original with
 * the reason (pending, running in this tab, failed, original chosen). `details` is the item's
 * product_details row (Library.products), `assets` its assets (Library.assets).
 */
export function useCardCutout(
  item: Row,
  details: Row | null | undefined,
  assets: Row[] | undefined,
): CardCutout {
  const status = useCutoutStatus();
  return cardCutout(item, details, assets, status.itemId);
}

// The web library's cut-out queue (WP-10.18, ADR-0014 §2 and §4). The user: "Use an auto background
// remover (ml model, small but powerful one) and run items through that, normalize it, center it"
// so products across brands look the same; and it runs in the browser. This queue works the
// account's own polish jobs (the server's queue; the server worker may work it too) through the
// user-scoped RPCs of migration 0026: claim one, download its cover, cut it out in the worker
// (pipeline.ts in src/workers), upload the image to derived/{uid}/{sha256}, complete the job.
// The sync then brings the asset and polish_state ready to every device.
//
// Hosted cut-outs and image versions (WP-10.63, ADR-0021 §1 and §2): the worker's segmenter asks
// the `cutout` Edge Function (fal.ai's BiRefNet v2) for the mask, through `deps.segment` with the
// job's claim, which the function checks (polish_cutout_begin_mine). A fresh mask also gives the
// raw cut-out, which is uploaded next to the card image and completes the job as its `cutout`
// (role cutout; the server sets each asset's source). When the claim hands out the item's stored
// cut-out of the same cover and Re-run count (`cutout`), its alpha is the mask: nothing is sent to
// the service, and the card image names it (`source_cutout_id`). The service's answers:
// superseded writes nothing (the job is no longer ours); the daily cap, a busy or unavailable
// service hand the claim back (its attempt kept) and pause the queue until it takes calls again;
// an unreadable or too large picture fails for good; anything else is a passing failure.
//
// One at a time, never on the main thread. Only in the tab that holds the library lock, while it
// is visible, online, not on a low battery, and the setting is on. Each job starts when the
// browser is idle. The worker starts on the first job that needs it (not before), once per tab.
// A failure of the item (Couldn't isolate the item, an unreadable cover) fails the job for good;
// the card keeps the original. A passing failure goes back to the server's backoff. A failure of
// the service or the runtime pauses the whole queue with its own backoff. A worker that crashes on
// a picture fails that job as passing the first time (memory a moment short is not the picture's
// fault) and for good when the same job crashes it again; crashes in a row pause the queue, so a
// browser whose worker keeps failing does not use up every job's attempts. A tab that stops (or a
// setting that changes) mid-job, or a worker gone between two jobs, hands the claim back
// (polish_fail_mine with release, 0026): the job is queued again at once and keeps its attempt.
// That includes a claim still on its way when the tab stopped: it is handed back as it arrives.
// No claim goes out while a hand-back is on its way (the server would still say the job is held),
// and the queue looks for work again when one lands (phase-6 review #4).
// Work of an older generation (before a stop() or reset()) writes nothing, pauses nothing and
// shows nothing.
//
// The pill's count (phase-6 QA #3): `done` counts the cut-outs of this run of work and starts again
// when the queue goes idle; `total` is done plus what still waits, counted again when work is
// queued meanwhile. An item this tab finished stays pending in this browser until the pull brings
// it ready: it counts as done, not as waiting, until its params or cover change.
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import type { CutoutMime, EncodedImage } from './pipeline';
import {
  CutoutError,
  DOWNLOAD_MESSAGE,
  MAX_SOURCE_BYTES,
  NO_INPUT_MESSAGE,
  SERVICE_MESSAGE,
  TOO_LARGE_MESSAGE,
} from './treatment';

export const PROTOCOL_VERSION = 2;
/** The claim's lease: the server worker leaves the job alone this long; renewed by heartbeats. */
export const LEASE_SECONDS = 300;
export const HEARTBEAT_MS = 60_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 30 * 60_000;
/** Jobs that crashed the worker, remembered so a second crash fails them for good. */
const CRASHED_KEEP = 64;
/** Longest wait for a hand-back to land before claiming again. */
export const RELEASE_WAIT_MS = 10_000;
export const UPLOAD_MESSAGE = 'The cut-out could not be uploaded.';

export interface RunnerResult {
  blob: Blob;
  mime: CutoutMime;
  width: number;
  height: number;
  area: number;
  /** The raw cut-out, when the segmenter ran (not when a stored cut-out gave the mask). */
  raw?: EncodedImage;
}

/** What one run needs from the tab: the service call, and the stored cut-out when there is one. */
export interface RunContext {
  /** The mask's PNG for this JPEG of the working image; throws the service's CutoutError. */
  segment(jpeg: Blob): Promise<Blob>;
  stored?: Blob;
}

/** The cut-out worker, as the queue sees it (src/workers/client.ts). */
export interface CutoutRunner {
  /** Starts the worker. Rejects with CutoutError model_load. */
  prepare(): Promise<string>;
  run(blob: Blob, params: unknown, ctx: RunContext): Promise<RunnerResult>;
  dispose(): void;
}

/** A claim's keys, as every RPC about the job (and the cutout function) takes them. */
export interface ClaimKeys {
  protocol_version: number;
  job_id: string;
  claim_token: string;
}

export class RpcError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface CoverInput {
  bucket: string;
  path: string;
  sha256: string;
  bytes: number;
  mime?: string;
}

export interface CutoutQueueDeps {
  account: Pick<Account, 'userId' | 'store'>;
  /** POST /rest/v1/rpc/<name> with the session; throws (RpcError or a network error) on failure. */
  rpc(name: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The cover's bytes, sha256 checked (BlobStore.download). */
  download(cover: CoverInput): Promise<Blob>;
  /** Uploads to bucket derived at `path` ('{uid}/{sha256}'); an object already there is fine. */
  upload(path: string, blob: Blob): Promise<void>;
  sha256(blob: Blob): Promise<string>;
  /**
   * POST the working image's JPEG to the `cutout` Edge Function under the job's claim; resolves
   * with the mask's PNG, throws CutoutError (remote.ts cutoutReply codes).
   */
  segment(keys: ClaimKeys, jpeg: Blob): Promise<Blob>;
  runner: CutoutRunner;
  /** The user's setting. */
  enabled(): boolean;
  online(): boolean;
  /** The tab is visible (a hidden tab finishes its job but starts no other). */
  visible(): boolean;
  /** Battery low and not charging. */
  lowPower?(): boolean;
  now(): number;
  /** setTimeout, for tests. Returns a cancel function. */
  schedule?(fn: () => void, ms: number): () => void;
  /** requestIdleCallback, for tests. */
  idle?(fn: () => void): void;
  /** A job completed: pull now, so the card shows the cut-out. */
  synced?(): void;
}

/** `loading`: the worker starts. `stopped`: the server needs a newer client. */
export type CutoutPhase = 'off' | 'idle' | 'waiting' | 'loading' | 'running' | 'paused' | 'stopped';

export interface CutoutStatus {
  phase: CutoutPhase;
  /**
   * Why it waits (offline, hidden, battery) or is paused: `limit` when today's cut-outs are used
   * up, `service` when the cut-out service is not available.
   */
  reason: 'offline' | 'hidden' | 'battery' | 'limit' | 'service' | null;
  /** `remote` once the worker is ready. */
  engine: string | null;
  /** Cut-outs this tab finished since it was last idle, and those plus the ones still waiting. */
  done: number;
  total: number;
  /** The item being cut out. */
  itemId: string | null;
}

/** The item's stored cut-out the claim hands out (polish_claim_mine `cutout`, migration 0045). */
export interface StoredCutout {
  id: string;
  bucket: string;
  storage_path: string;
  sha256: string;
  mime?: string;
  width?: number;
  height?: number;
}

interface Job {
  job_id: string;
  claim_token: string;
  item_id: string;
  input_key: string;
  params: unknown;
  attempts: number;
  inputs?: { assets?: Partial<CoverInput & { asset_id: string }>[] };
}

/** What a pending item's cut-out is made from here: its polish params and its cover. */
const inputMark = (details: Row, item: Row): string =>
  JSON.stringify([details.polish_params ?? null, item.cover_asset_id ?? null]);

/** The claim's stored cut-out, when it is one (anything else: none). */
function storedCutout(raw: unknown): StoredCutout | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const str = (v: unknown) => typeof v === 'string' && v.length > 0;
  if (!str(c.id) || !str(c.bucket) || !str(c.storage_path) || !str(c.sha256)) return null;
  return c as unknown as StoredCutout;
}

const backoff = (n: number) => Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, n - 1));
const live = (r: Row | null | undefined): r is Row => !!r && r.deleted_at == null;

export class CutoutQueue {
  private started = false;
  private running: Promise<void> | null = null;
  private again = false;
  private cancelTimer: (() => void) | null = null;
  private pausedUntil = 0;
  private failures = 0;
  /** Worker crashes since the last cut-out that worked. */
  private crashes = 0;
  private readonly crashed: string[] = [];
  private stopped = false;
  /** Why the queue is paused, when the service said (the status line's reason). */
  private pauseReason: 'limit' | 'service' | null = null;
  private engine: string | null = null;
  /** Bumped by stop() and reset(): work of an older generation writes nothing more. */
  private generation = 0;
  /** The job this tab holds and has not finished or failed yet. */
  private claim: { protocol_version: number; job_id: string; claim_token: string } | null = null;
  /** Hand-backs (polish_fail_mine with release) still on their way. */
  private readonly releasing = new Set<Promise<void>>();
  /** A claim on its way: if it answers after a stop(), it is handed back (settled() waits). */
  private claiming: Promise<void> | null = null;
  /**
   * Items this tab finished, with the input they were cut out for, until the pull brings them.
   * Each entry is its own object, so a count that read the map before an entry was set or set
   * again never drops the newer one (phase-7 QA #3).
   */
  private readonly finished = new Map<string, { mark: string }>();
  /**
   * Bumped when the loop counts and when a job finishes: a recount begun before either is older
   * than what the pill shows (phase-8 V1; `done` alone could be 0 again after an idle).
   */
  private counts = 0;
  private readonly listeners = new Set<() => void>();
  private state: CutoutStatus = {
    phase: 'idle',
    reason: null,
    engine: null,
    done: 0,
    total: 0,
    itemId: null,
  };
  /** Most cut-outs running at once (tests). */
  peak = 0;
  private active = 0;

  constructor(readonly deps: CutoutQueueDeps) {}

  status(): CutoutStatus {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<CutoutStatus>): void {
    const next = { ...this.state, ...patch };
    if (Object.entries(patch).every(([k, v]) => this.state[k as keyof CutoutStatus] === v)) return;
    this.state = next;
    for (const l of this.listeners) l();
  }

  start(): void {
    this.started = true;
    this.kick();
  }

  /** The tab let go of the lock or signed out: nothing more is claimed or written. */
  stop(): void {
    this.release();
    this.started = false;
    this.generation++;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.deps.runner.dispose();
    this.engine = null;
    this.set({ phase: 'idle', itemId: null, engine: null });
  }

  /** The setting changed (off or on): the worker starts afresh on the next job. */
  reset(): void {
    this.release();
    this.generation++;
    this.deps.runner.dispose();
    this.engine = null;
    this.pausedUntil = 0;
    this.pauseReason = null;
    this.failures = 0;
    this.set({ engine: null, itemId: null });
    this.kick();
  }

  /**
   * Gives the claim in hand back (polish_fail_mine with release, 0026): the job is queued again
   * at once and the attempt is not counted. A heartbeat still on its way after it answers
   * superseded, since the claim token is gone, so it cannot hide the job again.
   */
  private release(): void {
    const keys = this.claim;
    if (!keys) return;
    this.claim = null;
    void this.handBack(keys);
  }

  /**
   * Hands a claim back. The job is visible again once this lands, so the queue looks for work
   * then (a claim made before it lands finds the job held and goes idle).
   */
  private handBack(keys: {
    protocol_version: number;
    job_id: string;
    claim_token: string;
  }): Promise<void> {
    const p: Promise<void> = this.deps
      .rpc('polish_fail_mine', { ...keys, release: true })
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.releasing.delete(p);
        if (this.started) this.kick();
      });
    this.releasing.add(p);
    return p;
  }

  /**
   * Waits until the claims handed back have landed, and a claim still on its way has answered
   * and been handed back (Sign Out waits before it lets go of the session, phase-7 review #6).
   */
  async settled(): Promise<void> {
    while (this.releasing.size || this.claiming) {
      const claiming = this.claiming;
      await Promise.all([...this.releasing, claiming]);
      // The loop clears its claim once it has seen the answer; never wait on one twice.
      if (this.claiming === claiming) this.claiming = null;
    }
  }

  /** settled(), for at most RELEASE_WAIT_MS. */
  private async landed(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.settled(),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, RELEASE_WAIT_MS))),
    ]);
    clearTimeout(timer);
    // Still on its way: the queue goes on without it.
    this.releasing.clear();
  }

  /** Rows arrived, the tab became visible, the browser came online: look for work. */
  kick(): void {
    if (this.running) {
      this.again = true;
      // Work queued meanwhile shows in the count now, not after the job in hand.
      void this.recount();
      return;
    }
    this.running = this.loop()
      .catch(() => undefined)
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Waits until the queue has nothing it can do now (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Why the queue may not start a job now, or null when it may. */
  private blocked(): 'offline' | 'hidden' | 'battery' | 'off' | 'stopped' | 'not_started' | null {
    if (!this.started) return 'not_started';
    if (this.stopped) return 'stopped';
    if (!this.deps.enabled()) return 'off';
    if (!this.deps.online()) return 'offline';
    if (!this.deps.visible()) return 'hidden';
    if (this.deps.lowPower?.()) return 'battery';
    return null;
  }

  private wake(ms: number): void {
    if (!this.started) return;
    this.cancelTimer?.();
    const schedule =
      this.deps.schedule ??
      ((fn: () => void, delay: number) => {
        const t = setTimeout(fn, delay);
        return () => clearTimeout(t);
      });
    this.cancelTimer = schedule(
      () => {
        this.cancelTimer = null;
        this.kick();
      },
      Math.max(1000, ms),
    );
  }

  private pause(): void {
    this.failures++;
    this.pausedUntil = this.deps.now() + backoff(this.failures);
    this.pauseReason = null;
  }

  /**
   * The service said when it takes calls again (the daily cap, busy, no key): the queue pauses
   * until then, at least its own backoff. Not counted as a failure of the queue's own.
   */
  private pauseUntil(at: number | undefined, reason: 'limit' | 'service' | null): void {
    const now = this.deps.now();
    this.pausedUntil = Math.max(at ?? 0, now + BACKOFF_BASE_MS);
    this.pauseReason = reason;
  }

  /**
   * Product and auction covers the server is waiting to have cut out (polish_state pending):
   * `pending` all of them, `left` those this tab has not finished (the pill's count).
   */
  private async waitingCount(): Promise<{ pending: number; left: number }> {
    const { store } = this.deps.account;
    // What this count may drop: the entries as they are now. A job that finishes while it reads
    // sets a new entry, which this count never saw and keeps.
    const seen = new Map(this.finished);
    const rows = await store.db.rows
      .where('entity')
      .equals('product_details')
      .filter((r) => live(r.data) && r.data.polish_state === 'pending')
      .toArray();
    let pending = 0;
    let left = 0;
    const still = new Set<string>();
    for (const r of rows) {
      const item = await store.row('items', r.id);
      if (!live(item)) continue;
      pending++;
      const entry = this.finished.get(r.id);
      if (entry !== undefined && entry.mark === inputMark(r.data, item)) still.add(r.id);
      else left++;
    }
    // The pull brought them (or they changed): they count as waiting again only when pending.
    for (const [id, entry] of seen) {
      if (!still.has(id) && this.finished.get(id) === entry) this.finished.delete(id);
    }
    return { pending, left };
  }

  /** The input an item's cut-out is made from, as this browser has it. */
  private async markOf(itemId: string): Promise<string | null> {
    const { store } = this.deps.account;
    const details = await store.row('product_details', itemId);
    const item = await store.row('items', itemId);
    return live(details) && live(item) ? inputMark(details, item) : null;
  }

  /** Counts what waits again while a job runs, so work queued meanwhile shows now. */
  private async recount(): Promise<void> {
    const gen = this.generation;
    const counts = this.counts;
    let left: number;
    try {
      ({ left } = await this.waitingCount());
    } catch {
      return;
    }
    // A job that finished meanwhile counted itself, and a count of the loop begun meanwhile is
    // newer: this count is older than both.
    if (gen !== this.generation || this.counts !== counts) return;
    if (this.state.phase !== 'running' && this.state.phase !== 'loading') return;
    this.set({ total: this.state.done + left });
  }

  private yieldToIdle(): Promise<void> {
    const idle =
      this.deps.idle ??
      ((fn: () => void) =>
        typeof requestIdleCallback === 'function'
          ? requestIdleCallback(() => fn(), { timeout: 2000 })
          : setTimeout(fn, 50));
    return new Promise((resolve) => idle(() => resolve()));
  }

  private async loop(): Promise<void> {
    for (;;) {
      const gen = this.generation;
      const why = this.blocked();
      if (why) {
        if (why === 'off') this.set({ phase: why, itemId: null });
        else if (why === 'offline' || why === 'hidden' || why === 'battery') {
          this.set({ phase: 'waiting', reason: why, itemId: null });
        }
        return;
      }
      const now = this.deps.now();
      if (now < this.pausedUntil) {
        this.set({ phase: 'paused', reason: this.pauseReason, itemId: null });
        return this.wake(this.pausedUntil - now);
      }
      let waiting: { pending: number; left: number };
      this.counts++;
      try {
        waiting = await this.waitingCount();
      } catch {
        this.pause();
        continue;
      }
      if (gen !== this.generation) continue;
      if (!waiting.pending) {
        this.idleNow(0);
        return;
      }
      this.set({ total: this.state.done + waiting.left, reason: null });
      if (!this.engine) {
        this.set({ phase: 'loading' });
        try {
          this.engine = await this.deps.runner.prepare();
        } catch (e) {
          if (gen !== this.generation) continue;
          this.pause();
          if (e instanceof CutoutError && !e.retryable) {
            // The worker cannot start here: nothing to retry soon.
            this.pausedUntil = this.deps.now() + BACKOFF_MAX_MS;
          }
          continue;
        }
        if (gen !== this.generation) continue;
        this.set({ engine: this.engine });
      }
      await this.yieldToIdle();
      if (gen !== this.generation || this.blocked()) continue;
      if (this.releasing.size) {
        // A job handed back is still held until its release lands: claim after that (a release
        // that never answers holds the queue no longer than RELEASE_WAIT_MS).
        await this.landed();
        continue;
      }
      let claim: Record<string, unknown>;
      const asking = this.deps.rpc('polish_claim_mine', {
        protocol_version: PROTOCOL_VERSION,
        vt_seconds: LEASE_SECONDS,
      });
      // settled() resumes after this loop has seen the answer (one tick later at least), so a
      // claim of an older generation is in `releasing` by then.
      const claiming = asking.then(
        () => undefined,
        () => undefined,
      );
      this.claiming = claiming;
      try {
        claim = await asking;
      } catch {
        if (this.claiming === claiming) this.claiming = null;
        // A failure that answers an older generation's claim pauses nothing (as in work()).
        if (gen === this.generation) this.pause();
        continue;
      }
      if (this.claiming === claiming) this.claiming = null;
      if (claim.upgrade_required === true || claim.status === 'account_deleted') {
        this.stopped = true;
        this.set({ phase: 'stopped', itemId: null });
        return;
      }
      if (claim.status !== 'claimed' || !claim.job) {
        // Everything waiting is held elsewhere or in its backoff: look again when rows change.
        if (gen === this.generation) this.idleNow(waiting.left);
        return;
      }
      if (gen !== this.generation) {
        // A stop() or reset() came while the claim was on its way: release() had nothing to hand
        // back then, so this claim goes back now (its attempt is not counted, the job is visible
        // once it lands) and nothing of the older generation runs. The next claim waits for it.
        // Not awaited (phase-8 R1): a hand-back that never answers would hold this loop, and
        // with it every cut-out, until a reload. The next pass waits for it through landed(),
        // for at most RELEASE_WAIT_MS; settled() (Sign Out) sees it in `releasing`.
        const j = claim.job as Job;
        void this.handBack({
          protocol_version: PROTOCOL_VERSION,
          job_id: j.job_id,
          claim_token: j.claim_token,
        });
        continue;
      }
      const ok = await this.work(claim.job as Job, gen, storedCutout(claim.cutout));
      if (ok) this.failures = 0;
    }
  }

  /** Nothing to do now: the count starts again with the next work (QA #3). */
  private idleNow(left: number): void {
    this.set({ phase: 'idle', itemId: null, done: 0, total: left });
  }

  /** One job. False when the service or the runtime failed (the queue paused). */
  private async work(job: Job, gen: number, cutout: StoredCutout | null): Promise<boolean> {
    const { deps } = this;
    this.active++;
    this.peak = Math.max(this.peak, this.active);
    if (gen === this.generation) this.set({ phase: 'running', itemId: job.item_id });
    let lost = false;
    const keys = {
      protocol_version: PROTOCOL_VERSION,
      job_id: job.job_id,
      claim_token: job.claim_token,
    };
    this.claim = keys;
    // The input this job was claimed for, as this browser has it now: a change made while it runs
    // (a new padding) is a new job, which then counts as waiting (phase-7 QA #3).
    const mark = this.markOf(job.item_id).catch(() => null);
    /** The job's last write is on its way: nothing to hand back after this. */
    const settle = () => {
      if (this.claim === keys) this.claim = null;
    };
    const beat = setInterval(() => {
      // A claim stop() or reset() handed back is not renewed (its token is gone anyway).
      if (this.claim !== keys) return;
      void deps
        .rpc('polish_heartbeat_mine', { ...keys, vt_seconds: LEASE_SECONDS })
        .then((r) => {
          if (r.status === 'superseded' || r.status === 'cancelled' || r.status === 'invalid')
            lost = true;
        })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    const current = () => !lost && gen === this.generation;
    const fail = async (error: string, retryable: boolean) => {
      if (!current()) return;
      settle();
      await deps.rpc('polish_fail_mine', { ...keys, error, retryable }).catch(() => undefined);
    };
    try {
      const cover = job.inputs?.assets?.[0];
      if (!cover?.bucket || !cover.path || !cover.sha256) {
        await fail(NO_INPUT_MESSAGE, false);
        return true;
      }
      if ((cover.bytes ?? 0) > MAX_SOURCE_BYTES) {
        await fail(TOO_LARGE_MESSAGE, false);
        return true;
      }
      let source: Blob;
      try {
        source = await deps.download(cover as CoverInput);
      } catch {
        await fail(DOWNLOAD_MESSAGE, true);
        if (gen !== this.generation) return true;
        this.pause();
        return false;
      }
      if (!current()) return true;
      // The stored cut-out of this cover and Re-run count: its alpha is the mask. One that cannot
      // be downloaded (gone from Storage) only means the service is asked again.
      let stored: Blob | undefined;
      if (cutout) {
        stored = await deps
          .download({
            bucket: cutout.bucket,
            path: cutout.storage_path,
            sha256: cutout.sha256,
            bytes: 0,
          })
          .catch(() => undefined);
        if (!current()) return true;
      }
      // The service's own error, with its retry time (the worker passes only the code on).
      let asked: CutoutError | null = null;
      const ctx: RunContext = {
        segment: async (jpeg) => {
          try {
            return await deps.segment(keys, jpeg);
          } catch (e) {
            asked =
              e instanceof CutoutError
                ? e
                : new CutoutError(
                    'service_failed',
                    `${SERVICE_MESSAGE} ${String(e)}`.slice(0, 300),
                    true,
                  );
            throw asked;
          }
        },
      };
      if (stored) ctx.stored = stored;
      let result: RunnerResult;
      try {
        result = await deps.runner.run(source, job.params ?? {}, ctx);
      } catch (e) {
        // A stop() or reset() ended it: that generation's queue is gone, and the new one owes
        // this failure nothing (no dispose, no pause).
        if (gen !== this.generation) return true;
        let err =
          e instanceof CutoutError ? e : new CutoutError('inference_failed', String(e), true);
        const service = asked as CutoutError | null;
        if (service && service.code === err.code) err = service;
        if (err.code === 'superseded') {
          // Another claim holds the job (or it was cancelled): nothing of ours to write or hand back.
          lost = true;
          settle();
          return true;
        }
        if (err.code === 'daily_cap' || err.code === 'busy' || err.code === 'service_unavailable') {
          // Not the job's fault: the claim goes back with its attempt, and the queue waits until
          // the service takes calls again.
          this.release();
          this.pauseUntil(
            err.retryAt,
            err.code === 'daily_cap'
              ? 'limit'
              : err.code === 'service_unavailable'
                ? 'service'
                : null,
          );
          return false;
        }
        if (err.code === 'crashed') return this.crashedOn(job.job_id, err, fail);
        if (err.code === 'model_load') {
          // No worker to run it (it died between two jobs): not the job's fault, so the claim
          // goes back with its attempt, and the model loads again after a pause.
          this.release();
          deps.runner.dispose();
          this.engine = null;
          this.set({ engine: null });
          this.pause();
          return false;
        }
        await fail(err.message, err.retryable);
        if (gen !== this.generation) return true;
        if (err.code === 'service_failed') {
          // The job's own backoff takes it again later; the queue pauses so an outage does not
          // use up an attempt of every job waiting.
          this.pause();
          return false;
        }
        if (err.code === 'inference_failed') {
          // The runtime broke (a lost GPU, a run that took too long): start it again later.
          deps.runner.dispose();
          this.engine = null;
          this.set({ engine: null });
          this.pause();
          return false;
        }
        return true;
      }
      this.crashes = 0;
      if (!current()) return true;
      const sha256 = await deps.sha256(result.blob);
      const rawSha = result.raw ? await deps.sha256(result.raw.blob) : null;
      try {
        // The cut-out first: it is the card image's source (the server writes it first too).
        if (result.raw) await deps.upload(`${deps.account.userId}/${rawSha!}`, result.raw.blob);
        await deps.upload(`${deps.account.userId}/${sha256}`, result.blob);
      } catch {
        await fail(UPLOAD_MESSAGE, true);
        if (gen !== this.generation) return true;
        this.pause();
        return false;
      }
      if (!current()) return true;
      let done: Record<string, unknown>;
      settle();
      const asset: Record<string, unknown> = {
        id: uuid7(),
        sha256,
        bytes: result.blob.size,
        mime: result.mime,
        width: result.width,
        height: result.height,
      };
      const body: Record<string, unknown> = { ...keys, input_key: job.input_key, asset };
      if (result.raw) {
        body.cutout = {
          id: uuid7(),
          sha256: rawSha,
          bytes: result.raw.blob.size,
          mime: result.raw.mime,
          width: result.raw.width,
          height: result.raw.height,
        };
      } else if (stored && cutout) {
        // Composed from the stored cut-out: the server checks it is the one it handed out.
        asset.source_cutout_id = cutout.id;
      }
      try {
        done = await deps.rpc('polish_complete_mine', body);
      } catch {
        if (gen !== this.generation) return true;
        this.pause();
        return false;
      }
      if (done.status === 'done') {
        const claimed = await mark;
        if (claimed !== null) this.finished.set(job.item_id, { mark: claimed });
        this.counts++;
        // Done and no longer in hand at once, so the count never reads one past it.
        if (gen === this.generation) this.set({ done: this.state.done + 1, itemId: null });
        deps.synced?.();
      } else if (done.status === 'invalid') {
        await fail(UPLOAD_MESSAGE, true);
      }
      return true;
    } finally {
      settle();
      clearInterval(beat);
      this.active--;
      if (gen === this.generation) this.set({ itemId: null });
    }
  }

  /**
   * The worker died while it cut out this job's picture. The first time, the job fails as passing
   * (back to the server's backoff); a job that crashed the worker before fails for good. The next
   * job loads the model in a new worker; crashes in a row pause the queue with its backoff.
   */
  private async crashedOn(
    jobId: string,
    err: CutoutError,
    fail: (error: string, retryable: boolean) => Promise<void>,
  ): Promise<boolean> {
    const again = this.crashed.includes(jobId);
    if (!again) {
      this.crashed.push(jobId);
      if (this.crashed.length > CRASHED_KEEP) this.crashed.shift();
    }
    await fail(err.message, !again);
    this.engine = null;
    this.set({ engine: null });
    this.crashes++;
    if (this.crashes < 2) return true;
    this.pause();
    return false;
  }
}

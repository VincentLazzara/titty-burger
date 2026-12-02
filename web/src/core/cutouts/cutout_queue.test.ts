// vitest:cutout_queue (WP-10.18, ADR-0014 §4; WP-10.63, ADR-0021 §2): the web library's cut-out
// queue. It claims the account's own polish jobs one at a time, downloads the cover, cuts it out in
// the worker (whose mask comes from the cutout function under the job's claim), uploads the raw
// cut-out and the card image to derived/{uid}/{sha256} and completes the job with both; a stored
// cut-out the claim hands out gives the mask with no call. Only while the setting is on, the tab is
// visible and online and the battery is not low; the worker starts on the first need only; a
// failure of the item fails the job (for good when it is the mask guard), a failure of the service
// or runtime pauses the queue with a backoff, and the service's daily cap, busy or missing key hand
// the claim back.
import type { Account } from '@saver/extension/sync/engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { offlineAccount, seed } from '../../test/account';
import {
  CutoutQueue,
  HEARTBEAT_MS,
  LEASE_SECONDS,
  PROTOCOL_VERSION,
  RELEASE_WAIT_MS,
  RpcError,
  type CutoutQueueDeps,
  type CutoutRunner,
  type RunContext,
  type RunnerResult,
} from './queue';
import { CutoutError, DOWNLOAD_MESSAGE, MASK_MESSAGE, READ_MESSAGE } from './treatment';

const USER = '0192f000-0000-7000-8000-00000000c07e';
const T0 = Date.parse('2026-11-07T12:00:00Z');

function row(id: string, fields: Record<string, unknown>) {
  return {
    id,
    seq: 1,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    deleted_at: null,
    field_versions: {},
    ...fields,
  };
}

const itemId = (n: number) => `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`;

async function products(account: Account, states: string[]) {
  await seed(
    account,
    states.flatMap((s, i) => [
      { entity: 'items', row: row(itemId(i + 1), { type: 'product', title: `P${i + 1}` }) },
      { entity: 'product_details', row: row(itemId(i + 1), { polish_state: s }) },
    ]),
  );
}

interface Rpc {
  name: string;
  body: Record<string, unknown>;
}

function job(n: number) {
  return {
    job_id: `job-${n}`,
    claim_token: `tok-${n}`,
    kind: 'polish',
    item_id: itemId(n),
    input_key: `asset:c${n}:params:x`,
    params: { shadow: 'soft' },
    attempts: 1,
    inputs: {
      assets: [
        {
          bucket: 'originals',
          path: `${USER}/${'c'.repeat(63)}${n}`,
          sha256: 'c'.repeat(64),
          bytes: 10,
        },
      ],
    },
  };
}

class FakeRunner implements CutoutRunner {
  prepared = 0;
  disposed = 0;
  runs = 0;
  active = 0;
  peak = 0;
  prepareError: unknown = null;
  /** The contexts of the runs, in order. */
  readonly contexts: RunContext[] = [];
  next: (blob: Blob, ctx: RunContext) => Promise<RunnerResult> = async () => ({
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
    mime: 'image/webp',
    width: 1024,
    height: 1024,
    area: 0.4,
  });
  async prepare() {
    this.prepared++;
    if (this.prepareError) throw this.prepareError;
    return 'remote';
  }
  async run(blob: Blob, _params: unknown, ctx: RunContext) {
    this.runs++;
    this.active++;
    this.contexts.push(ctx);
    this.peak = Math.max(this.peak, this.active);
    try {
      await new Promise((r) => setTimeout(r, 1));
      return await this.next(blob, ctx);
    } finally {
      this.active--;
    }
  }
  dispose() {
    this.disposed++;
  }
}

let account: Account;
let calls: Rpc[];
let jobs: ReturnType<typeof job>[];
let uploads: string[];
let runner: FakeRunner;
let flags: { enabled: boolean; online: boolean; visible: boolean; lowPower: boolean };
let now: number;
let woken: number[];
let synced: number;
let downloads: number;
let downloadError: unknown;
let rpcError: unknown;
let completeReply: Record<string, unknown>;
let segments: { keys: Record<string, unknown>; jpeg: Blob }[];
let segmentError: unknown;
let claimCutout: unknown;
let downloaded: string[];
let storedError: unknown;

/** The item's stored cut-out, as polish_claim_mine hands it out (migration 0045). */
const STORED = {
  id: '0192f000-0000-7000-8000-0000000c0700',
  bucket: 'derived',
  storage_path: `${USER}/${'b'.repeat(64)}`,
  sha256: 'b'.repeat(64),
  mime: 'image/webp',
  width: 800,
  height: 600,
};

function queue(extra: Partial<CutoutQueueDeps> = {}) {
  return new CutoutQueue({
    account,
    rpc: async (name, body) => {
      calls.push({ name, body });
      if (rpcError) throw rpcError;
      if (name === 'polish_claim_mine') {
        const j = jobs.shift();
        return j
          ? { status: 'claimed', job: j, upgrade_required: false, cutout: claimCutout }
          : { status: 'none', job: null };
      }
      if (name === 'polish_complete_mine') return completeReply;
      if (name === 'polish_fail_mine') return { status: 'failed' };
      return { status: 'ok' };
    },
    download: async (c) => {
      downloads++;
      downloaded.push(c.path);
      if (c.path === STORED.storage_path && storedError) throw storedError;
      if (downloadError) throw downloadError;
      return new Blob([new Uint8Array(10)]);
    },
    upload: async (path) => void uploads.push(path),
    sha256: async (blob) => (blob.type === 'image/png' ? 'a' : 'f').repeat(64),
    segment: async (keys, jpeg) => {
      segments.push({ keys: { ...keys }, jpeg });
      if (segmentError) throw segmentError;
      return new Blob([new Uint8Array([9])], { type: 'image/png' });
    },
    runner,
    enabled: () => flags.enabled,
    online: () => flags.online,
    visible: () => flags.visible,
    lowPower: () => flags.lowPower,
    now: () => now,
    schedule: (_fn, ms) => {
      woken.push(ms);
      return () => undefined;
    },
    idle: (fn) => fn(),
    synced: () => void synced++,
    ...extra,
  });
}

const names = () => calls.map((c) => c.name);

beforeEach(async () => {
  ({ account } = await offlineAccount(USER, T0));
  calls = [];
  jobs = [];
  uploads = [];
  runner = new FakeRunner();
  flags = { enabled: true, online: true, visible: true, lowPower: false };
  now = T0;
  woken = [];
  synced = 0;
  downloads = 0;
  downloadError = null;
  rpcError = null;
  completeReply = { status: 'done', seq: 9 };
  segments = [];
  segmentError = null;
  claimCutout = null;
  downloaded = [];
  storedError = null;
});

/** A runner result made from a fresh mask: it asks the service, and has a raw cut-out. */
const fresh = async (_blob: Blob, ctx: RunContext): Promise<RunnerResult> => {
  await ctx.segment(new Blob(['jpeg'], { type: 'image/jpeg' }));
  return {
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
    mime: 'image/webp',
    width: 1024,
    height: 1024,
    area: 0.4,
    raw: {
      blob: new Blob([new Uint8Array([4, 5, 6, 7])], { type: 'image/png' }),
      mime: 'image/png',
      width: 800,
      height: 600,
    },
  };
};

describe('the cut-out queue', () => {
  it('claims, cuts out, uploads to derived/{uid}/{sha256} and completes with one polished asset', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    const q = queue();
    q.start();
    await q.idle();
    expect(names()).toEqual(['polish_claim_mine', 'polish_complete_mine', 'polish_claim_mine']);
    expect(calls[0].body).toEqual({
      protocol_version: PROTOCOL_VERSION,
      vt_seconds: LEASE_SECONDS,
    });
    expect(uploads).toEqual([`${USER}/${'f'.repeat(64)}`]);
    const done = calls[1].body;
    expect(done).toMatchObject({
      job_id: 'job-1',
      claim_token: 'tok-1',
      input_key: 'asset:c1:params:x',
      asset: { sha256: 'f'.repeat(64), bytes: 3, mime: 'image/webp', width: 1024, height: 1024 },
    });
    expect((done.asset as { id: string }).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(synced).toBe(1);
    // Idle again: the count starts afresh with the next work (QA #3).
    expect(q.status()).toMatchObject({ phase: 'idle', done: 0, engine: 'remote', itemId: null });
  });

  it('runs one cut-out at a time, newest claims first as the server hands them', async () => {
    await products(account, ['pending', 'pending', 'pending']);
    jobs = [job(3), job(2), job(1)];
    const q = queue();
    let most = 0;
    q.subscribe(() => (most = Math.max(most, q.status().done)));
    q.start();
    q.kick();
    q.kick();
    await q.idle();
    expect(runner.runs).toBe(3);
    expect(runner.peak).toBe(1);
    expect(q.peak).toBe(1);
    expect(uploads).toHaveLength(3);
    expect(most).toBe(3);
  });

  it('starts the worker only when a cover waits to be cut out', async () => {
    await products(account, ['ready', 'none', 'failed']);
    const q = queue();
    q.start();
    await q.idle();
    expect(runner.prepared).toBe(0);
    expect(calls).toEqual([]);
    expect(q.status().phase).toBe('idle');
  });

  it('ignores items in Trash', async () => {
    await products(account, ['pending']);
    await seed(account, [
      {
        entity: 'items',
        row: row(itemId(1), { type: 'product', deleted_at: '2026-11-02T00:00:00Z' }),
      },
    ]);
    const q = queue();
    q.start();
    await q.idle();
    expect(runner.prepared).toBe(0);
  });

  it('waits while off, offline, hidden or on a low battery, and runs when kicked after', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    const q = queue();
    flags.enabled = false;
    q.start();
    await q.idle();
    flags.enabled = true;
    for (const [flag, phase, reason] of [
      ['enabled', 'off', null],
      ['online', 'waiting', 'offline'],
      ['visible', 'waiting', 'hidden'],
    ] as const) {
      flags[flag] = false;
      q.kick();
      await q.idle();
      expect(q.status()).toMatchObject({ phase, ...(reason ? { reason } : {}) });
      flags[flag] = true;
    }
    flags.lowPower = true;
    q.kick();
    await q.idle();
    expect(q.status().reason).toBe('battery');
    expect(calls).toEqual([]);
    expect(runner.prepared).toBe(0);
    flags.lowPower = false;
    q.kick();
    await q.idle();
    expect(uploads).toHaveLength(1);
  });

  it('fails the job for good when the item cannot be isolated (the card keeps the original)', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    runner.next = async () => {
      throw new CutoutError('mask_guard', MASK_MESSAGE, false);
    };
    const q = queue();
    q.start();
    await q.idle();
    const fail = calls.find((c) => c.name === 'polish_fail_mine');
    expect(fail?.body).toMatchObject({
      job_id: 'job-1',
      claim_token: 'tok-1',
      error: MASK_MESSAGE,
      retryable: false,
    });
    expect(uploads).toEqual([]);
    expect(names()).not.toContain('polish_complete_mine');
  });

  it('a cover that does not download goes back to the server backoff and pauses the queue', async () => {
    await products(account, ['pending', 'pending']);
    jobs = [job(2), job(1)];
    downloadError = new Error('HTTP 503');
    const q = queue();
    q.start();
    await q.idle();
    const fail = calls.find((c) => c.name === 'polish_fail_mine');
    expect(fail?.body).toMatchObject({ error: DOWNLOAD_MESSAGE, retryable: true });
    expect(downloads).toBe(1); // paused: the second job waits
    expect(q.status().phase).toBe('paused');
    expect(woken.at(-1)).toBe(30_000);
  });

  it('a runtime that breaks fails the job as passing, restarts the worker and backs off', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    runner.next = async () => {
      throw new CutoutError('inference_failed', 'GPU device lost', true);
    };
    const q = queue();
    q.start();
    await q.idle();
    expect(calls.find((c) => c.name === 'polish_fail_mine')?.body).toMatchObject({
      retryable: true,
    });
    expect(runner.disposed).toBe(1);
    expect(q.status()).toMatchObject({ phase: 'paused', engine: null });
  });

  it('a worker that cannot start claims nothing and backs off longer each time', async () => {
    await products(account, ['pending']);
    runner.prepareError = new CutoutError('model_load', 'script error', true);
    const q = queue();
    q.start();
    await q.idle();
    expect(calls).toEqual([]);
    expect(woken.at(-1)).toBe(30_000);
    now += 31_000;
    q.kick();
    await q.idle();
    expect(woken.at(-1)).toBe(60_000);
  });

  it('a worker that can never start here waits the longest', async () => {
    await products(account, ['pending']);
    runner.prepareError = new CutoutError('model_load', 'no module workers', false);
    const q = queue();
    q.start();
    await q.idle();
    expect(woken.at(-1)).toBe(30 * 60_000);
  });

  it('a failing RPC pauses the queue', async () => {
    await products(account, ['pending']);
    rpcError = new RpcError(503, 'busy');
    const q = queue();
    q.start();
    await q.idle();
    expect(q.status().phase).toBe('paused');
    expect(runner.runs).toBe(0);
  });

  it('nothing to claim (held by the server worker, or in its backoff) waits for the next kick', async () => {
    await products(account, ['pending']);
    const q = queue();
    q.start();
    await q.idle();
    expect(names()).toEqual(['polish_claim_mine']);
    expect(q.status()).toMatchObject({ phase: 'idle', total: 1, done: 0 });
  });

  it('stops for good when the server needs a newer client', async () => {
    await products(account, ['pending']);
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        return { upgrade_required: true };
      },
    });
    q.start();
    await q.idle();
    q.kick();
    await q.idle();
    expect(names()).toEqual(['polish_claim_mine']);
    expect(q.status().phase).toBe('stopped');
  });

  it('a superseded completion (the cover changed meanwhile) counts nothing', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    completeReply = { status: 'superseded' };
    const q = queue();
    q.start();
    await q.idle();
    expect(q.status().done).toBe(0);
    expect(synced).toBe(0);
  });

  it('stop() writes nothing more for the job in flight and hands its claim back', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    let release!: () => void;
    const q = queue();
    runner.next = () =>
      new Promise<RunnerResult>((resolve) => {
        release = () =>
          resolve({
            blob: new Blob([new Uint8Array(1)]),
            mime: 'image/png',
            width: 1024,
            height: 1024,
            area: 0.3,
          });
        q.stop();
        release();
      });
    q.start();
    await q.idle();
    expect(uploads).toEqual([]);
    // The claim is not left hidden for the whole lease: a release puts the job back in the queue
    // at once without counting the attempt (0026), so stopping never nears its dead letter.
    expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
    expect(calls[1].body).toEqual({
      protocol_version: PROTOCOL_VERSION,
      job_id: 'job-1',
      claim_token: 'tok-1',
      release: true,
    });
    expect(runner.disposed).toBe(1);
  });

  it('a stop() while the claim is on its way hands that claim back and shows nothing running', async () => {
    // Review #1 (phase 5): the claim came back after stop() and was worked with the old
    // generation; its lease hid the job for 300 s, its attempt counted and the pill kept saying
    // "Cutting out".
    await products(account, ['pending']);
    let answer: (() => void) | null = null;
    const phases: string[] = [];
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine') {
          await new Promise<void>((r) => (answer = r));
          return { status: 'claimed', job: job(1), upgrade_required: false };
        }
        return { status: 'released' };
      },
    });
    q.subscribe(() => phases.push(q.status().phase));
    q.start();
    for (let i = 0; i < 100 && !answer; i++) await new Promise((r) => setTimeout(r, 1));
    q.stop();
    answer!();
    await q.idle();
    expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
    expect(calls[1].body).toEqual({
      protocol_version: PROTOCOL_VERSION,
      job_id: 'job-1',
      claim_token: 'tok-1',
      release: true,
    });
    expect(downloads).toBe(0);
    expect(runner.runs).toBe(0);
    expect(phases).not.toContain('running');
    expect(q.status()).toMatchObject({ phase: 'idle', itemId: null });
  });

  it('settled() after a stop() waits for a claim still on its way and its hand-back (phase-7 review #6)', async () => {
    // Sign Out stops the queue and waits on settled() before the session goes: a claim that
    // answers after stop() must be handed back while the token still holds.
    await products(account, ['pending']);
    let answer: (() => void) | null = null;
    let handedBack = false;
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine') {
          await new Promise<void>((r) => (answer = r));
          return { status: 'claimed', job: job(1), upgrade_required: false };
        }
        await new Promise((r) => setTimeout(r, 5));
        handedBack = true;
        return { status: 'released' };
      },
    });
    q.start();
    for (let i = 0; i < 100 && !answer; i++) await new Promise((r) => setTimeout(r, 1));
    q.stop();
    let done = false;
    const settled = q.settled().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false);
    answer!();
    await settled;
    expect(handedBack).toBe(true);
    expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
  });

  it('a reset() while the claim is on its way hands it back and claims afresh', async () => {
    await products(account, ['pending']);
    let answer: (() => void) | null = null;
    const replies = [job(1), job(1)];
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine') {
          if (!answer) await new Promise<void>((r) => (answer = r));
          const j = replies.shift();
          return j ? { status: 'claimed', job: j, upgrade_required: false } : { status: 'none' };
        }
        if (name === 'polish_complete_mine') return completeReply;
        return { status: 'released' };
      },
    });
    q.start();
    for (let i = 0; i < 100 && !answer; i++) await new Promise((r) => setTimeout(r, 1));
    q.reset();
    answer!();
    await q.idle();
    expect(names().slice(0, 4)).toEqual([
      'polish_claim_mine',
      'polish_fail_mine',
      'polish_claim_mine',
      'polish_complete_mine',
    ]);
    expect(calls[1].body).toMatchObject({ job_id: 'job-1', release: true });
    expect(names().filter((n) => n === 'polish_complete_mine')).toHaveLength(1);
    expect(runner.runs).toBe(1);
    expect(q.status()).toMatchObject({ phase: 'idle', itemId: null, done: 0 });
  });

  it('waits for the handed-back claim to land before it claims again (review #4)', async () => {
    // Phase-6 review #4: the release of a claim that came back after reset() was not awaited. The
    // new generation claimed before it landed, the server said the job was held, the queue went
    // idle, and nothing woke it when the job became visible again.
    await products(account, ['pending']);
    let answer: (() => void) | null = null;
    let land: (() => void) | null = null;
    let held = false;
    let completes = 0;
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine') {
          if (!answer) {
            await new Promise<void>((r) => (answer = r));
            held = true;
            return { status: 'claimed', job: job(1), upgrade_required: false };
          }
          if (held) return { status: 'none', job: null };
          held = true;
          return { status: 'claimed', job: job(1), upgrade_required: false };
        }
        if (name === 'polish_fail_mine' && body.release) {
          await new Promise<void>((r) => (land = r));
          held = false;
          return { status: 'released' };
        }
        if (name === 'polish_complete_mine') {
          completes++;
          return completeReply;
        }
        return { status: 'ok' };
      },
    });
    q.start();
    for (let i = 0; i < 100 && !answer; i++) await new Promise((r) => setTimeout(r, 1));
    q.reset();
    answer!();
    for (let i = 0; i < 100 && !land; i++) await new Promise((r) => setTimeout(r, 1));
    // The release is on its way: no claim goes out before it lands.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 1));
    expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
    land!();
    for (let i = 0; i < 100 && !completes; i++) await new Promise((r) => setTimeout(r, 1));
    await q.idle();
    expect(completes).toBe(1);
    expect(runner.runs).toBe(1);
  });

  it('a hand-back of a late claim that never answers holds the queue no longer than RELEASE_WAIT_MS (phase-8 R1)', async () => {
    // The claim of an older generation was handed back with a bare await: a polish_fail_mine that
    // stalled kept the loop (and `running`) forever, and no cut-out ran again until a reload.
    await products(account, ['pending']);
    let answer: (() => void) | null = null;
    let claims = 0;
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine') {
          claims++;
          if (claims === 1) {
            await new Promise<void>((r) => (answer = r));
            return { status: 'claimed', job: job(1), upgrade_required: false };
          }
          return { status: 'none', job: null };
        }
        // The hand-back never answers.
        if (name === 'polish_fail_mine') return new Promise<Record<string, unknown>>(() => {});
        return { status: 'ok' };
      },
    });
    q.start();
    for (let i = 0; i < 100 && !answer; i++) await new Promise((r) => setTimeout(r, 1));
    // Only the queue's own timers are faked; IndexedDB runs on setImmediate.
    const tick = () => new Promise((r) => setImmediate(r));
    let ended = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      q.reset();
      answer!();
      // The queue waits for the hand-back (landed() sets its timer), then goes on without it.
      for (let i = 0; i < 1000 && !vi.getTimerCount(); i++) await tick();
      await vi.advanceTimersByTimeAsync(RELEASE_WAIT_MS);
      void q.idle().then(() => (ended = true));
      for (let i = 0; i < 1000 && !ended; i++) await tick();
    } finally {
      vi.useRealTimers();
    }
    expect(ended).toBe(true);
    // Handed back once, then the queue looked for work again (as often as it was kicked).
    expect(names().slice(0, 3)).toEqual([
      'polish_claim_mine',
      'polish_fail_mine',
      'polish_claim_mine',
    ]);
    expect(names().filter((n) => n === 'polish_fail_mine')).toHaveLength(1);
    expect(q.status()).toMatchObject({ phase: 'idle', itemId: null });
  });

  it('looks for work again when a claim handed back mid-job lands (review #4)', async () => {
    // reset() mid-job hands the claim back without waiting; a claim made before that lands finds
    // the job held and the queue goes idle. When the release lands the job is visible again, and
    // the queue looks again instead of waiting for an unrelated kick.
    await products(account, ['pending']);
    let land: (() => void) | null = null;
    let held = false;
    let completes = 0;
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine') {
          if (held) return { status: 'none', job: null };
          held = true;
          return { status: 'claimed', job: job(1), upgrade_required: false };
        }
        if (name === 'polish_fail_mine' && body.release) {
          await new Promise<void>((r) => (land = r));
          held = false;
          return { status: 'released' };
        }
        if (name === 'polish_complete_mine') {
          completes++;
          return completeReply;
        }
        return { status: 'ok' };
      },
    });
    let first = true;
    runner.next = async (blob) => {
      if (first) {
        first = false;
        q.reset();
        throw new CutoutError('inference_failed', 'The cut-out stopped.', true);
      }
      return {
        blob: new Blob([blob]),
        mime: 'image/png',
        width: 1024,
        height: 1024,
        area: 0.3,
      };
    };
    q.start();
    for (let i = 0; i < 100 && !land; i++) await new Promise((r) => setTimeout(r, 1));
    // The release takes a while: whatever the queue does meanwhile, it ends with nothing running.
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1));
    expect(completes).toBe(0);
    land!();
    for (let i = 0; i < 200 && !completes; i++) await new Promise((r) => setTimeout(r, 1));
    await q.idle();
    expect(completes).toBe(1);
  });

  it('a claim that fails after a reset() pauses nothing: it was the older generation', async () => {
    await products(account, ['pending']);
    let answer: (() => void) | null = null;
    let first = true;
    const q = queue({
      rpc: async (name, body) => {
        calls.push({ name, body });
        if (name === 'polish_claim_mine' && first) {
          first = false;
          await new Promise<void>((r) => (answer = r));
          throw new RpcError(503, 'busy');
        }
        if (name === 'polish_claim_mine') return { status: 'none' };
        return { status: 'ok' };
      },
    });
    q.start();
    for (let i = 0; i < 100 && !answer; i++) await new Promise((r) => setTimeout(r, 1));
    q.reset();
    answer!();
    await q.idle();
    expect(woken).toEqual([]);
    expect(q.status().phase).toBe('idle');
    // The new generation looked again at once (no backoff).
    expect(names().length).toBeGreaterThanOrEqual(2);
    expect(new Set(names())).toEqual(new Set(['polish_claim_mine']));
  });

  it('turning cut-outs off mid-job hands the claim back once and claims nothing more', async () => {
    await products(account, ['pending', 'pending']);
    jobs = [job(2), job(1)];
    const q = queue();
    runner.next = () =>
      new Promise<RunnerResult>((_, reject) => {
        flags.enabled = false;
        q.reset();
        q.reset();
        reject(new CutoutError('inference_failed', 'The cut-out stopped.', true));
      });
    q.start();
    await q.idle();
    expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
    expect(calls[1].body).toMatchObject({ job_id: 'job-2', release: true });
    expect(q.status().phase).toBe('off');
  });

  it('a heartbeat due after stop() does not hide the handed-back job again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      await products(account, ['pending']);
      jobs = [job(1)];
      let release: (() => void) | null = null;
      const q = queue({
        download: () =>
          new Promise<Blob>((resolve) => {
            release = () => resolve(new Blob([new Uint8Array(10)]));
          }),
      });
      q.start();
      for (let i = 0; i < 100 && !release; i++) await new Promise((r) => setTimeout(r, 1));
      q.stop();
      vi.advanceTimersByTime(HEARTBEAT_MS);
      release!();
      await q.idle();
      expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
      expect(calls[1].body.release).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a job that finished is not handed back by a later stop()', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    const q = queue();
    q.start();
    await q.idle();
    q.stop();
    expect(names()).toEqual(['polish_claim_mine', 'polish_complete_mine', 'polish_claim_mine']);
  });

  const cutout = (blob: Blob): RunnerResult => ({
    blob: new Blob([blob]),
    mime: 'image/png',
    width: 1024,
    height: 1024,
    area: 0.3,
  });
  const crash = () => new CutoutError('crashed', 'The cut-out stopped on this picture.', false);

  it('a worker that crashed on a picture fails that job as passing and starts the model again', async () => {
    await products(account, ['pending', 'pending']);
    jobs = [job(2), job(1)];
    let first = true;
    runner.next = async (blob) => {
      if (first) {
        first = false;
        throw crash();
      }
      return cutout(blob);
    };
    const q = queue();
    q.start();
    await q.idle();
    // The crash may not be the picture's (memory a moment short, an error elsewhere in the
    // worker): the job goes back to the server's backoff, not to its dead letter.
    expect(calls.find((c) => c.name === 'polish_fail_mine')?.body).toMatchObject({
      job_id: 'job-2',
      retryable: true,
    });
    // One crash is not a pause: the next job runs, on a model loaded again.
    expect(runner.prepared).toBe(2);
    expect(uploads).toHaveLength(1);
    expect(woken).toEqual([]);
    expect(q.status().phase).toBe('idle');
  });

  it('a job that crashed the worker before fails for good when it crashes it again', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    runner.next = async () => {
      throw crash();
    };
    const q = queue();
    q.start();
    await q.idle();
    jobs = [job(1)];
    q.kick();
    await q.idle();
    const fails = calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body);
    expect(fails.map((b) => [b.job_id, b.retryable])).toEqual([
      ['job-1', true],
      ['job-1', false],
    ]);
  });

  it('crashes in a row pause the queue, longer each time, so they cannot use up every job', async () => {
    await products(account, ['pending', 'pending', 'pending', 'pending']);
    jobs = [job(4), job(3), job(2), job(1)];
    runner.next = async () => {
      throw crash();
    };
    const q = queue();
    q.start();
    await q.idle();
    // Two different pictures crashed one after the other: not the pictures, the browser.
    expect(calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body)).toEqual([
      expect.objectContaining({ job_id: 'job-4', retryable: true }),
      expect.objectContaining({ job_id: 'job-3', retryable: true }),
    ]);
    expect(q.status().phase).toBe('paused');
    expect(woken.at(-1)).toBe(30_000);
    now += 31_000;
    q.kick();
    await q.idle();
    expect(woken.at(-1)).toBe(60_000);
    expect(jobs.map((j) => j.job_id)).toEqual(['job-1']);
  });

  it('a cut-out that works between two crashes starts the count again', async () => {
    await products(account, ['pending', 'pending', 'pending']);
    jobs = [job(3), job(2), job(1)];
    let n = 0;
    runner.next = async (blob) => {
      n++;
      if (n === 2) return cutout(blob);
      throw crash();
    };
    const q = queue();
    q.start();
    await q.idle();
    expect(uploads).toHaveLength(1);
    expect(woken).toEqual([]);
    expect(runner.runs).toBe(3);
  });

  it('a reset mid-job (another engine) runs the next job at once: the old one pauses nothing', async () => {
    await products(account, ['pending', 'pending']);
    jobs = [job(2), job(1)];
    const q = queue();
    let first = true;
    runner.next = async (blob) => {
      if (first) {
        first = false;
        q.reset();
        throw new CutoutError('inference_failed', 'The cut-out stopped.', true);
      }
      return cutout(blob);
    };
    q.start();
    await q.idle();
    const fails = calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body);
    expect(fails).toEqual([expect.objectContaining({ job_id: 'job-2', release: true })]);
    expect(runner.disposed).toBe(1);
    expect(woken).toEqual([]);
    expect(uploads).toHaveLength(1);
    expect(q.status().phase).toBe('idle');
  });

  it('a stop() mid-job leaves no pause behind for the next start()', async () => {
    await products(account, ['pending', 'pending']);
    jobs = [job(2), job(1)];
    const q = queue();
    let first = true;
    runner.next = async (blob) => {
      if (first) {
        first = false;
        q.stop();
        throw new CutoutError('inference_failed', 'The cut-out stopped.', true);
      }
      return cutout(blob);
    };
    q.start();
    await q.idle();
    expect(uploads).toEqual([]);
    q.start();
    await q.idle();
    expect(woken).toEqual([]);
    expect(uploads).toHaveLength(1);
  });

  it('a worker gone between two jobs hands the claim back, so the job keeps its attempt', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    runner.next = async () => {
      throw new CutoutError('model_load', 'The cut-out model could not be loaded.', true);
    };
    const q = queue();
    q.start();
    await q.idle();
    const fails = calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body);
    expect(fails).toEqual([
      { protocol_version: PROTOCOL_VERSION, job_id: 'job-1', claim_token: 'tok-1', release: true },
    ]);
    expect(runner.disposed).toBe(1);
    expect(q.status()).toMatchObject({ phase: 'paused', engine: null });
  });

  it('a reset while the worker starts lets the next start run', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    let loads = 0;
    let interrupt: ((e: unknown) => void) | null = null;
    const slow: CutoutRunner = {
      prepare: () => {
        loads++;
        if (loads > 1) return Promise.resolve('remote');
        return new Promise<string>((_, reject) => (interrupt = reject));
      },
      run: (blob) => Promise.resolve(cutout(blob)),
      dispose: () => {
        // The runner ends a load it was doing (WorkerRunner.dispose).
        interrupt?.(new CutoutError('model_load', 'The cut-out stopped.', true));
        interrupt = null;
      },
    };
    const q = queue({ runner: slow });
    q.start();
    for (let i = 0; i < 100 && !interrupt; i++) await new Promise((r) => setTimeout(r, 1));
    expect(q.status().phase).toBe('loading');
    q.reset();
    await q.idle();
    expect(loads).toBe(2);
    expect(uploads).toHaveLength(1);
    expect(woken).toEqual([]);
  });

  /** "Cutting out <current> of <total>" as the pill shows it (CutoutStatus.tsx cutoutLine). */
  function pill(q: CutoutQueue): string[] {
    const lines: string[] = [];
    q.subscribe(() => {
      const st = q.status();
      if (st.phase !== 'running') return;
      const current = Math.max(1, st.itemId ? st.done + 1 : st.done);
      const line = `${current} of ${Math.max(st.total, current)}`;
      if (lines[lines.length - 1] !== line) lines.push(line);
    });
    return lines;
  }

  it('a batch of 14 reads 1 of 14 to 14 of 14 while the sync lags (QA #3)', async () => {
    // The finished items stay pending in this browser until the pull brings them ready: they are
    // done, not waiting.
    await products(account, Array<string>(14).fill('pending'));
    jobs = Array.from({ length: 14 }, (_, i) => job(i + 1));
    const q = queue();
    const lines = pill(q);
    q.start();
    await q.idle();
    expect(lines).toEqual(Array.from({ length: 14 }, (_, i) => `${i + 1} of 14`));
  });

  it('counts afresh when the queue goes idle: a later batch is not added to the last (QA #3)', async () => {
    await products(account, ['pending', 'pending', 'pending']);
    jobs = [job(1), job(2), job(3)];
    const q = queue();
    q.start();
    await q.idle();
    expect(q.status()).toMatchObject({ phase: 'idle', done: 0, total: 0 });
    // The pull brought them ready; two more are queued.
    await seed(account, [
      ...[1, 2, 3].map((n) => ({
        entity: 'product_details',
        row: row(itemId(n), { polish_state: 'ready' }),
      })),
      ...[4, 5].flatMap((n) => [
        { entity: 'items', row: row(itemId(n), { type: 'product', title: `P${n}` }) },
        { entity: 'product_details', row: row(itemId(n), { polish_state: 'pending' }) },
      ]),
    ]);
    jobs = [job(4), job(5)];
    const lines = pill(q);
    q.kick();
    await q.idle();
    expect(lines).toEqual(['1 of 2', '2 of 2']);
  });

  it('counts work queued while a cut-out runs at once, not after it (QA #3)', async () => {
    await products(account, ['pending']);
    jobs = [job(1), job(2), job(3)];
    let finish: (() => void) | null = null;
    const q = queue();
    runner.next = (blob) =>
      new Promise<RunnerResult>((resolve) => {
        finish = () =>
          resolve({ blob: new Blob([blob]), mime: 'image/png', width: 8, height: 8, area: 0.3 });
      });
    q.start();
    for (let i = 0; i < 100 && !finish; i++) await new Promise((r) => setTimeout(r, 1));
    expect(q.status()).toMatchObject({ phase: 'running', done: 0, total: 1 });
    await seed(
      account,
      [2, 3].flatMap((n) => [
        { entity: 'items', row: row(itemId(n), { type: 'product', title: `P${n}` }) },
        { entity: 'product_details', row: row(itemId(n), { polish_state: 'pending' }) },
      ]),
    );
    q.kick();
    for (let i = 0; i < 100 && q.status().total !== 3; i++) {
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(q.status()).toMatchObject({ phase: 'running', done: 0, total: 3 });
    runner.next = async (blob) => ({
      blob: new Blob([blob]),
      mime: 'image/png',
      width: 8,
      height: 8,
      area: 0.3,
    });
    finish!();
    await q.idle();
    expect(runner.runs).toBe(3);
  });

  /** A runner whose cut-outs wait for `go()`, one at a time. */
  function heldRunner() {
    const waiting: (() => void)[] = [];
    runner.next = (blob) =>
      new Promise<RunnerResult>((resolve) => {
        waiting.push(() =>
          resolve({ blob: new Blob([blob]), mime: 'image/png', width: 8, height: 8, area: 0.3 }),
        );
      });
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 1));
    };
    return {
      held: () => waiting.length,
      go: () => waiting.shift()!(),
      until,
    };
  }

  it('a job that finishes while the count is read still counts as done (phase-7 QA #3)', async () => {
    // The count read for kick() scanned item 1 before its job finished, then dropped it from the
    // finished items when its scan ended: item 1 then counted as waiting again ("2 of 3").
    await products(account, ['pending', 'pending']);
    jobs = [job(1), job(2)];
    const r = heldRunner();
    const q = queue();
    const totals: number[] = [];
    q.subscribe(() => totals.push(q.status().total));
    q.start();
    await r.until(() => r.held() === 1);
    // The next read of an item row (the second of kick()'s count) waits until let go.
    const row = account.store.row.bind(account.store);
    let reads = 0;
    let hold: (() => void) | null = null;
    let gate = true;
    account.store.row = (async (entity: string, id: string) => {
      if (gate && entity === 'items' && ++reads === 2) {
        gate = false;
        await new Promise<void>((resolve) => (hold = resolve));
      }
      return row(entity, id);
    }) as typeof account.store.row;
    q.kick();
    await r.until(() => hold !== null);
    r.go(); // job 1 finishes while the count is read
    await r.until(() => r.held() === 1); // job 2 runs
    hold!();
    await new Promise((res) => setTimeout(res, 5));
    r.go();
    await q.idle();
    expect(Math.max(...totals)).toBe(2);
    expect(q.status()).toMatchObject({ phase: 'idle', done: 0, total: 0 });
  });

  it('a count read before the queue went idle is not shown in the next run (phase-8 V1)', async () => {
    // kick()'s count read item 1 before its job finished; the queue then went idle and started
    // again with done at 0, so the old count (item 1 still waiting) passed the done check and the
    // pill read "1 of 2" with one cut-out left.
    await products(account, ['pending', 'pending']);
    jobs = [job(1)];
    const r = heldRunner();
    const q = queue();
    q.start();
    await r.until(() => r.held() === 1);
    const row = account.store.row.bind(account.store);
    let reads = 0;
    let hold: (() => void) | null = null;
    let gate = true;
    account.store.row = (async (entity: string, id: string) => {
      if (gate && entity === 'items' && ++reads === 2) {
        gate = false;
        await new Promise<void>((resolve) => (hold = resolve));
      }
      return row(entity, id);
    }) as typeof account.store.row;
    q.kick();
    await r.until(() => hold !== null);
    r.go(); // job 1 finishes while the count is read; nothing more to claim: idle
    await q.idle();
    expect(q.status()).toMatchObject({ phase: 'idle', done: 0, total: 1 });
    jobs = [job(2)];
    const lines = pill(q);
    q.kick();
    await r.until(() => r.held() === 1);
    hold!();
    await new Promise((res) => setTimeout(res, 5));
    r.go();
    await q.idle();
    expect(lines).toEqual(['1 of 1']);
  });

  it('an item changed while its cut-out ran counts as waiting again (phase-7 QA #3)', async () => {
    // The padding changed mid-job: the server queues a new job for it. The finished mark is the
    // input the job was claimed for, not the newer one, so the new job is counted.
    await products(account, ['pending']);
    jobs = [job(1), { ...job(1), job_id: 'job-1b', claim_token: 'tok-1b' }];
    const r = heldRunner();
    const q = queue();
    const lines = pill(q);
    q.start();
    await r.until(() => r.held() === 1);
    await seed(account, [
      {
        entity: 'product_details',
        row: row(itemId(1), { polish_state: 'pending', polish_params: { padding_pct: 20 } }),
      },
    ]);
    r.go();
    await r.until(() => r.held() === 1);
    // One done, and the new job waits: 2 in all, before the second one is claimed.
    expect(q.status()).toMatchObject({ phase: 'running', done: 1, total: 2 });
    r.go();
    await q.idle();
    expect(lines).toEqual(['1 of 1', '1 of 2', '2 of 2']);
  });
});

describe('the hosted cut-out (WP-10.63, ADR-0021 §2)', () => {
  const keys = { protocol_version: PROTOCOL_VERSION, job_id: 'job-1', claim_token: 'tok-1' };

  async function one(error?: unknown) {
    await products(account, ['pending', 'pending']);
    jobs = [job(1), job(2)];
    runner.next = fresh;
    segmentError = error ?? null;
    const q = queue();
    q.start();
    await q.idle();
    return q;
  }

  it('asks the cutout function under the claim, uploads the raw cut-out first and completes with both', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    runner.next = fresh;
    const q = queue();
    q.start();
    await q.idle();
    expect(segments).toHaveLength(1);
    expect(segments[0].keys).toEqual(keys);
    expect(uploads).toEqual([`${USER}/${'a'.repeat(64)}`, `${USER}/${'f'.repeat(64)}`]);
    const done = calls.find((c) => c.name === 'polish_complete_mine')!.body;
    expect(done.cutout).toMatchObject({
      sha256: 'a'.repeat(64),
      bytes: 4,
      mime: 'image/png',
      width: 800,
      height: 600,
    });
    const ids = [(done.cutout as { id: string }).id, (done.asset as { id: string }).id];
    expect(new Set(ids).size).toBe(2);
    // The server sets the sources from the job row; the payload never names them.
    expect(done.asset).not.toHaveProperty('source_cutout_id');
    expect(done.asset).not.toHaveProperty('source_asset_id');
  });

  it("composes from the claim's stored cut-out without calling the function", async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    claimCutout = STORED;
    const q = queue();
    q.start();
    await q.idle();
    expect(downloaded).toContain(STORED.storage_path);
    expect(runner.contexts[0].stored).toBeInstanceOf(Blob);
    expect(segments).toEqual([]);
    const done = calls.find((c) => c.name === 'polish_complete_mine')!.body;
    expect(done).not.toHaveProperty('cutout');
    expect(done.asset).toMatchObject({ source_cutout_id: STORED.id });
    expect(uploads).toEqual([`${USER}/${'f'.repeat(64)}`]);
  });

  it('a stored cut-out that does not download is passed over: the function is asked', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    claimCutout = STORED;
    storedError = new Error('HTTP 404');
    runner.next = fresh;
    const q = queue();
    q.start();
    await q.idle();
    expect(runner.contexts[0].stored).toBeUndefined();
    expect(segments).toHaveLength(1);
    const done = calls.find((c) => c.name === 'polish_complete_mine')!.body;
    expect(done.cutout).toBeDefined();
    expect(done.asset).not.toHaveProperty('source_cutout_id');
  });

  for (const late of ['answers', 'fails'] as const) {
    it(`a stop() while the function call is on its way hands the claim back; a call that ${late} later writes nothing`, async () => {
      // The tab lets go mid-call (ADR-0021 §2): the claim goes back at once, never as a failure,
      // and whatever the function answers afterwards (a mask, or the released claim's error) is
      // the older generation's.
      await products(account, ['pending']);
      jobs = [job(1)];
      let answer!: () => void;
      let asked!: () => void;
      const asking = new Promise<void>((r) => (asked = r));
      const q = queue({
        segment: (k, jpeg) => {
          segments.push({ keys: { ...k }, jpeg });
          asked();
          return new Promise<Blob>((resolve, reject) => {
            answer = () =>
              late === 'answers'
                ? resolve(new Blob([new Uint8Array([9])], { type: 'image/png' }))
                : reject(new CutoutError('superseded', 'gone', false));
          });
        },
      });
      runner.next = fresh;
      q.start();
      await asking;
      q.stop();
      answer();
      await q.idle();
      expect(names()).toEqual(['polish_claim_mine', 'polish_fail_mine']);
      expect(calls[1].body).toEqual({ ...keys, release: true });
      expect(uploads).toEqual([]);
    });
  }

  it('superseded: the job is no longer ours, so nothing is written or handed back', async () => {
    await products(account, ['pending']);
    jobs = [job(1)];
    runner.next = fresh;
    segmentError = new CutoutError('superseded', 'gone', false);
    const q = queue();
    q.start();
    await q.idle();
    expect(names()).toEqual(['polish_claim_mine', 'polish_claim_mine']);
    expect(uploads).toEqual([]);
  });

  it("today's cap hands the claim back (attempt kept) and pauses until the cap's time", async () => {
    const retryAt = T0 + 5 * 3600_000;
    const q = await one(new CutoutError('daily_cap', 'used up', true, retryAt));
    const handed = calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body);
    expect(handed).toEqual([{ ...keys, release: true }]);
    expect(segments).toHaveLength(1); // the second job waits
    expect(q.status()).toMatchObject({ phase: 'paused', reason: 'limit' });
    expect(woken.at(-1)).toBe(retryAt - T0);
  });

  it('a missing or refused key hands the claim back and pauses, saying the service is not available', async () => {
    const q = await one(new CutoutError('service_unavailable', 'no key', true, T0 + 30 * 60_000));
    expect(calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body)).toEqual([
      { ...keys, release: true },
    ]);
    expect(q.status()).toMatchObject({ phase: 'paused', reason: 'service' });
    expect(woken.at(-1)).toBe(30 * 60_000);
  });

  it('a busy service hands the claim back and waits as long as it says', async () => {
    const q = await one(new CutoutError('busy', 'busy', true, T0 + 45_000));
    expect(calls.filter((c) => c.name === 'polish_fail_mine').map((c) => c.body)).toEqual([
      { ...keys, release: true },
    ]);
    expect(q.status()).toMatchObject({ phase: 'paused', reason: null });
    expect(woken.at(-1)).toBe(45_000);
  });

  it('an unreadable picture fails for good (the card keeps the original), and the queue goes on', async () => {
    await products(account, ['pending', 'pending']);
    jobs = [job(1), job(2)];
    let n = 0;
    runner.next = async (blob, ctx) => {
      if (n++ === 0) throw new CutoutError('decode_failed', READ_MESSAGE, false);
      return fresh(blob, ctx);
    };
    const q = queue();
    q.start();
    await q.idle();
    expect(calls.find((c) => c.name === 'polish_fail_mine')?.body).toMatchObject({
      ...keys,
      error: READ_MESSAGE,
      retryable: false,
    });
    expect(names().filter((x) => x === 'polish_complete_mine')).toHaveLength(1);
  });

  it('a passing failure of the service fails the job as passing and pauses the queue', async () => {
    const q = await one(
      new CutoutError('service_failed', 'The cut-out service failed. (timeout)', true),
    );
    expect(calls.find((c) => c.name === 'polish_fail_mine')?.body).toMatchObject({
      ...keys,
      retryable: true,
    });
    expect(segments).toHaveLength(1);
    expect(q.status().phase).toBe('paused');
    expect(woken.at(-1)).toBe(30_000);
  });
});

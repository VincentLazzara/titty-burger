// vitest:cutout_rpc (WP-10.18, phase-8 R1): the cut-out queue's requests in a signed-in tab
// (data/cutouts.ts browserCutoutQueue) end after a time limit. A request that never answers (a
// stalled polish_fail_mine, an upload that hangs) fails like any network error, so the queue goes
// on (a hand-back is let go, a claim pauses the queue) instead of waiting until a reload. The
// hosted cut-out (WP-10.63, ADR-0021 §2) posts the working image's JPEG as a data URI with the job's
// claim to the `cutout` Edge Function, with the session, under its own limit of 100 s.
import type { Account } from '@saver/extension/sync/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CUTOUT_TIMEOUT_MS,
  RPC_TIMEOUT_MS,
  UPLOAD_TIMEOUT_MS,
  browserCutoutQueue,
  uploadTimeoutMs,
} from '@/data/cutouts';
import { CutoutError } from './treatment';

function signedIn(): Account {
  return {
    userId: 'u1',
    env: { supabaseUrl: 'http://127.0.0.1:54321/', anonKey: 'anon' },
    sessionState: async () => 'valid',
    tokens: { accessToken: async () => 'token' },
    blobs: { download: async () => new Blob() },
    store: {},
  } as unknown as Account;
}

const hooks = {
  settings: () => ({ enabled: true }),
  synced: () => undefined,
};

const KEYS = { protocol_version: 2, job_id: 'job-1', claim_token: 'tok-1' };

/** fetch that answers only by failing when its signal aborts; the signals asked for, by limit. */
function hangingFetch() {
  const limits: number[] = [];
  const real = AbortSignal.timeout.bind(AbortSignal);
  // The limit asked for is recorded; the signal itself fires at once, so the test need not wait.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    limits.push(ms);
    return real(5);
  });
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    urls.push(url);
    return new Promise<Response>((_, reject) => {
      const signal = init.signal;
      signal?.addEventListener('abort', () => reject(signal.reason));
    });
  });
  return { limits, urls };
}

describe('the cut-out queue in a signed-in tab', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('gives up on an RPC that never answers', async () => {
    vi.stubGlobal('location', { origin: 'http://localhost:5173' });
    const { limits, urls } = hangingFetch();
    const q = browserCutoutQueue(signedIn(), hooks);
    await expect(
      q.deps.rpc('polish_fail_mine', { job_id: 'j', claim_token: 't', release: true }),
    ).rejects.toBeDefined();
    expect(urls).toEqual(['http://127.0.0.1:54321/rest/v1/rpc/polish_fail_mine']);
    expect(limits).toEqual([RPC_TIMEOUT_MS]);
  });

  it('gives up on an upload that never answers, with a longer limit', async () => {
    vi.stubGlobal('location', { origin: 'http://localhost:5173' });
    const { limits } = hangingFetch();
    const q = browserCutoutQueue(signedIn(), hooks);
    await expect(q.deps.upload('u1/abc', new Blob([new Uint8Array(3)]))).rejects.toBeDefined();
    expect(limits).toEqual([uploadTimeoutMs(3)]);
    expect(UPLOAD_TIMEOUT_MS).toBeGreaterThan(RPC_TIMEOUT_MS);
  });

  it('gives a large cut-out’s upload time for its size on a slow link (phase-9 integrator)', async () => {
    vi.stubGlobal('location', { origin: 'http://localhost:5173' });
    const { limits } = hangingFetch();
    const q = browserCutoutQueue(signedIn(), hooks);
    const bytes = 16 * 2 ** 20;
    await expect(q.deps.upload('u1/big', new Blob([new Uint8Array(bytes)]))).rejects.toBeDefined();
    // 16 MiB at 0.5 Mbps takes about 268 s: the limit leaves that and the base limit's margin.
    const atHalfMbps = (bytes * 8) / 500_000;
    expect(limits).toHaveLength(1);
    expect(limits[0]).toBeGreaterThanOrEqual(UPLOAD_TIMEOUT_MS + atHalfMbps * 1000);
    expect(limits[0]).toBe(uploadTimeoutMs(bytes));
    // A small result keeps about the base limit.
    expect(uploadTimeoutMs(3)).toBeLessThan(UPLOAD_TIMEOUT_MS + 1000);
  });

  it('posts the JPEG with the claim to the cutout function, and gives up after its own limit', async () => {
    const { limits, urls } = hangingFetch();
    const q = browserCutoutQueue(signedIn(), hooks);
    const e = await q.deps
      .segment(KEYS, new Blob([new Uint8Array([0xff, 0xd8, 0xff])]))
      .catch((x) => x);
    expect(e).toBeInstanceOf(CutoutError);
    expect([(e as CutoutError).code, (e as CutoutError).retryable]).toEqual([
      'service_failed',
      true,
    ]);
    expect(urls).toEqual(['http://127.0.0.1:54321/functions/v1/cutout']);
    expect(limits).toEqual([CUTOUT_TIMEOUT_MS]);
    expect(CUTOUT_TIMEOUT_MS).toBe(100_000);
  });

  it("sends the session and the claim, and maps the function's answer", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    // A time still ahead (a past one falls back to the next UTC midnight).
    const retryAt = new Date(Date.now() + 86_400_000).toISOString();
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Response.json({ error: 'daily_cap', retry_at: retryAt }, { status: 429 });
    });
    const q = browserCutoutQueue(signedIn(), hooks);
    const e = (await q.deps
      .segment(KEYS, new Blob([new Uint8Array([1, 2, 3])]))
      .catch((x) => x)) as CutoutError;
    expect([e.code, e.retryAt]).toEqual(['daily_cap', Date.parse(retryAt)]);
    const headers = seen[0].init.headers as Record<string, string>;
    expect(headers).toMatchObject({
      authorization: 'Bearer token',
      apikey: 'anon',
      'content-type': 'application/json',
    });
    expect(JSON.parse(seen[0].init.body as string)).toEqual({
      ...KEYS,
      image: 'data:image/jpeg;base64,AQID',
    });
  });
});

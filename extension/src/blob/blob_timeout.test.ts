// vitest:blob_timeout (phase 8, WP-10.18 follow-up; phase 9): a download through the BlobStore,
// and the signing request before it, end when the server stops answering. A request that never
// answers fails like a network error, so a caller (the download queue, the web library's cut-out
// queue fetching a cover) goes on instead of waiting until a reload. The download's limit is a
// stall limit (no bytes for DOWNLOAD_STALL_MS), not a cap on the whole transfer: a large file on
// a slow link finishes (phase-9 review #1).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlobStore, DOWNLOAD_STALL_MS, REQUEST_TIMEOUT_MS } from './blobstore';
import { MemoryUploadJournal } from './journal';
import { sha256Hex } from './sha256';

const SIGN = JSON.stringify({ signedURL: '/object/sign/derived/u1/abc?token=t' });

/** Rejects when the signal aborts, like fetch does. */
function untilAborted(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise<never>((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
}

/**
 * AbortSignal.timeout on the fake clock, so a whole-transfer limit (the phase-8 code) would fire
 * here too. Records the limits asked for.
 */
function fakeTimeouts(): number[] {
  const limits: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    limits.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
  return limits;
}

interface Serve {
  /** The signing request never answers. */
  hangSign?: boolean;
  /** The download never answers its headers. */
  hangHeaders?: boolean;
  /** Body chunks, each sent this many ms after the one before. */
  chunks?: { afterMs: number; bytes: Uint8Array }[];
  /** After the last chunk, the body never ends (the connection stalls). */
  stallAfter?: boolean;
}

function store(serve: Serve) {
  const fetchImpl = ((url: string, init?: RequestInit) => {
    const signal = init?.signal;
    if (url.includes('/object/sign/') && init?.method === 'POST') {
      return serve.hangSign ? untilAborted(signal) : Promise.resolve(new Response(SIGN));
    }
    if (serve.hangHeaders) return untilAborted(signal);
    // A body tied to the request's signal, as fetch's is: an abort errors the stream.
    const chunks = [...(serve.chunks ?? [])];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          try {
            controller.error(signal.reason);
          } catch {
            // already closed
          }
        });
        const next = () => {
          const chunk = chunks.shift();
          if (!chunk) {
            if (!serve.stallAfter) controller.close();
            return;
          }
          timer = setTimeout(() => {
            controller.enqueue(chunk.bytes);
            next();
          }, chunk.afterMs);
        };
        next();
      },
    });
    return Promise.resolve(
      new Response(body, { headers: { 'content-type': 'application/octet-stream' } }),
    );
  }) as typeof fetch;
  return new BlobStore({
    supabaseUrl: 'http://127.0.0.1:54321',
    anonKey: 'anon',
    userId: 'u1',
    accessToken: async () => 'token',
    journal: new MemoryUploadJournal(),
    source: { read: async () => null },
    fetch: fetchImpl,
  });
}

function asset(sha256: string) {
  return { bucket: 'derived' as const, storage_path: 'u1/abc', sha256 };
}

/** Follows a promise without awaiting it: 'pending', 'resolved' or the rejection. */
function track<T>(p: Promise<T>) {
  const state: { outcome: unknown; value?: T } = { outcome: 'pending' };
  p.then(
    (value) => {
      state.outcome = 'resolved';
      state.value = value;
    },
    (error: unknown) => (state.outcome = error),
  );
  return state;
}

/**
 * Advances the fake clock `step` ms at a time while the download is pending, up to `fake` ms, then
 * waits (up to 10 s of real time) for what runs off the fake clock: reading the Blob and
 * SubtleCrypto's hash finish on real tasks, which a loaded machine can delay past the fake steps.
 */
async function settle(state: { outcome: unknown }, step: number, fake: number) {
  for (let t = 0; t < fake && state.outcome === 'pending'; t += step) {
    await vi.advanceTimersByTimeAsync(step);
  }
  const deadline = Date.now() + 10_000;
  while (state.outcome === 'pending' && Date.now() < deadline) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe('a BlobStore download', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('finishes on a slow link while bytes keep arriving, however long it takes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeTimeouts();
    // 12 chunks, one every 20 s: four minutes in all, never a 30 s gap.
    const chunks = Array.from({ length: 12 }, (_, i) => ({
      afterMs: 20_000,
      bytes: new Uint8Array(1024).fill(i),
    }));
    const all = new Uint8Array(chunks.flatMap((c) => [...c.bytes]));
    const sha = await sha256Hex(all);
    const download = track(store({ chunks }).download(asset(sha)));
    await settle(download, 1000, 300_000);
    expect(download.outcome).toBe('resolved');
    const blob = download.value!;
    expect(blob.size).toBe(all.length);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(all);
  });

  it('fails when no bytes arrive for the stall limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeTimeouts();
    const chunks = [
      { afterMs: 1_000, bytes: new Uint8Array([1, 2, 3]) },
      { afterMs: 20_000, bytes: new Uint8Array([4, 5, 6]) },
    ];
    const download = track(store({ chunks, stallAfter: true }).download(asset('abc')));
    // The last bytes came at 21 s: still waiting just before 21 s + the stall limit.
    await vi.advanceTimersByTimeAsync(21_000 + DOWNLOAD_STALL_MS - 1_000);
    expect(download.outcome).toBe('pending');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(download.outcome).toBeInstanceOf(Error);
    expect((download.outcome as Error).name).toBe('TimeoutError');
  });

  it('fails when the download never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const limits = fakeTimeouts();
    const download = track(store({ hangHeaders: true }).download(asset('abc')));
    await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS - 1_000);
    expect(download.outcome).toBe('pending');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(download.outcome).toBeInstanceOf(Error);
    // Only the signing request asks for a fixed limit.
    expect(limits).toEqual([REQUEST_TIMEOUT_MS]);
  });

  it('keeps the limit on its signing request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const limits = fakeTimeouts();
    const download = track(store({ hangSign: true }).download(asset('abc')));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1_000);
    expect(download.outcome).toBeInstanceOf(Error);
    expect(limits).toEqual([REQUEST_TIMEOUT_MS]);
  });

  it('leaves no stall timer behind after it finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeTimeouts();
    const bytes = new Uint8Array([7, 8, 9]);
    const sha = await sha256Hex(bytes);
    const download = track(store({ chunks: [{ afterMs: 10, bytes }] }).download(asset(sha)));
    await settle(download, 10, 1000);
    expect(download.outcome).toBe('resolved');
    expect(download.value!.type).toBe('application/octet-stream');
    // The signing request's limit timer is the only one left.
    expect(vi.getTimerCount()).toBe(1);
  });
});

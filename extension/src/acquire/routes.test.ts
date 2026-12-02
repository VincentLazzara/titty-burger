// vitest:acquire_routes (WP-10.12, docs/dev-plan/06): the browser side of the routes with the
// browser and fetch stubbed. A preview job's routes keep every body under its byte cap, the
// fetch-url download included; its event-page fetch never reads an answer that a redirect
// brought from a public address to one that is not; the in-page fetch has a time cap in the page
// and another one in the event page, which the page cannot change.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../blob/sha256';
import type { Account } from '../sync/engine';
import { FETCH_TIMEOUT_MS, executors, leftPublic, serverFetch, type ClickContext } from './routes';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PAGE = 'https://news.example.com/story';
const CDN = 'https://cdn.example.com/og.png';
const STACK = 'http://stack.test';
const SIGNED = `${STACK}/storage/v1/object/sign/originals/u1/abc?token=t`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A 200 response of `chunks` KiB that counts the chunks read; no Content-Length. */
function endless(chunks: number) {
  const pulled = { count: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled.count >= chunks) return controller.close();
      const chunk = new Uint8Array(1024);
      if (pulled.count === 0) chunk.set(PNG);
      pulled.count++;
      controller.enqueue(chunk);
    },
    cancel() {
      pulled.cancelled = true;
    },
  });
  return { res: new Response(body, { headers: { 'content-type': 'image/png' } }), pulled };
}

/** A response as fetch gives it after following redirects to `url`. */
function redirectedTo(url: string, res: Response): Response {
  Object.defineProperty(res, 'url', { value: url });
  Object.defineProperty(res, 'redirected', { value: true });
  return res;
}

describe('serverFetch with a byte cap (a preview job)', () => {
  const signedUrl = vi.fn(async () => SIGNED);
  const download = vi.fn(async () => new Blob([PNG]));
  const account = {
    userId: 'u1',
    env: { online: () => true, supabaseUrl: STACK, anonKey: 'anon' },
    sessionState: async () => 'valid',
    tokens: { accessToken: async () => 'token' },
    blobs: { signedUrl, download },
  } as unknown as Account;

  /** fetch-url answers with `meta`; the signed URL with `object()`. */
  function stub(meta: Record<string, unknown>, object: () => Response) {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith('/functions/v1/fetch-url')) {
          return new Response(JSON.stringify(meta), {
            headers: { 'content-type': 'application/json' },
          });
        }
        return object();
      }),
    );
    return urls;
  }

  const meta = async (bytes: Uint8Array) => ({
    bucket: 'originals',
    storage_path: 'u1/abc',
    sha256: await sha256Hex(bytes),
    bytes: bytes.byteLength,
    mime: 'image/png',
  });

  it('does not download an object that fetch-url says is over the cap', async () => {
    const urls = stub({ ...(await meta(PNG)), bytes: 99_999 }, () => new Response(PNG));
    expect(await serverFetch(account, CDN, 4096)).toEqual({ ok: false, error: 'too_large' });
    expect(urls).toEqual([`${STACK}/functions/v1/fetch-url`]);
    expect(download).not.toHaveBeenCalled();
  });

  it('stops reading the download at the cap', async () => {
    const big = endless(64);
    stub(await meta(PNG), () => big.res);
    expect(await serverFetch(account, CDN, 4096)).toEqual({ ok: false, error: 'too_large' });
    expect(big.pulled.count).toBeLessThanOrEqual(8);
    expect(big.pulled.cancelled).toBe(true);
    expect(download).not.toHaveBeenCalled();
  });

  it('gives the bytes under the cap, checked against their sha256', async () => {
    const urls = stub(await meta(PNG), () => new Response(PNG));
    const got = await serverFetch(account, CDN, 4096);
    expect(got).toEqual({ ok: true, bytes: PNG, contentType: 'image/png' });
    expect(urls).toEqual([`${STACK}/functions/v1/fetch-url`, SIGNED]);
    stub(await meta(new Uint8Array([1, 2, 3])), () => new Response(PNG));
    expect(await serverFetch(account, CDN, 4096)).toMatchObject({
      ok: false,
      error: expect.stringContaining('hash_mismatch'),
    });
  });

  it('signs again once when the cached signed URL has expired', async () => {
    let downloads = 0;
    stub(await meta(PNG), () =>
      downloads++ === 0
        ? new Response('{"error":"InvalidJWT"}', { status: 400 })
        : new Response(PNG),
    );
    signedUrl.mockClear();
    expect(await serverFetch(account, CDN, 4096)).toMatchObject({ ok: true, bytes: PNG });
    expect(signedUrl.mock.calls.map((c) => (c as unknown[])[1])).toEqual([false, true]);
  });

  it('without a cap downloads as before', async () => {
    stub(await meta(PNG), () => new Response(PNG));
    download.mockClear();
    expect(await serverFetch(account, CDN)).toMatchObject({ ok: true, bytes: PNG });
    expect(download).toHaveBeenCalledOnce();
  });
});

interface Injection {
  world?: string;
  args?: unknown[];
  func: (...args: never[]) => unknown;
}

const ctx: ClickContext = {
  itemId: 'i1',
  tabId: 7,
  windowId: 3,
  frameId: 0,
  pageUrl: PAGE,
  documentUrl: PAGE,
  pageTitle: null,
  srcUrl: CDN,
  requireDocument: PAGE,
};

function stubScripting(answer: () => Promise<unknown[]>) {
  const injected: Injection[] = [];
  vi.stubGlobal('browser', {
    scripting: {
      executeScript: vi.fn(async (o: Injection) => {
        injected.push(o);
        return answer();
      }),
    },
  });
  return injected;
}

const server = () => Promise.resolve({ ok: false as const, error: 'not_used' });

describe('leftPublic', () => {
  const res = (url: string) => ({ url }) as Response;
  it('refuses a public start on a non-default port or an IPv6 address that ends at a private one', () => {
    expect(leftPublic('https://evil.example.com:8443/', res('http://192.168.1.1/'))).toBe(
      'http://192.168.1.1/',
    );
    expect(leftPublic('https://[2606:4700::1111]/', res('http://10.0.0.2/x'))).toBe(
      'http://10.0.0.2/x',
    );
    expect(leftPublic('https://shop.example.com/', res('http://localhost:3000/'))).toBe(
      'http://localhost:3000/',
    );
  });

  it('lets a start on a local address go where it goes, and a public end pass', () => {
    expect(leftPublic('http://192.168.1.5/', res('http://192.168.1.6/'))).toBeNull();
    expect(leftPublic('http://[::1]:8080/', res('http://127.0.0.1/'))).toBeNull();
    expect(leftPublic('http://[fd00::5]/', res('http://10.0.0.1/'))).toBeNull();
    expect(leftPublic('http://nas.local/', res('http://10.0.0.1/'))).toBeNull();
    expect(leftPublic('https://a.example.com:8443/', res('https://b.example.com/'))).toBeNull();
  });

  it('lets a public end on a non-default port or at a public IPv6 address pass', () => {
    const start = 'https://cdn.shop.com/a.jpg';
    expect(leftPublic(start, res('https://img.shop.com:8443/a.jpg'))).toBeNull();
    expect(leftPublic(start, res('https://[2606:4700::1111]/a.jpg'))).toBeNull();
    expect(leftPublic(start, res('http://[2606:4700::1111]:8080/a.jpg'))).toBeNull();
  });

  it('refuses an end at a local IPv6 address or one that is not http(s)', () => {
    const start = 'https://cdn.shop.com/a.jpg';
    expect(leftPublic(start, res('http://[::1]/a.jpg'))).toBe('http://[::1]/a.jpg');
    expect(leftPublic(start, res('http://[fd00::5]:8080/a.jpg'))).toBe(
      'http://[fd00::5]:8080/a.jpg',
    );
    expect(leftPublic(start, res('http://[fe80::1]/a.jpg'))).toBe('http://[fe80::1]/a.jpg');
    expect(leftPublic(start, res('http://[::ffff:c0a8:101]/a.jpg'))).toBe(
      'http://[::ffff:c0a8:101]/a.jpg',
    );
    expect(leftPublic(start, res('file:///etc/passwd'))).toBe('file:///etc/passwd');
  });

  it('refuses the IPv6 forms that carry a local IPv4 address, and site-local ones', () => {
    // Phase-6 verification: IPv4-compatible (::127.0.0.1 is written ::7f00:1), NAT64 and the
    // deprecated site-local range passed once the end was checked with localAddress.
    const start = 'https://cdn.shop.com/a.jpg';
    for (const end of [
      'http://[::127.0.0.1]/a.jpg',
      'http://[::7f00:1]/a.jpg',
      'http://[64:ff9b::7f00:1]/a.jpg',
      'http://[fec0::1]/a.jpg',
      'http://[feff::1]/a.jpg',
    ]) {
      expect(leftPublic(start, res(end)), end).toBe(end);
    }
    // A public IPv6 address with a low last group still passes.
    expect(leftPublic(start, res('https://[2606:4700::7f00:1]/a.jpg'))).toBeNull();
  });
});

describe('the event-page fetch of a preview job', () => {
  it('never reads an answer that a redirect brought to an address that is not public', async () => {
    const big = endless(4);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => redirectedTo('http://192.168.1.1/cam.png', big.res)),
    );
    const run = executors(ctx, server, { maxBytes: 4096, stayPublic: true });
    expect(await run.backgroundFetch(CDN, 'omit')).toEqual({
      ok: false,
      error: 'redirect_not_public http://192.168.1.1/cam.png',
    });
    expect(big.pulled.count).toBeLessThanOrEqual(1);
    expect(big.pulled.cancelled).toBe(true);
  });

  it.each([
    ['a local name', 'http://printer.local/og.png'],
    ['localhost', 'http://localhost/og.png'],
    ['localhost on another port', 'http://localhost:8443/og.png'],
    ['a local IPv6 address', 'http://[fd00::5]/og.png'],
  ])('refuses a redirect to %s', async (_name, final) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => redirectedTo(final, new Response(PNG))),
    );
    const run = executors(ctx, server, { maxBytes: 4096, stayPublic: true });
    expect(await run.backgroundFetch(CDN, 'omit')).toMatchObject({ ok: false });
  });

  it.each([
    ['a public host on a non-default port', 'https://img.example.net:8443/og.png'],
    ['a public IPv6 address', 'https://[2606:4700::1111]/og.png'],
  ])('reads an answer that a redirect brought to %s', async (_name, final) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => redirectedTo(final, new Response(PNG))),
    );
    const run = executors(ctx, server, { maxBytes: 4096, stayPublic: true });
    expect(await run.backgroundFetch(CDN, 'omit')).toMatchObject({ ok: true, bytes: PNG });
  });

  it('reads an answer that a redirect kept at public addresses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        redirectedTo('https://img.example.net/og.png', new Response(PNG, { headers: {} })),
      ),
    );
    const run = executors(ctx, server, { maxBytes: 4096, stayPublic: true });
    expect(await run.backgroundFetch(CDN, 'omit')).toMatchObject({ ok: true, bytes: PNG });
  });

  it('an image save (no preview job) keeps following redirects as the img did', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => redirectedTo('http://192.168.1.1/cam.png', new Response(PNG))),
    );
    const run = executors(ctx, server);
    expect(await run.backgroundFetch(CDN, 'include')).toMatchObject({ ok: true, bytes: PNG });
  });
});

describe('the in-page fetch', () => {
  it('has a time cap in the page', async () => {
    const injected = stubScripting(async () => [{ result: { error: 'http_404' } }]);
    await executors(ctx, server, { maxBytes: 4096 }).pageFetch(CDN);
    expect(injected[0].world).toBe('MAIN');
    expect(injected[0].args).toEqual([CDN, PAGE, 4096, FETCH_TIMEOUT_MS]);
    const run = injected[0].func as (
      src: string,
      page: string | null,
      cap: number | null,
      wait: number,
    ) => Promise<unknown>;
    vi.stubGlobal('location', { href: PAGE });
    const seen: (AbortSignal | undefined)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            seen.push(init?.signal ?? undefined);
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );
    const result = (await run(CDN, PAGE, 4096, 20)) as { error: string };
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(result.error).toMatch(/^network .*TimeoutError/);
    // Without a cap (an image save) too.
    const plain = (await run(CDN, null, null, 20)) as { error: string };
    expect(plain.error).toMatch(/^network .*TimeoutError/);
  });

  it('gives up in the event page when the page never answers', async () => {
    vi.useFakeTimers();
    stubScripting(() => new Promise<unknown[]>(() => {}));
    const pending = executors(ctx, server, { maxBytes: 4096 }).pageFetch(CDN);
    let settled: unknown;
    void pending.then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toEqual({ ok: false, error: 'timeout' });
  });
});

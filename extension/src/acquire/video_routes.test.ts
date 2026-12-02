// vitest:acquire_video_routes (WP-10.60): the browser side of "Save video" with the browser and
// fetch stubbed. A video download has no total time cap, only a stall timeout that each chunk
// restarts; it stops at the byte cap, from the Content-Length before any byte and while reading;
// a 206 or Content-Range answer is a part of the file and is refused. The in-page fetch follows
// the same rules. The page script finds the <video> under a player's overlay.
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClickContext } from './routes';
import {
  locateVideoInPage,
  pageVideoFetchInPage,
  readVideoBody,
  videoExecutors,
} from './video_routes';

const PAGE = 'https://clips.example.com/watch/42';
const FILE = 'https://media.example.com/clip.mp4';
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

const ctx: ClickContext = {
  itemId: 'i1',
  tabId: 7,
  windowId: 3,
  frameId: 0,
  pageUrl: PAGE,
  documentUrl: PAGE,
  pageTitle: null,
  srcUrl: FILE,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A body of `chunks` 1 KiB chunks; `gapMs` between chunks; counts what was read. */
function body(chunks: number, gapMs = 0) {
  const pulled = { count: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pulled.count >= chunks) return controller.close();
      if (gapMs) await new Promise((resolve) => setTimeout(resolve, gapMs));
      const chunk = new Uint8Array(1024);
      if (pulled.count === 0) chunk.set(MP4);
      pulled.count++;
      controller.enqueue(chunk);
    },
    cancel() {
      pulled.cancelled = true;
    },
  });
  return { stream, pulled };
}

/** fetch that answers with `make()`, and rejects with the signal's reason when it aborts. */
function stubFetch(make: (init?: RequestInit) => Response | Promise<Response>) {
  const calls: RequestInit[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push(init ?? {});
      return make(init);
    }),
  );
  return calls;
}

const limits = { maxBytes: 8 * 1024, stallMs: 1000 };

describe('readVideoBody', () => {
  it('refuses a declared length over the cap before reading a byte', async () => {
    const b = body(4);
    const res = new Response(b.stream, { headers: { 'content-length': String(99_999) } });
    expect(await readVideoBody(res, 4096, () => {})).toBe('too_large');
    expect(b.pulled.count).toBeLessThanOrEqual(1);
    expect(b.pulled.cancelled).toBe(true);
  });

  it('stops reading at the cap without a Content-Length', async () => {
    const b = body(64);
    expect(await readVideoBody(new Response(b.stream), 4096, () => {})).toBe('too_large');
    expect(b.pulled.count).toBeLessThanOrEqual(6);
    expect(b.pulled.cancelled).toBe(true);
  });

  it('reads into one buffer of the declared size, and calls alive per chunk', async () => {
    const b = body(3);
    const alive = vi.fn();
    const res = new Response(b.stream, { headers: { 'content-length': String(3 * 1024) } });
    const bytes = (await readVideoBody(res, 8192, alive)) as Uint8Array;
    expect(bytes?.byteLength).toBe(3072);
    expect(bytes?.buffer.byteLength).toBe(3072);
    expect(alive).toHaveBeenCalledTimes(3);
  });

  it('does not trust the Content-Length of a compressed body', async () => {
    const b = body(3);
    const res = new Response(b.stream, {
      headers: { 'content-length': '100', 'content-encoding': 'gzip' },
    });
    expect(((await readVideoBody(res, 8192, () => {})) as Uint8Array).byteLength).toBe(3072);
  });

  it('refuses a body longer than its Content-Length', async () => {
    const b = body(3);
    const res = new Response(b.stream, { headers: { 'content-length': '1024' } });
    expect(await readVideoBody(res, 8192, () => {})).toBe('too_large');
  });

  it('refuses a body shorter than its Content-Length: a cut download is not the file', async () => {
    const b = body(2);
    const res = new Response(b.stream, { headers: { 'content-length': String(3 * 1024) } });
    expect(await readVideoBody(res, 8192, () => {})).toBe('truncated');
  });
});

describe('the event-page download of a video', () => {
  it('has no total time cap: a slow download that keeps sending finishes', async () => {
    const b = body(6, 300);
    stubFetch(() => new Response(b.stream, { headers: { 'content-type': 'video/mp4' } }));
    const got = await videoExecutors(ctx, { maxBytes: 64 * 1024, stallMs: 1000 }).backgroundFetch(
      FILE,
      'include',
      { stayPublic: false },
    );
    // 1.8 s in all, more than the stall timeout, but no gap reached it.
    expect(got).toMatchObject({ ok: true, contentType: 'video/mp4' });
    expect(got.ok && got.bytes.byteLength).toBe(6 * 1024);
  });

  it('fails when no bytes come for the stall timeout', async () => {
    const b = body(4, 400);
    stubFetch(
      (init) =>
        new Response(
          b.stream.pipeThrough(new TransformStream(), { signal: init?.signal ?? undefined }),
        ),
    );
    const got = await videoExecutors(ctx, { maxBytes: 64 * 1024, stallMs: 150 }).backgroundFetch(
      FILE,
      'include',
      { stayPublic: false },
    );
    expect(got).toMatchObject({ ok: false, error: expect.stringMatching(/^network .*stalled/) });
  });

  it('fails when the headers never come within the stall timeout', async () => {
    stubFetch(
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const got = await videoExecutors(ctx, { maxBytes: 4096, stallMs: 50 }).backgroundFetch(
      FILE,
      'omit',
      { stayPublic: false },
    );
    expect(got).toMatchObject({ ok: false, error: expect.stringMatching(/TimeoutError|stalled/) });
  });

  it('refuses a 206 and a Content-Range answer: a part is not the file', async () => {
    stubFetch(
      () => new Response(MP4, { status: 206, headers: { 'content-range': 'bytes 0-11/99' } }),
    );
    const run = videoExecutors(ctx, limits);
    expect(await run.backgroundFetch(FILE, 'include', { stayPublic: false })).toEqual({
      ok: false,
      error: 'partial',
    });
    stubFetch(() => new Response(MP4, { headers: { 'content-range': 'bytes 0-11/99' } }));
    expect(await run.backgroundFetch(FILE, 'include', { stayPublic: false })).toEqual({
      ok: false,
      error: 'partial',
    });
  });

  it('refuses a file over the cap from its Content-Length and while reading', async () => {
    const declared = body(2);
    stubFetch(
      () => new Response(declared.stream, { headers: { 'content-length': String(1 << 30) } }),
    );
    const run = videoExecutors(ctx, limits);
    expect(await run.backgroundFetch(FILE, 'include', { stayPublic: false })).toEqual({
      ok: false,
      error: 'too_large',
    });
    // A stream fills its queue once by itself; nothing more is read.
    expect(declared.pulled.count).toBeLessThanOrEqual(1);
    expect(declared.pulled.cancelled).toBe(true);
    const endless = body(64);
    stubFetch(() => new Response(endless.stream));
    expect(await run.backgroundFetch(FILE, 'include', { stayPublic: false })).toEqual({
      ok: false,
      error: 'too_large',
    });
    expect(endless.pulled.cancelled).toBe(true);
  });

  it('refuses a download that ends before its Content-Length', async () => {
    const short = body(2);
    stubFetch(() => new Response(short.stream, { headers: { 'content-length': '4096' } }));
    expect(
      await videoExecutors(ctx, limits).backgroundFetch(FILE, 'include', { stayPublic: false }),
    ).toEqual({ ok: false, error: 'truncated' });
  });

  it('sends cookies and the page as Referer for a granted click', async () => {
    const calls = stubFetch(() => new Response(MP4));
    await videoExecutors(ctx, limits).backgroundFetch(FILE, 'include', { stayPublic: false });
    expect(calls[0]).toMatchObject({ credentials: 'include', referrer: PAGE });
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
  });

  it('never reads a page-chosen file that a redirect brought to a local address', async () => {
    stubFetch(() => {
      const res = new Response(MP4);
      Object.defineProperty(res, 'url', { value: 'http://192.168.1.1/cam.mp4' });
      return res;
    });
    expect(
      await videoExecutors(ctx, limits).backgroundFetch(FILE, 'omit', { stayPublic: true }),
    ).toMatchObject({ ok: false, error: 'redirect_not_public http://192.168.1.1/cam.mp4' });
  });
});

describe('the in-page download of a video', () => {
  it('runs in the page world with the cap and the stall timeout', async () => {
    const injected: { world?: string; args?: unknown[]; func: unknown }[] = [];
    vi.stubGlobal('browser', {
      scripting: {
        executeScript: vi.fn(async (o: { world?: string; args?: unknown[]; func: unknown }) => {
          injected.push(o);
          return [{ result: { buf: MP4.slice().buffer, type: 'video/mp4' } }];
        }),
      },
    });
    const got = await videoExecutors(ctx, limits).pageFetch('blob:https://clips.example.com/1');
    expect(got).toMatchObject({ ok: true, contentType: 'video/mp4' });
    expect(injected[0]).toMatchObject({
      world: 'MAIN',
      args: ['blob:https://clips.example.com/1', limits.maxBytes, limits.stallMs],
    });
    expect(injected[0].func).toBe(pageVideoFetchInPage);
  });

  it('checks the cap again in the event page (the page can change its own fetch)', async () => {
    vi.stubGlobal('browser', {
      scripting: {
        executeScript: async () => [{ result: { buf: new ArrayBuffer(limits.maxBytes + 1) } }],
      },
    });
    expect(await videoExecutors(ctx, limits).pageFetch(FILE)).toEqual({
      ok: false,
      error: 'too_large',
    });
  });

  it('gives up in the event page when the page never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('browser', { scripting: { executeScript: () => new Promise(() => {}) } });
    const pending = videoExecutors(ctx, limits, 5000).pageFetch(FILE);
    let settled: unknown;
    void pending.then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toEqual({ ok: false, error: 'timeout' });
  });

  it('in the page: refuses a part, a declared length over the cap, a stall and a cut body', async () => {
    stubFetch(() => new Response(MP4, { status: 206 }));
    expect(await pageVideoFetchInPage(FILE, 4096, 1000)).toEqual({ error: 'partial' });
    stubFetch(() => new Response(MP4, { headers: { 'content-length': '99999' } }));
    expect(await pageVideoFetchInPage(FILE, 4096, 1000)).toEqual({ error: 'too_large' });
    stubFetch(() => new Response(body(64).stream));
    expect(await pageVideoFetchInPage(FILE, 4096, 1000)).toEqual({ error: 'too_large' });
    stubFetch(
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    expect((await pageVideoFetchInPage(FILE, 4096, 30)).error).toMatch(/^network .*stalled/);
    stubFetch(() => new Response(body(2).stream, { headers: { 'content-length': '4096' } }));
    expect(await pageVideoFetchInPage(FILE, 8192, 1000)).toEqual({ error: 'truncated' });
    stubFetch(() => new Response(MP4, { headers: { 'content-type': 'video/mp4' } }));
    const ok = await pageVideoFetchInPage(FILE, 4096, 1000);
    expect(new Uint8Array(ok.buf!)).toEqual(MP4);
    expect(ok.type).toBe('video/mp4');
  });
});

describe('locateVideoInPage', () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
    }) as DOMRect;

  function page(html: string, targetId: string) {
    document.body.innerHTML = html;
    const target = document.getElementById(targetId)!;
    vi.stubGlobal('browser', { menus: { getTargetElement: () => target } });
    return target;
  }

  it('reads the clicked video: its files, poster, size, and whether it streams or is protected', () => {
    page(
      `<video id="v" src="/files/clip.mp4" poster="/p.jpg"><source src="/files/clip.webm" type="video/webm"></video>`,
      'v',
    );
    const video = document.getElementById('v') as HTMLVideoElement;
    Object.defineProperty(video, 'duration', { value: 12.5 });
    Object.defineProperty(video, 'videoWidth', { value: 1280 });
    Object.defineProperty(video, 'videoHeight', { value: 720 });
    Object.defineProperty(video, 'mediaKeys', { value: null });
    const found = locateVideoInPage(1, 'tok');
    expect(found).toEqual({
      currentSrc: null,
      src: 'http://localhost:3000/files/clip.mp4',
      sources: [{ src: 'http://localhost:3000/files/clip.webm', type: 'video/webm' }],
      poster: 'http://localhost:3000/p.jpg',
      duration: 12.5,
      live: false,
      width: 1280,
      height: 720,
      srcObject: false,
      mediaKeys: false,
    });
    const scope = globalThis as unknown as { saverTargets: Map<string, Element> };
    expect(scope.saverTargets.get('tok')).toBe(video);
  });

  it('finds the video under a player overlay, not one beside it', () => {
    const overlay = page(
      `<div id="player"><video id="v" src="/a.mp4"></video><div id="over"></div></div><video id="other" src="/b.mp4"></video>`,
      'over',
    );
    const video = document.getElementById('v')!;
    const other = document.getElementById('other')!;
    overlay.getBoundingClientRect = () => rect(0, 0, 640, 360);
    video.getBoundingClientRect = () => rect(0, 0, 640, 360);
    other.getBoundingClientRect = () => rect(0, 400, 640, 360);
    document.elementsFromPoint = () => [overlay, video, document.body];
    expect(locateVideoInPage(1, 'tok')?.src).toBe('http://localhost:3000/a.mp4');
    // An element far bigger than the video (a feed column) is not an overlay of it.
    overlay.getBoundingClientRect = () => rect(0, 0, 640, 3000);
    expect(locateVideoInPage(1, 'tok')).toBeNull();
  });

  it('finds nothing for a click on the page itself', () => {
    document.body.innerHTML = '<video src="/a.mp4"></video>';
    vi.stubGlobal('browser', { menus: { getTargetElement: () => document.body } });
    expect(locateVideoInPage(1, 'tok')).toBeNull();
  });
});

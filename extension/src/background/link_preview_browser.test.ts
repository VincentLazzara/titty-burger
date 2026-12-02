// vitest:link_preview_browser (WP-10.12, ADR-0013 §2): the event page's PreviewBrowser with the
// browser and fetch stubbed. fetchResource throws when another try may work (no network, a 5xx,
// 408 or 429) and gives null when the answer is final (another 4xx, over the cap); an in-page
// image route runs only while the tab still shows the saved page, checked again right before
// each script is injected and inside the page itself. Every image route stops reading at the
// cap, and a URL the page chose is fetched by the event page only at a public address and
// without cookies.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FETCH_TIMEOUT_MS } from '../acquire/routes';
import type { Account } from '../sync/engine';
import { browserPreviews } from './link_preview';

const PAGE = 'https://shop.example/walnut-desk';
const IMAGE = 'https://shop.example/img/desk.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const account = {} as Account;

afterEach(() => vi.unstubAllGlobals());

describe('fetchResource', () => {
  const answer = (res: Response | Error) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (res instanceof Error) throw res;
        return res;
      }),
    );

  it.each([500, 502, 503, 504, 408, 429])('throws on HTTP %i (another try may work)', async (s) => {
    answer(new Response('busy', { status: s }));
    await expect(browserPreviews.fetchResource(PAGE, 1024)).rejects.toThrow(`http_${s}`);
  });

  it('throws on a network failure', async () => {
    answer(new TypeError('Failed to fetch'));
    await expect(browserPreviews.fetchResource(PAGE, 1024)).rejects.toThrow('Failed to fetch');
  });

  it.each([400, 401, 403, 404, 410, 451])('gives null on HTTP %i (final)', async (s) => {
    answer(new Response('no', { status: s }));
    await expect(browserPreviews.fetchResource(PAGE, 1024)).resolves.toBeNull();
  });

  it('gives null when the body is over the cap', async () => {
    answer(new Response('x'.repeat(2048), { status: 200 }));
    await expect(browserPreviews.fetchResource(PAGE, 1024)).resolves.toBeNull();
  });

  it('gives the bytes, the type and the address of a page', async () => {
    answer(new Response('<title>Desk</title>', { headers: { 'content-type': 'text/html' } }));
    const page = await browserPreviews.fetchResource(PAGE, 1024);
    expect(page).toMatchObject({ type: 'text/html', url: PAGE });
    expect(new TextDecoder().decode(page!.bytes)).toBe('<title>Desk</title>');
  });
});

describe('fetchImage in a tab', () => {
  interface Injection {
    world?: string;
    args?: unknown[];
    func: (...args: never[]) => unknown;
  }

  /** The tab shows `urls[n]` on its n-th tabs.get (the last one after that). */
  function stubBrowser(urls: (string | undefined)[]) {
    const injected: Injection[] = [];
    let gets = 0;
    vi.stubGlobal('browser', {
      tabs: {
        get: vi.fn(async (id: number) => ({
          id,
          windowId: 3,
          url: urls[Math.min(gets++, urls.length - 1)],
        })),
      },
      windows: { WINDOW_ID_CURRENT: -2 },
      permissions: { contains: vi.fn(async () => false) },
      scripting: {
        executeScript: vi.fn(async (options: Injection) => {
          injected.push(options);
          return [{ result: { buf: PNG.slice().buffer, type: 'image/png' } }];
        }),
      },
    });
    // The event page's own fetch (fetch_omit) gives nothing.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    return injected;
  }

  const tab = { id: 7, windowId: 3, url: PAGE, title: 'Walnut desk' } as browser.tabs.Tab;
  const options = { maxBytes: 1024, tab, pageUrl: PAGE, server: false };

  it('reads the image in the page while the tab still shows it', async () => {
    const injected = stubBrowser([`${PAGE}#reviews`]);
    const image = await browserPreviews.fetchImage(account, IMAGE, options);
    expect(image).toMatchObject({ mime: 'image/png', acquisition: 'page_local', url: IMAGE });
    expect(injected).toHaveLength(1);
    // The page checks its own address too, in case it changes after the last look, and stops
    // reading at the cap.
    expect(injected[0].args).toEqual([IMAGE, PAGE, 1024, FETCH_TIMEOUT_MS]);
  });

  it('injects nothing once the tab has moved to another page', async () => {
    const injected = stubBrowser(['https://other.example/']);
    const image = await browserPreviews.fetchImage(account, IMAGE, options);
    expect(image).toBeNull();
    expect(injected).toEqual([]);
  });

  it('injects nothing when the address of the tab can no longer be read', async () => {
    // activeTab ends when the tab navigates: the address is no longer reported.
    const injected = stubBrowser([undefined]);
    expect(await browserPreviews.fetchImage(account, IMAGE, options)).toBeNull();
    expect(injected).toEqual([]);
  });

  it('the injected fetch refuses to run in another document', async () => {
    const injected = stubBrowser([PAGE]);
    await browserPreviews.fetchImage(account, IMAGE, options);
    const run = injected[0].func as (src: string, page: string) => Promise<unknown>;
    const pageFetch = vi.fn(async () => new Response(PNG));
    vi.stubGlobal('fetch', pageFetch);
    vi.stubGlobal('location', { href: 'https://other.example/inbox' });
    expect(await run(IMAGE, PAGE)).toEqual({ error: 'page_changed' });
    expect(pageFetch).not.toHaveBeenCalled();
    vi.stubGlobal('location', { href: `${PAGE}#top` });
    expect(await run(IMAGE, PAGE)).toMatchObject({ type: null });
    expect(pageFetch).toHaveBeenCalledOnce();
  });
});

/** A 200 image response of `chunks` KiB that counts the chunks read; no Content-Length. */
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

describe('fetchImage caps and addresses (a URL the page chose)', () => {
  const CDN = 'https://cdn.example.com/og.png';
  const ROUTER = 'http://192.168.1.1/cgi-bin/reboot';

  function stub(options: { tabUrl?: string; res?: () => Response }) {
    const fetches: { url: string; init?: RequestInit }[] = [];
    const injected: { args?: unknown[]; func: (...args: never[]) => unknown }[] = [];
    vi.stubGlobal('browser', {
      tabs: { get: vi.fn(async (id: number) => ({ id, windowId: 3, url: options.tabUrl })) },
      windows: { WINDOW_ID_CURRENT: -2 },
      // The user granted <all_urls>.
      permissions: { contains: vi.fn(async () => true) },
      scripting: {
        executeScript: vi.fn(async (o: (typeof injected)[number]) => {
          injected.push(o);
          return [{ result: { error: 'http_404' } }];
        }),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        fetches.push({ url, init });
        return options.res?.() ?? new Response(PNG, { headers: { 'content-type': 'image/png' } });
      }),
    );
    return { fetches, injected };
  }

  const tab = { id: 7, windowId: 3, url: PAGE, title: 'Walnut desk' } as browser.tabs.Tab;

  it.each([
    ['without a tab', null],
    ['in a tab', tab],
  ])('%s: a public image is fetched without cookies', async (_name, t) => {
    const { fetches } = stub({ tabUrl: 'https://other.example/' });
    const image = await browserPreviews.fetchImage(account, CDN, {
      maxBytes: 1024,
      tab: t,
      pageUrl: PAGE,
      server: false,
    });
    expect(image).toMatchObject({ acquisition: 'background_fetch', url: CDN });
    expect(fetches.map((f) => [f.url, f.init?.credentials])).toEqual([[CDN, 'omit']]);
  });

  it.each([
    ['without a tab', null],
    ['in a tab', tab],
  ])('%s: a private address is never fetched by the event page', async (_name, t) => {
    const { fetches } = stub({ tabUrl: 'https://other.example/' });
    const image = await browserPreviews.fetchImage(account, ROUTER, {
      maxBytes: 1024,
      tab: t,
      pageUrl: PAGE,
      server: true,
    });
    expect(image).toBeNull();
    expect(fetches).toEqual([]);
  });

  it.each([
    ['without a tab', null],
    ['in a tab', tab],
  ])('%s: the event page stops reading an image at maxBytes', async (_name, t) => {
    const big = endless(64);
    stub({ tabUrl: 'https://other.example/', res: () => big.res });
    const image = await browserPreviews.fetchImage(account, CDN, {
      maxBytes: 4096,
      tab: t,
      pageUrl: PAGE,
      server: false,
    });
    expect(image).toBeNull();
    expect(big.pulled.count).toBeLessThanOrEqual(8);
    expect(big.pulled.cancelled).toBe(true);
  });

  it('the in-page fetch stops reading at maxBytes too', async () => {
    const { injected } = stub({ tabUrl: PAGE });
    await browserPreviews.fetchImage(account, IMAGE, {
      maxBytes: 4096,
      tab,
      pageUrl: PAGE,
      server: false,
    });
    const inPage = injected.find((i) => i.args?.[0] === IMAGE);
    expect(inPage?.args).toEqual([IMAGE, PAGE, 4096, FETCH_TIMEOUT_MS]);
    const run = inPage!.func as (src: string, page: string, max: number) => Promise<unknown>;
    vi.stubGlobal('location', { href: PAGE });
    const big = endless(64);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => big.res),
    );
    expect(await run(IMAGE, PAGE, 4096)).toEqual({ error: 'too_large' });
    expect(big.pulled.count).toBeLessThanOrEqual(8);
    expect(big.pulled.cancelled).toBe(true);
    // A declared length over the cap is refused before reading.
    const declared = new Response(PNG, { headers: { 'content-length': '999999' } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => declared),
    );
    expect(await run(IMAGE, PAGE, 4096)).toEqual({ error: 'too_large' });
    // Under the cap the bytes come back.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(PNG, { headers: { 'content-type': 'image/png' } })),
    );
    const small = (await run(IMAGE, PAGE, 4096)) as { buf: ArrayBuffer; type: string };
    expect(new Uint8Array(small.buf)).toEqual(PNG);
    expect(small.type).toBe('image/png');
  });

  it('an image the page script hands back over the cap is refused', async () => {
    const { injected } = stub({ tabUrl: PAGE });
    vi.mocked(browser.scripting.executeScript).mockImplementation(async (o) => {
      injected.push(o as (typeof injected)[number]);
      return [
        { frameId: 0, result: { buf: new Uint8Array(8192).fill(1).buffer, type: 'image/png' } },
      ];
    });
    const image = await browserPreviews.fetchImage(account, IMAGE, {
      maxBytes: 4096,
      tab,
      pageUrl: PAGE,
      server: false,
    });
    expect(image).toBeNull();
  });

  it('fetchResource never reads a manifest at a private address', async () => {
    const { fetches } = stub({});
    expect(
      await browserPreviews.fetchResource('http://192.168.1.1/manifest.json', 1024, {
        fromPage: true,
      }),
    ).toBeNull();
    expect(fetches).toEqual([]);
    // The page itself (the address the user saved) may be anywhere.
    await browserPreviews.fetchResource('http://192.168.1.1/status', 1024);
    expect(fetches.map((f) => f.url)).toEqual(['http://192.168.1.1/status']);
  });
});

/** A response as fetch gives it after following redirects to `url`. */
function redirectedTo(url: string, res: Response): Response {
  Object.defineProperty(res, 'url', { value: url });
  Object.defineProperty(res, 'redirected', { value: true });
  return res;
}

describe('redirects (Firefox hides the hops of an extension fetch; the end is checked)', () => {
  const STORY = 'https://news.example.com/story';
  const CDN = 'https://cdn.example.com/og.png';
  const ROUTER = 'http://192.168.1.1/status';

  function stub(final: string, body: () => Response) {
    const fetches: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('browser', {
      tabs: {
        get: vi.fn(async (id: number) => ({ id, windowId: 3, url: 'https://other.example/' })),
      },
      windows: { WINDOW_ID_CURRENT: -2 },
      permissions: { contains: vi.fn(async () => true) },
      scripting: { executeScript: vi.fn(async () => [{ result: { error: 'http_404' } }]) },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        fetches.push({ url, init });
        return redirectedTo(final, body());
      }),
    );
    return fetches;
  }

  it('a page at a public address that ends at a private one is not read', async () => {
    const big = endless(4);
    stub(ROUTER, () => big.res);
    expect(await browserPreviews.fetchResource(STORY, 1024)).toBeNull();
    expect(big.pulled.count).toBeLessThanOrEqual(1);
    expect(big.pulled.cancelled).toBe(true);
  });

  it('a manifest the page chose that ends at a private address is not read', async () => {
    stub('http://10.0.0.2/manifest.json', () => new Response('{"name":"Router"}'));
    expect(
      await browserPreviews.fetchResource('https://news.example.com/site.webmanifest', 1024, {
        fromPage: true,
      }),
    ).toBeNull();
  });

  it('a page that stays at public addresses is read at its final address', async () => {
    stub(
      'https://www.news.example.com/story',
      () => new Response('<title>Story</title>', { headers: { 'content-type': 'text/html' } }),
    );
    expect(await browserPreviews.fetchResource(STORY, 1024)).toMatchObject({
      type: 'text/html',
      url: 'https://www.news.example.com/story',
    });
  });

  it.each([
    ['a public host on a non-default port', 'https://img.example.net:8443/og.png'],
    ['a public IPv6 address', 'https://[2606:4700::1111]/og.png'],
  ])('an image the page chose that a CDN redirects to %s is used', async (_n, final) => {
    stub(final, () => new Response(PNG, { headers: { 'content-type': 'image/png' } }));
    const image = await browserPreviews.fetchImage(account, CDN, {
      maxBytes: 1024,
      tab: null,
      pageUrl: STORY,
      server: false,
    });
    expect(image).not.toBeNull();
  });

  it('a page the user saved at a private address may redirect on the same network', async () => {
    stub(
      'http://192.168.1.1/login',
      () => new Response('<title>Router</title>', { headers: { 'content-type': 'text/html' } }),
    );
    expect(await browserPreviews.fetchResource(ROUTER, 1024)).toMatchObject({
      url: 'http://192.168.1.1/login',
    });
  });

  it.each([
    ['without a tab', null],
    ['in a tab', { id: 7, windowId: 3, url: STORY, title: 'Story' } as browser.tabs.Tab],
  ])('%s: an image the page chose that ends at a private address is not used', async (_n, t) => {
    stub(
      'http://192.168.1.1/cam.png',
      () => new Response(PNG, { headers: { 'content-type': 'image/png' } }),
    );
    const image = await browserPreviews.fetchImage(account, CDN, {
      maxBytes: 1024,
      tab: t,
      pageUrl: STORY,
      server: false,
    });
    expect(image).toBeNull();
  });
});

describe('fetch-url for a preview image keeps the cap', () => {
  it('stops reading the download at maxBytes', async () => {
    const CDN = 'https://cdn.example.com/og.png';
    const big = endless(64);
    vi.stubGlobal('browser', {
      permissions: { contains: vi.fn(async () => false) },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === CDN) return new Response('', { status: 403 });
        if (url.endsWith('/functions/v1/fetch-url')) {
          return new Response(
            JSON.stringify({
              bucket: 'originals',
              storage_path: 'u1/abc',
              sha256: 'abc',
              bytes: 1024,
              mime: 'image/png',
            }),
          );
        }
        return big.res;
      }),
    );
    const download = vi.fn(async () => new Blob([PNG]));
    const serverAccount = {
      userId: 'u1',
      env: { online: () => true, supabaseUrl: 'http://stack.test', anonKey: 'anon' },
      sessionState: async () => 'valid',
      tokens: { accessToken: async () => 'token' },
      blobs: { signedUrl: async () => 'http://stack.test/storage/v1/object/sign/x', download },
    } as unknown as Account;
    const image = await browserPreviews.fetchImage(serverAccount, CDN, {
      maxBytes: 4096,
      tab: null,
      pageUrl: 'https://news.example.com/story',
      server: true,
    });
    expect(image).toBeNull();
    expect(download).not.toHaveBeenCalled();
    expect(big.pulled.count).toBeLessThanOrEqual(8);
    expect(big.pulled.cancelled).toBe(true);
  });
});

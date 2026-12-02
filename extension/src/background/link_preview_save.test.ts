// vitest:link_preview_save (WP-10.12, LIB-15, CAP-03; ADR-0013 §2): website previews on the save
// paths, on a local account with the browser faked. A page save (popup bookmark, "Save for
// later", "Save for reading") writes the head fields at once, takes the screenshot before the
// HUD shows, then the screenshot, preview and icon assets with the screenshot as the cover; the
// homepage fills what the page lacks; the option turns the screenshot off; "Save link for later"
// asks link-preview; old bookmarks on granted hosts are filled a few at a time and marked checked
// only once the outcome is final; a failure at any step never blocks or undoes the save, and an
// image that fails gives way to the next one.
import { readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as save from '../acquire/save';
import { nodeCanvas } from '../blob/test-canvas';
import type { CanvasBackend } from '../blob/thumbnail';
import { saveForReading } from '../content/reading/save';
import { readPageHead, type PageHead } from '../content/page_meta';
import { bookmarkPage } from '../popup/bookmark';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack } from '../sync/testing/stack';
import { Feedback, type FeedbackApi } from './feedback';
import {
  BACKFILL_PER_RUN,
  BACKFILL_RETRY_MS,
  BACKFILL_TRIES,
  HEAD_TIMEOUT_MS,
  LINK_PREVIEW_TIMEOUT_MS,
  LinkPreviews,
  SCREENSHOT_MAX_WIDTH,
  type AssetMeta,
  type PreviewBrowser,
  type ServerPreview,
} from './link_preview';
import type { Logger } from './log';
import { MenuSaves } from './menu_saves';

// An image whose preparation throws (a decoder crash), to show the next candidate is tried.
vi.mock('../acquire/save', async (original) => {
  const real = await original<typeof save>();
  return {
    ...real,
    prepareImage: (bytes: Uint8Array, mime: string, backend?: CanvasBackend) =>
      mime === 'image/x-crash'
        ? Promise.reject(new Error('decoder crashed'))
        : real.prepareImage(bytes, mime, backend),
  };
});

const FIXTURES = new URL('../content/fixtures/page_meta/', import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), 'utf8');

const NEWS = 'https://www.harbourledger.example/business/2026/nov/07/walnut-prices-mills-close';
const NEWS_IMAGE =
  'https://i.harbourledger.example/img/media/9f2c/master/2400.jpg?width=1200&quality=85&auto=format&fit=crop&s=4be1';
const NEWS_ICON =
  'https://assets.harbourledger.example/static/frontend/icons/homescreen/apple-touch-icon-180.png';
const BARE = 'https://ledgerly.example/changelog/2026-11';

type Row = Record<string, unknown>;

afterEach(() => vi.unstubAllGlobals());

async function png(width: number, height: number, color = '#3366aa'): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(await canvas.encode('png'));
}

async function jpeg(width: number, height: number): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fafafa';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#202020';
  ctx.fillRect(40, 40, width / 2, 60);
  return new Uint8Array(await canvas.encode('jpeg', 85));
}

/** What readPageHead sends for a page. */
function headOf(html: string, url: string, width = 1280, dpr = 2): PageHead {
  const window = new JSDOM(html, { url }).window;
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('devicePixelRatio', dpr);
  try {
    return readPageHead();
  } finally {
    vi.unstubAllGlobals();
  }
}

/** A page without a site name, description or icon (the homepage has them). */
const BARE_PAGE = `<!doctype html><html><head><title>November changelog</title>
  <meta property="og:image" content="/og/changelog.png"></head><body></body></html>`;

interface Fake {
  browser: PreviewBrowser;
  order: string[];
  captures: { windowId: number; scale: number | null }[];
  resources: string[];
  /** Resources read as URLs the page chose (`fromPage`). */
  pageChosen: string[];
  images: string[];
  /** Each image fetch: the tab its in-page routes may use and the page it is for. */
  imageCalls: { url: string; tab: number | null; pageUrl: string }[];
  server: string[];
  /** The item id each server call sent (WP-10.39). */
  serverItems: (string | null)[];
  /** Objects read back from Storage (sha256). */
  downloads: string[];
  /** Each host permission check (the URL asked about). */
  grants: string[];
}

interface FakeOptions {
  heads?: Record<number, PageHead | 'throw' | 'hang'>;
  shot?: Uint8Array | 'throw' | null;
  screenshots?: boolean;
  /** 'offline': the request fails on the network (worth a retry). */
  resources?: Record<string, { text: string; type: string } | 'offline'>;
  images?: Record<string, Uint8Array | 'throw' | { bytes: Uint8Array; mime: string }>;
  granted?: (url: string) => boolean;
  /** What the browser's granted host permissions are now (they change when the user grants). */
  permissionsKey?: () => string;
  server?: (url: string) => ServerPreview | { error: string };
  stored?: Record<string, Uint8Array>;
}

function fake(options: FakeOptions): Fake {
  const order: string[] = [];
  const captures: Fake['captures'] = [];
  const resources: string[] = [];
  /** Resources read as URLs the page chose (`fromPage`). */
  const pageChosen: string[] = [];
  const images: string[] = [];
  const imageCalls: Fake['imageCalls'] = [];
  const server: string[] = [];
  const serverItems: (string | null)[] = [];
  const downloads: string[] = [];
  const grants: string[] = [];
  const tabs: Record<number, browser.tabs.Tab> = {};
  for (const [id, head] of Object.entries(options.heads ?? {})) {
    if (typeof head === 'object') {
      tabs[Number(id)] = {
        id: Number(id),
        windowId: 3,
        url: head.url,
        title: head.title,
        active: true,
      } as browser.tabs.Tab;
    } else if (head === 'throw') {
      // A tab the extension may not read: its address is not reported.
      tabs[Number(id)] = { id: Number(id), windowId: 3, active: true } as browser.tabs.Tab;
    }
  }
  const browser: PreviewBrowser = {
    tab: async (tabId) => tabs[tabId] ?? null,
    readHead: async (tabId) => {
      order.push('head');
      const head = options.heads?.[tabId];
      if (head === 'throw') throw new Error('Missing host permission for the tab');
      if (head === 'hang') return new Promise<PageHead | null>(() => {});
      return head ?? null;
    },
    isShown: async () => true,
    capture: async (windowId, scale) => {
      order.push('capture');
      captures.push({ windowId, scale });
      if (options.shot === 'throw') throw new Error('capture failed');
      return options.shot ?? null;
    },
    screenshotsOn: async () => options.screenshots ?? true,
    fetchResource: async (url, _maxBytes, read) => {
      resources.push(url);
      if (read?.fromPage) pageChosen.push(url);
      const r = options.resources?.[url];
      if (r === 'offline') throw new Error('network');
      return r ? { bytes: new TextEncoder().encode(r.text), type: r.type, url } : null;
    },
    fetchImage: async (_account, url, { tab, pageUrl }) => {
      images.push(url);
      imageCalls.push({ url, tab: tab?.id ?? null, pageUrl });
      const image = options.images?.[url];
      if (image === 'throw') throw new Error('image route failed');
      if (!image) return null;
      const { bytes, mime } =
        image instanceof Uint8Array ? { bytes: image, mime: 'image/png' } : image;
      return { bytes, mime, acquisition: 'background_fetch', url };
    },
    granted: async (url) => {
      grants.push(url);
      return options.granted?.(url) ?? false;
    },
    permissionsKey: async () => options.permissionsKey?.() ?? '',
    parse: (html) => new JSDOM(html).window.document,
    canvas: nodeCanvas,
    linkPreview: async (_account, url, itemId) => {
      server.push(url);
      serverItems.push(itemId ?? null);
      return options.server?.(url) ?? { error: 'server_502' };
    },
    download: async (_account, asset) => {
      downloads.push(asset.sha256);
      const bytes = options.stored?.[asset.sha256];
      if (!bytes) throw new Error('not stored');
      return bytes;
    },
  };
  return {
    browser,
    order,
    captures,
    resources,
    pageChosen,
    images,
    imageCalls,
    server,
    serverItems,
    downloads,
    grants,
  };
}

const log: Logger = { log: () => undefined };

function setup(options: FakeOptions) {
  const device = new SimDevice(new TestStack(), `link-preview-${uuid7()}`, 'firefox');
  device.online = false;
  const f = fake(options);
  const events: string[] = [];
  const recording: Logger = { log: (_level, _area, event) => void events.push(event) };
  const clock = { ms: Date.parse('2026-11-07T12:00:00.000Z') };
  const previews = new LinkPreviews({
    log: recording,
    sync: () => undefined,
    browser: f.browser,
    now: () => clock.ms,
  });
  return { device, previews, events, clock, ...f };
}

async function assetsOf(account: Account, itemId: string): Promise<Row[]> {
  return (await account.store.rowsOfItem('assets', itemId)).filter((a) => !a.deleted_at);
}

const byRole = (assets: Row[], role: string) => assets.filter((a) => a.role === role);

describe('page saves', () => {
  it('popup bookmark: head fields at once, then screenshot, preview and icon; the screenshot is the cover', async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({
      heads: { 7: head },
      shot: await jpeg(2560, 1440),
      images: { [NEWS_IMAGE]: await png(1200, 630), [NEWS_ICON]: await png(180, 180, '#052962') },
    });
    const saved = await bookmarkPage(
      s.device.install,
      { cmd: 'bookmarkPage', url: NEWS, title: head.title, tabId: 7 },
      s.previews,
    );
    expect(saved.created).toBe(true);
    const account = await s.device.install.captureTarget();
    const item = (await account.store.row('items', saved.itemId))!;
    expect(item).toMatchObject({
      type: 'bookmark',
      title: 'Walnut prices climb as mills close | Business | The Harbour Ledger',
      source_title: 'Walnut prices climb as mills close | Business | The Harbour Ledger',
      source_description: expect.stringMatching(/^Three of the region's last hardwood mills/),
      source_site_name: 'The Harbour Ledger',
      source_theme_color: '#052962',
      preview_checked_at: expect.any(String),
    });
    // The screenshot was taken before the save returned: scale fits 1600 px of a 1280 px view.
    expect(s.captures).toEqual([{ windowId: 3, scale: SCREENSHOT_MAX_WIDTH / 1280 }]);

    const outcome = await s.previews.idle();
    expect(outcome).toEqual([
      { screenshot: true, preview: true, icon: true, homepage: false, manifest: false },
    ]);
    const assets = await assetsOf(account, saved.itemId);
    const [shot] = byRole(assets, 'screenshot');
    expect(shot).toMatchObject({
      acquisition: 'screenshot',
      mime: 'image/jpeg',
      width: SCREENSHOT_MAX_WIDTH,
      height: 900,
      bucket: 'originals',
      state: 'pending_upload',
    });
    // The captured copy was wider than 1600 px, so the stored one is downscaled.
    const stored = await account.store.getBytes(shot.id as string);
    expect((await loadImage(Buffer.from(stored!))).width).toBe(SCREENSHOT_MAX_WIDTH);
    expect(byRole(assets, 'preview')).toEqual([
      expect.objectContaining({
        source_image_url: NEWS_IMAGE,
        acquisition: 'background_fetch',
        width: 1200,
        height: 630,
        bucket: 'derived',
      }),
    ]);
    expect(byRole(assets, 'icon')).toEqual([
      expect.objectContaining({ source_image_url: NEWS_ICON, width: 180, bucket: 'derived' }),
    ]);
    // One thumbnail: the cover's. The preview and icon never become the card image.
    expect(byRole(assets, 'thumbnail')).toHaveLength(1);
    expect((await account.store.row('items', saved.itemId))!.cover_asset_id).toBe(shot.id);
    // No homepage: the page had a name, a description and icons.
    expect(s.resources).toEqual([]);
    expect(s.images).toEqual([NEWS_IMAGE, NEWS_ICON]);
    s.device.install.close();
  });

  it('Save for later: the screenshot comes before the HUD; the homepage fills what the page lacks', async () => {
    const head = headOf(BARE_PAGE, BARE, 1440, 1);
    const s = setup({
      heads: { 9: head },
      shot: await jpeg(1440, 900),
      resources: {
        'https://ledgerly.example/': { text: fixture('saas_home.html'), type: 'text/html' },
        'https://ledgerly.example/site.webmanifest': {
          text: fixture('site.webmanifest'),
          type: 'application/manifest+json',
        },
      },
      images: {
        'https://ledgerly.example/og/changelog.png': await png(1200, 630),
        'https://ledgerly.example/apple-touch-icon.png': await png(180, 180),
      },
    });
    const feedback = new Feedback({
      scripting: {
        executeScript: vi.fn(async () => {
          s.order.push('hud');
          return [];
        }),
      } as unknown as FeedbackApi['scripting'],
      action: {} as FeedbackApi['action'],
      i18n: { getMessage: (key: string) => key },
    });
    const menus = new MenuSaves({
      install: async () => s.device.install,
      log,
      sync: () => undefined,
      feedback,
      saveForReading: () => Promise.reject(new Error('not used')),
      previews: s.previews,
    });
    const tab = { id: 9, windowId: 3, url: BARE, title: head.title } as browser.tabs.Tab;
    const itemId = (await menus.saveForLater(tab))!;
    // The HUD is one injection of its script, then one of its state.
    expect([...new Set(s.order)]).toEqual(['head', 'capture', 'hud']);
    // 1440 px wide at 1x: no downscale needed, the scale stays 1.
    expect(s.captures).toEqual([{ windowId: 3, scale: 1 }]);

    const account = await s.device.install.captureTarget();
    expect(await account.store.row('items', itemId)).toMatchObject({
      title: 'November changelog',
      source_site_name: null,
      preview_checked_at: expect.any(String),
    });
    expect(await s.previews.idle()).toEqual([
      { screenshot: true, preview: true, icon: true, homepage: true, manifest: false },
    ]);
    expect(await account.store.row('items', itemId)).toMatchObject({
      source_site_name: 'Ledgerly',
      source_description:
        'Ledgerly is the planning tool for product teams. Issues, projects and roadmaps in one fast app.',
      source_theme_color: '#f7f8f8',
    });
    expect(s.resources).toEqual(['https://ledgerly.example/']);
    const assets = await assetsOf(account, itemId);
    expect(byRole(assets, 'icon')[0]).toMatchObject({
      source_image_url: 'https://ledgerly.example/apple-touch-icon.png',
    });
    // The page's own og:image is the preview; the homepage's is never used for it.
    expect(byRole(assets, 'preview')[0]).toMatchObject({
      source_image_url: 'https://ledgerly.example/og/changelog.png',
    });
    expect(byRole(assets, 'screenshot')[0]).toMatchObject({ width: 1440 });

    // A second click reuses the bookmark and takes no second screenshot.
    await menus.saveForLater(tab);
    expect(s.captures).toHaveLength(1);
    s.device.install.close();
  });

  it('with the option off there is no screenshot: the preview is the cover, the manifest gives the icon', async () => {
    const s = setup({
      heads: {
        4: headOf(
          `<head><title>Walnut</title><meta name="description" content="Notes">
           <meta property="og:site_name" content="Field Notes">
           <meta property="og:image" content="https://cdn.fieldnotes.example/w.png">
           <link rel="icon" href="/favicon.ico"><link rel="manifest" href="/app.webmanifest"></head>`,
          'https://fieldnotes.example/walnut',
        ),
      },
      screenshots: false,
      shot: await jpeg(800, 600),
      resources: {
        'https://fieldnotes.example/app.webmanifest': {
          text: JSON.stringify({ icons: [{ src: '/i/512.png', sizes: '512x512' }] }),
          type: 'application/manifest+json',
        },
      },
      images: {
        'https://cdn.fieldnotes.example/w.png': await png(600, 400),
        'https://fieldnotes.example/i/512.png': await png(512, 512),
      },
    });
    const saved = await bookmarkPage(
      s.device.install,
      { cmd: 'bookmarkPage', url: 'https://fieldnotes.example/walnut', title: 'Walnut', tabId: 4 },
      s.previews,
    );
    expect(s.captures).toEqual([]);
    expect(await s.previews.idle()).toEqual([
      { screenshot: false, preview: true, icon: true, homepage: false, manifest: true },
    ]);
    const account = await s.device.install.captureTarget();
    const assets = await assetsOf(account, saved.itemId);
    expect(byRole(assets, 'screenshot')).toEqual([]);
    const [preview] = byRole(assets, 'preview');
    expect((await account.store.row('items', saved.itemId))!.cover_asset_id).toBe(preview.id);
    expect(byRole(assets, 'thumbnail')).toHaveLength(1);
    expect(byRole(assets, 'icon')[0]).toMatchObject({
      source_image_url: 'https://fieldnotes.example/i/512.png',
    });
    // The page named its manifest: it is read as a URL the page chose (public addresses only).
    expect(s.pageChosen).toEqual(['https://fieldnotes.example/app.webmanifest']);
    // No screenshot, but the images still come through the tab, for the page.
    expect(s.imageCalls).toEqual([
      {
        url: 'https://cdn.fieldnotes.example/w.png',
        tab: 4,
        pageUrl: 'https://fieldnotes.example/walnut',
      },
      {
        url: 'https://fieldnotes.example/i/512.png',
        tab: 4,
        pageUrl: 'https://fieldnotes.example/walnut',
      },
    ]);
    s.device.install.close();
  });

  it('a read without a screenshot (a video) still finds the tab; a tab on another page gives none', async () => {
    const url = 'https://fieldnotes.example/walnut';
    // No account: the read happens before the save.
    const f = fake({ heads: { 4: headOf('<head><title>Walnut</title></head>', url) } });
    const previews = new LinkPreviews({ log, sync: () => undefined, browser: f.browser });
    const read = await previews.readPage(4, url, { screenshot: false });
    expect(read.tab?.id).toBe(4);
    expect(read.meta?.title).toBe('Walnut');
    expect(f.captures).toEqual([]);
    const moved = await previews.readPage(4, 'https://fieldnotes.example/other', {
      screenshot: false,
    });
    expect(moved).toMatchObject({ tab: null, meta: null, shot: null });
  });

  it('an image that fails to prepare gives way to the next one', async () => {
    const url = 'https://fieldnotes.example/walnut';
    const s = setup({
      heads: {
        4: headOf(
          `<head><title>Walnut</title><meta property="og:site_name" content="Field Notes">
           <meta name="description" content="Notes"><link rel="icon" href="/i.png" sizes="96x96">
           <meta property="og:image" content="https://cdn.fieldnotes.example/a.png">
           <meta property="og:image" content="https://cdn.fieldnotes.example/b.png"></head>`,
          url,
        ),
      },
      screenshots: false,
      images: {
        'https://cdn.fieldnotes.example/a.png': {
          bytes: await png(600, 400),
          mime: 'image/x-crash',
        },
        'https://cdn.fieldnotes.example/b.png': await png(640, 400),
        'https://fieldnotes.example/i.png': await png(96, 96),
      },
    });
    const saved = await bookmarkPage(
      s.device.install,
      { cmd: 'bookmarkPage', url, title: 'Walnut', tabId: 4 },
      s.previews,
    );
    expect(await s.previews.idle()).toEqual([
      { screenshot: false, preview: true, icon: true, homepage: false, manifest: false },
    ]);
    const account = await s.device.install.captureTarget();
    expect(byRole(await assetsOf(account, saved.itemId), 'preview')).toEqual([
      expect.objectContaining({ source_image_url: 'https://cdn.fieldnotes.example/b.png' }),
    ]);
    s.device.install.close();
  });

  it('Save for reading: the article gets the head fields and the screenshot', async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({ heads: { 5: head }, shot: await jpeg(1600, 900) });
    const tab = { id: 5, windowId: 3, url: NEWS, title: head.title } as browser.tabs.Tab;
    // The Readability script cannot run here: the server extracts the article from the URL.
    const saved = await saveForReading(s.device.install, tab, s.previews);
    expect(saved).toMatchObject({ type: 'article', snapshotId: null });
    const account = await s.device.install.captureTarget();
    expect(await account.store.row('items', saved.itemId)).toMatchObject({
      type: 'article',
      source_site_name: 'The Harbour Ledger',
      preview_checked_at: expect.any(String),
    });
    expect(await s.previews.idle()).toEqual([
      { screenshot: true, preview: false, icon: false, homepage: false, manifest: false },
    ]);
    const assets = await assetsOf(account, saved.itemId);
    expect((await account.store.row('items', saved.itemId))!.cover_asset_id).toBe(
      byRole(assets, 'screenshot')[0].id,
    );
    s.device.install.close();
  });

  it('a failure never blocks or undoes the save', async () => {
    // The head cannot be read, the screenshot fails, every image route throws.
    const s = setup({
      heads: { 2: 'throw' },
      shot: 'throw',
      images: { 'https://plain.example/favicon.ico': 'throw' },
    });
    const saved = await bookmarkPage(
      s.device.install,
      { cmd: 'bookmarkPage', url: 'https://plain.example/a', title: 'Plain', tabId: 2 },
      s.previews,
    );
    const account = await s.device.install.captureTarget();
    expect(await account.store.row('items', saved.itemId)).toMatchObject({
      type: 'bookmark',
      title: 'Plain',
      preview_checked_at: expect.any(String),
      deleted_at: null,
    });
    expect(await s.previews.idle()).toEqual([
      { screenshot: false, preview: false, icon: false, homepage: false, manifest: false },
    ]);
    expect(await assetsOf(account, saved.itemId)).toEqual([]);
    expect(s.events).toEqual(
      expect.arrayContaining(['preview_head_unread', 'preview_screenshot_failed']),
    );
    s.device.install.close();
  });

  it('a page whose head never answers is saved after the head timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const s = setup({ heads: { 3: 'hang' } });
      const saving = bookmarkPage(
        s.device.install,
        { cmd: 'bookmarkPage', url: 'https://slow.example/', title: 'Slow', tabId: 3 },
        s.previews,
      );
      await vi.advanceTimersByTimeAsync(HEAD_TIMEOUT_MS + 10);
      vi.useRealTimers();
      const saved = await saving;
      const account = await s.device.install.captureTarget();
      expect(await account.store.row('items', saved.itemId)).toMatchObject({ title: 'Slow' });
      s.device.install.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reused bookmark saved before previews existed is filled once', async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({ heads: { 7: head }, shot: await jpeg(1600, 900) });
    const account = await s.device.install.captureTarget();
    const old = uuid7();
    await account.write('items', old, { type: 'bookmark', title: 'Old', source_url: NEWS });
    const saved = await bookmarkPage(
      s.device.install,
      { cmd: 'bookmarkPage', url: NEWS, title: head.title, tabId: 7 },
      s.previews,
    );
    expect(saved).toMatchObject({ itemId: old, created: false });
    await s.previews.idle();
    expect(await account.store.row('items', old)).toMatchObject({
      title: 'Old',
      source_site_name: 'The Harbour Ledger',
      preview_checked_at: expect.any(String),
    });
    expect(byRole(await assetsOf(account, old), 'screenshot')).toHaveLength(1);
    await bookmarkPage(
      s.device.install,
      { cmd: 'bookmarkPage', url: NEWS, title: head.title, tabId: 7 },
      s.previews,
    );
    expect(s.captures).toHaveLength(1);
    s.device.install.close();
  });
});

describe('listing saves (WP-10.58)', () => {
  /** MenuSaves whose HUD injections are recorded in `order`; the page HTML cannot be read. */
  function listingMenus(s: ReturnType<typeof setup>) {
    vi.stubGlobal('browser', {
      scripting: {
        executeScript: async () => {
          throw new Error('Missing host permission for the tab');
        },
      },
    });
    const feedback = new Feedback({
      scripting: {
        executeScript: vi.fn(async () => {
          s.order.push('hud');
          return [];
        }),
      } as unknown as FeedbackApi['scripting'],
      action: {} as FeedbackApi['action'],
      i18n: { getMessage: (key: string) => key },
    });
    return new MenuSaves({
      install: async () => s.device.install,
      log,
      sync: () => undefined,
      feedback,
      saveForReading: () => Promise.reject(new Error('not used')),
      previews: s.previews,
    });
  }

  it('"Save item" on a page with no listing photo: the screenshot, before the HUD, is the cover', async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({
      heads: { 7: head },
      shot: await jpeg(1600, 900),
      images: { [NEWS_IMAGE]: await png(1200, 630), [NEWS_ICON]: await png(180, 180) },
    });
    const menus = listingMenus(s);
    const tab = { id: 7, windowId: 3, url: NEWS, title: head.title } as browser.tabs.Tab;
    const itemId = (await menus.saveItem(tab))!;
    expect([...new Set(s.order)]).toEqual(['head', 'capture', 'hud']);
    const account = await s.device.install.captureTarget();
    expect(await account.store.row('items', itemId)).toMatchObject({
      type: 'product',
      source_site_name: 'The Harbour Ledger',
      preview_checked_at: expect.any(String),
    });
    expect(await s.previews.idle()).toEqual([
      { screenshot: true, preview: true, icon: true, homepage: false, manifest: false },
    ]);
    const [shot] = byRole(await assetsOf(account, itemId), 'screenshot');
    expect((await account.store.row('items', itemId))!.cover_asset_id).toBe(shot.id);
    s.device.install.close();
  });

  it('the screenshot option off: a listing save takes none', async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({ heads: { 7: head }, shot: await jpeg(1600, 900), screenshots: false });
    const menus = listingMenus(s);
    const tab = { id: 7, windowId: 3, url: NEWS, title: head.title } as browser.tabs.Tab;
    const itemId = (await menus.saveItem(tab))!;
    await s.previews.idle();
    expect(s.captures).toEqual([]);
    const account = await s.device.install.captureTarget();
    expect(byRole(await assetsOf(account, itemId), 'screenshot')).toEqual([]);
    s.device.install.close();
  });

  it('reopening the popup on an older listing with no picture heals it once', async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({ heads: { 7: head }, shot: await jpeg(1600, 900) });
    const menus = listingMenus(s);
    const account = await s.device.install.captureTarget();
    const old = uuid7();
    await account.write('items', old, { type: 'product', title: 'VARIA', source_url: NEWS });
    const tab = { id: 7, windowId: 3, url: NEWS, title: head.title } as browser.tabs.Tab;
    expect(await menus.saveListingFromPopup(tab)).toEqual({ itemId: old, created: false });
    await s.previews.idle();
    const [shot] = byRole(await assetsOf(account, old), 'screenshot');
    expect((await account.store.row('items', old))!.cover_asset_id).toBe(shot.id);
    expect(await account.store.row('items', old)).toMatchObject({ title: 'VARIA' });
    // It has a picture now: no second screenshot.
    await menus.saveListingFromPopup(tab);
    expect(s.captures).toHaveLength(1);
    s.device.install.close();
  });

  it("a listing's own photo stays the cover; the screenshot is kept beside it", async () => {
    const head = headOf(fixture('news_article.html'), NEWS);
    const s = setup({ heads: { 7: head }, shot: await jpeg(1600, 900) });
    const account = await s.device.install.captureTarget();
    const itemId = uuid7();
    await account.write('items', itemId, { type: 'product', title: 'Lamp', source_url: NEWS });
    const photo = await save.attachImage(account, itemId, {
      prepared: await save.prepareImage(await png(800, 800), 'image/png', nodeCanvas),
      role: 'original',
      acquisition: 'background_fetch',
      sourceImageUrl: 'https://shop.example/lamp.png',
    });
    expect(await s.previews.lacksPicture(account, itemId)).toBe(false);
    s.previews.start(account, itemId, await s.previews.readPage(7, NEWS));
    await s.previews.idle();
    expect(byRole(await assetsOf(account, itemId), 'screenshot')).toHaveLength(1);
    expect((await account.store.row('items', itemId))!.cover_asset_id).toBe(photo);
    s.device.install.close();
  });
});

describe('Save link for later', () => {
  const asset = async (role: 'preview' | 'icon', url: string, bytes: Uint8Array) => {
    const { sha256Hex } = await import('../blob/sha256');
    const sha = await sha256Hex(bytes);
    return {
      meta: {
        role,
        acquisition: 'server_fetch',
        bucket: 'derived',
        storage_path: `user/${sha}`,
        sha256: sha,
        bytes: bytes.length,
        mime: 'image/png',
        width: 10,
        height: 10,
        source_image_url: url,
        final_url: url,
      } satisfies AssetMeta,
      bytes,
    };
  };

  it('writes what link-preview returns: fields, preview and icon; the link text stays the source title', async () => {
    const preview = await asset('preview', 'https://cdn.example/og.png', await png(1200, 630));
    const icon = await asset('icon', 'https://example.org/icon.png', await png(64, 64));
    const s = setup({
      server: () => ({
        title: 'Care guide for walnut tables',
        description: 'Oil twice a year.',
        siteName: 'Example Org',
        themeColor: '#123456',
        canonical: 'https://example.org/care',
        preview: preview.meta,
        icon: icon.meta,
      }),
      stored: { [preview.meta.sha256]: preview.bytes, [icon.meta.sha256]: icon.bytes },
    });
    const account = await s.device.install.captureTarget();
    for (const a of [preview, icon]) a.meta.storage_path = `${account.userId}/${a.meta.sha256}`;
    const itemId = uuid7();
    await account.write('items', itemId, {
      type: 'link',
      title: null,
      source_url: 'https://example.org/care?utm=x',
      source_title: 'care guide',
    });
    const outcome = await s.previews.saveLink(account, itemId, 'https://example.org/care?utm=x');
    expect(outcome).toEqual({ preview: true, icon: true });
    expect(s.server).toEqual(['https://example.org/care?utm=x']);
    expect(await account.store.row('items', itemId)).toMatchObject({
      title: 'Care guide for walnut tables',
      source_title: 'care guide',
      source_description: 'Oil twice a year.',
      source_site_name: 'Example Org',
      source_theme_color: '#123456',
      preview_checked_at: expect.any(String),
    });
    const assets = await assetsOf(account, itemId);
    expect(byRole(assets, 'preview')[0]).toMatchObject({
      acquisition: 'server_fetch',
      bucket: 'derived',
      sha256: preview.meta.sha256,
      source_image_url: 'https://cdn.example/og.png',
      width: 1200,
    });
    expect(byRole(assets, 'icon')[0]).toMatchObject({ sha256: icon.meta.sha256 });
    // A link has no screenshot: its preview is the cover.
    expect((await account.store.row('items', itemId))!.cover_asset_id).toBe(
      byRole(assets, 'preview')[0].id,
    );
    s.device.install.close();
  });

  it('does not copy or upload again what link-preview already stored; only the cover is read back for its thumbnail', async () => {
    const preview = await asset('preview', 'https://cdn.example/og.png', await png(1200, 630));
    const icon = await asset('icon', 'https://example.org/icon.png', await png(64, 64));
    const s = setup({
      server: () => ({
        title: null,
        description: null,
        siteName: null,
        themeColor: null,
        canonical: null,
        preview: preview.meta,
        icon: icon.meta,
      }),
      stored: { [preview.meta.sha256]: preview.bytes, [icon.meta.sha256]: icon.bytes },
    });
    const account = await s.device.install.captureTarget();
    for (const a of [preview, icon]) a.meta.storage_path = `${account.userId}/${a.meta.sha256}`;
    const itemId = uuid7();
    await account.write('items', itemId, { type: 'link', source_url: 'https://example.org/a' });
    expect(await s.previews.saveLink(account, itemId, 'https://example.org/a')).toEqual({
      preview: true,
      icon: true,
    });
    const assets = await assetsOf(account, itemId);
    const [p] = byRole(assets, 'preview');
    const [i] = byRole(assets, 'icon');
    const [thumb] = byRole(assets, 'thumbnail');
    expect(p).toMatchObject({ storage_path: preview.meta.storage_path, state: 'pending_upload' });
    expect(i).toMatchObject({
      storage_path: icon.meta.storage_path,
      bytes: icon.bytes.length,
      width: 10,
      state: 'pending_upload',
    });
    // The objects are in Storage: no local copy, and the upload queue only verifies them.
    expect(await account.store.hasBytes(p.id as string)).toBe(false);
    expect(await account.store.hasBytes(i.id as string)).toBe(false);
    const queued = (await account.store.uploads()).map((u) => u.assetId);
    expect(queued).toEqual(expect.arrayContaining([p.id, i.id, thumb.id]));
    // The thumbnail is new: it is held and uploaded.
    expect(await account.store.hasBytes(thumb.id as string)).toBe(true);
    // The icon is never the cover: it is not downloaded.
    expect(s.downloads).toEqual([preview.meta.sha256]);
    s.device.install.close();
  });

  it('a cover deleted while the reply is written still gets the preview with its thumbnail (phase-7, phase-8 V5)', async () => {
    // Phase 7: the cover check ran before the write, so a cover that went meanwhile made the
    // preview the cover with no thumbnail and no dominant color. Phase 8: the write decides in
    // its transaction, and reads the preview back only when it becomes the cover.
    const preview = await asset('preview', 'https://cdn.example/og.png', await png(1200, 630));
    const s = setup({
      server: () => ({
        title: null,
        description: null,
        siteName: null,
        themeColor: null,
        canonical: null,
        preview: preview.meta,
        icon: null,
      }),
      stored: { [preview.meta.sha256]: preview.bytes },
    });
    const account = await s.device.install.captureTarget();
    preview.meta.storage_path = `${account.userId}/${preview.meta.sha256}`;
    const itemId = uuid7();
    const coverId = uuid7();
    await account.write('items', itemId, { type: 'link', source_url: 'https://example.org/b' });
    await account.attachAsset(itemId, coverId, 'original', await png(400, 300), {
      fields: { width: 400, height: 300 },
      cover: true,
    });
    const row = account.store.row.bind(account.store);
    let gone = false;
    account.store.row = (async (entity: string, id: string) => {
      if (!gone && entity === 'assets' && id === coverId) {
        // The user deletes the cover just as the reply is written.
        gone = true;
        await account.delete('assets', coverId);
      }
      return row(entity, id);
    }) as typeof account.store.row;
    expect(await s.previews.saveLink(account, itemId, 'https://example.org/b')).toEqual({
      preview: true,
      icon: false,
    });
    account.store.row = row;
    const assets = await assetsOf(account, itemId);
    const [p] = byRole(assets, 'preview');
    expect((await account.store.row('items', itemId))!.cover_asset_id).toBe(p.id);
    expect(byRole(assets, 'thumbnail').length).toBeGreaterThan(0);
    expect(s.downloads).toEqual([preview.meta.sha256]);
    s.device.install.close();
  });

  it('a preview and icon whose objects were lost are looked up again and replaced (phase-8 R2)', async () => {
    // The upload found neither bytes nor object (Storage GC ran while the rows waited in the
    // outbox): both are failed, the cover is cleared and so is preview_checked_at. The next
    // lookup must not take the failed rows for a preview and an icon the item already has.
    const preview = await asset('preview', 'https://cdn.example/og.png', await png(1200, 630));
    const icon = await asset('icon', 'https://example.org/icon.png', await png(64, 64));
    const s = setup({
      server: () => ({
        title: null,
        description: null,
        siteName: null,
        themeColor: null,
        canonical: null,
        preview: preview.meta,
        icon: icon.meta,
      }),
      stored: { [preview.meta.sha256]: preview.bytes, [icon.meta.sha256]: icon.bytes },
    });
    const account = await s.device.install.captureTarget();
    for (const a of [preview, icon]) a.meta.storage_path = `${account.userId}/${a.meta.sha256}`;
    const itemId = uuid7();
    await account.write('items', itemId, { type: 'link', source_url: 'https://example.org/c' });
    const lost: string[] = [];
    for (const role of ['preview', 'icon'] as const) {
      const id = uuid7();
      lost.push(id);
      await account.write('assets', id, {
        ...save.assetRow(
          account,
          itemId,
          role,
          'server_fetch',
          {
            mime: 'image/png',
            sha256: 'f'.repeat(64),
            width: 10,
            height: 10,
            size: 99,
          },
          null,
        ),
        state: 'failed',
      });
    }
    // A cover left on a failed preview (an older device) is no cover either.
    await account.write('items', itemId, { cover_asset_id: lost[0] });
    expect(await s.previews.saveLink(account, itemId, 'https://example.org/c')).toEqual({
      preview: true,
      icon: true,
    });
    const assets = (await assetsOf(account, itemId)).filter((a) => a.state !== 'failed');
    const [p] = byRole(assets, 'preview');
    expect(p).toMatchObject({ sha256: preview.meta.sha256 });
    expect(byRole(assets, 'icon')[0]).toMatchObject({ sha256: icon.meta.sha256 });
    expect((await account.store.row('items', itemId))!.cover_asset_id).toBe(p.id);
    expect(byRole(assets, 'thumbnail').length).toBeGreaterThan(0);
    s.device.install.close();
  });

  it('a refused address is checked once; no session, no network, no answer in time or no function leaves it for later', async () => {
    const s = setup({
      server: (url) =>
        url.includes('hibid')
          ? { error: 'server_403 denied_host' }
          : url.includes('slow')
            ? { error: 'server TimeoutError: The operation timed out.' }
            : url.includes('missing')
              ? { error: 'server_404 NOT_FOUND' }
              : { error: 'no_session' },
    });
    const account = await s.device.install.captureTarget();
    const refused = uuid7();
    const later = uuid7();
    const slow = uuid7();
    const missing = uuid7();
    for (const [id, url] of [
      [refused, 'https://hibid.com/lot/1'],
      [later, 'https://example.org/x'],
      [slow, 'https://slow.example/x'],
      [missing, 'https://missing.example/x'],
    ]) {
      await account.write('items', id, { type: 'link', source_url: url });
      await s.previews.saveLink(account, id, url);
    }
    expect((await account.store.row('items', refused))!.preview_checked_at).toEqual(
      expect.any(String),
    );
    // Unchecked, so the web library's preview queue asks again later.
    expect((await account.store.row('items', later))!.preview_checked_at ?? null).toBeNull();
    expect((await account.store.row('items', slow))!.preview_checked_at ?? null).toBeNull();
    // A 404 is the function missing (not yet deployed), not the page (WP-10.37).
    expect((await account.store.row('items', missing))!.preview_checked_at ?? null).toBeNull();
    s.device.install.close();
  });
});

describe('no repeat lookups (WP-10.39)', () => {
  it('asks nothing for a link that has a picture, an icon and a description; else sends its id', async () => {
    const s = setup({ server: () => ({ error: 'server_503' }) });
    const account = await s.device.install.captureTarget();
    const full = uuid7();
    const bare = uuid7();
    await account.write('items', full, {
      type: 'link',
      source_url: 'https://www.amazon.com/dp/B0FULL',
      source_description: 'Has words',
    });
    for (const role of ['preview', 'icon']) {
      await account.write('assets', uuid7(), {
        item_id: full,
        role,
        state: 'uploaded',
        mime: 'image/png',
        bucket: 'derived',
      });
    }
    await account.write('items', bare, {
      type: 'link',
      source_url: 'https://www.amazon.com/dp/B0',
    });
    expect(await s.previews.saveLink(account, full, 'https://www.amazon.com/dp/B0FULL')).toEqual({
      preview: true,
      icon: true,
    });
    expect(s.server).toEqual([]);
    expect((await account.store.row('items', full))!.preview_checked_at).toEqual(
      expect.any(String),
    );
    await s.previews.saveLink(account, bare, 'https://www.amazon.com/dp/B0');
    expect(s.server).toEqual(['https://www.amazon.com/dp/B0']);
    expect(s.serverItems).toEqual([bare]);
    s.device.install.close();
  });
});

describe('backfill', () => {
  it('fills a few bookmarks and links on hosts the extension may read, newest first', async () => {
    const page = (n: number) =>
      `<head><title>Page ${n}</title><meta property="og:site_name" content="Granted">
       <meta name="description" content="Number ${n}"><link rel="apple-touch-icon" href="/t.png"></head>`;
    const resources: FakeOptions['resources'] = {};
    for (let n = 0; n < 6; n++) {
      resources[`https://granted.example/${n}`] = { text: page(n), type: 'text/html' };
    }
    const s = setup({
      granted: (url) => url.startsWith('https://granted.example/'),
      resources,
      images: { 'https://granted.example/t.png': await png(120, 120) },
    });
    const account = await s.device.install.captureTarget();
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) {
      const id = uuid7();
      ids.push(id);
      await account.write('items', id, {
        type: n % 2 ? 'link' : 'bookmark',
        source_url: `https://granted.example/${n}`,
      });
    }
    const other = uuid7();
    await account.write('items', other, { type: 'bookmark', source_url: 'https://other.example/' });
    const done = uuid7();
    await account.write('items', done, {
      type: 'bookmark',
      source_url: 'https://granted.example/5',
      preview_checked_at: '2026-11-01T00:00:00.000Z',
    });
    const note = uuid7();
    await account.write('items', note, { type: 'image', source_url: 'https://granted.example/0' });
    const gone = uuid7();
    await account.write('items', gone, { type: 'link', source_url: 'https://granted.example/1' });
    await account.delete('items', gone);

    expect(await s.previews.backfill(account)).toBe(BACKFILL_PER_RUN);
    const checked = async (id: string) =>
      (await account.store.row('items', id))!.preview_checked_at ?? null;
    // Newest first: the last three granted items.
    expect(await Promise.all(ids.map(checked))).toEqual([
      null,
      null,
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]);
    expect(await account.store.row('items', ids[4])).toMatchObject({
      source_site_name: 'Granted',
      source_description: 'Number 4',
    });
    expect(byRole(await assetsOf(account, ids[4]), 'icon')).toHaveLength(1);
    // No screenshot for an old save.
    expect(byRole(await assetsOf(account, ids[4]), 'screenshot')).toEqual([]);

    expect(await s.previews.backfill(account)).toBe(2);
    expect(await s.previews.backfill(account)).toBe(0);
    for (const id of [other, note, gone]) expect(await checked(id)).toBeNull();
    expect(s.resources).not.toContain('https://other.example/');
    s.device.install.close();
  });

  it('marks an item checked only once the outcome is final, never on a network failure', async () => {
    const s = setup({
      granted: () => true,
      resources: {
        'https://granted.example/offline': 'offline',
        'https://granted.example/pdf': { text: '%PDF-1.7', type: 'application/pdf' },
      },
    });
    const account = await s.device.install.captureTarget();
    const ids: Record<string, string> = {};
    for (const name of ['offline', 'gone', 'pdf']) {
      ids[name] = uuid7();
      await account.write('items', ids[name], {
        type: 'bookmark',
        source_url: `https://granted.example/${name}`,
      });
    }
    expect(await s.previews.backfill(account)).toBe(3);
    const checked = async (id: string) =>
      (await account.store.row('items', id))!.preview_checked_at ?? null;
    // A 404 (no resource here) and a PDF will not change; the network failure may.
    expect(await checked(ids.gone)).toEqual(expect.any(String));
    expect(await checked(ids.pdf)).toEqual(expect.any(String));
    expect(await checked(ids.offline)).toBeNull();
    const tries = () => s.resources.filter((u) => u === 'https://granted.example/offline').length;
    // It waits an hour before the next try, then two.
    expect(await s.previews.backfill(account)).toBe(0);
    s.clock.ms += BACKFILL_RETRY_MS;
    expect(await s.previews.backfill(account)).toBe(1);
    expect(tries()).toBe(2);
    expect(await checked(ids.offline)).toBeNull();
    s.clock.ms += BACKFILL_RETRY_MS;
    expect(await s.previews.backfill(account)).toBe(0);
    s.clock.ms += BACKFILL_RETRY_MS;
    // The last try fails too: the item is checked, so no device keeps asking.
    expect(await s.previews.backfill(account)).toBe(1);
    expect(tries()).toBe(BACKFILL_TRIES);
    expect(await checked(ids.offline)).toEqual(expect.any(String));
    s.clock.ms += 10 * BACKFILL_RETRY_MS;
    expect(await s.previews.backfill(account)).toBe(0);
    expect(tries()).toBe(BACKFILL_TRIES);
    s.device.install.close();
  });

  it('gives up again on the next run when marking the item checked failed', async () => {
    const s = setup({
      granted: () => true,
      resources: { 'https://granted.example/down': 'offline' },
    });
    const account = await s.device.install.captureTarget();
    const id = uuid7();
    await account.write('items', id, {
      type: 'bookmark',
      source_url: 'https://granted.example/down',
    });
    const checked = async () => (await account.store.row('items', id))!.preview_checked_at ?? null;
    for (let n = 1; n < BACKFILL_TRIES; n++) {
      expect(await s.previews.backfill(account)).toBe(1);
      s.clock.ms += BACKFILL_RETRY_MS * 2 ** (n - 1);
    }
    // The last try fails, and so does the write that marks the item checked.
    const inner = s.previews as unknown as { checked(a: unknown, id: string): Promise<void> };
    const write = inner.checked.bind(s.previews);
    inner.checked = () => Promise.reject(new Error('quota'));
    expect(await s.previews.backfill(account)).toBe(1);
    inner.checked = write;
    expect(await checked()).toBeNull();
    // The count is kept: the next try is the last one again, not the first of three more.
    s.clock.ms += BACKFILL_RETRY_MS;
    expect(await s.previews.backfill(account)).toBe(1);
    expect(await checked()).toEqual(expect.any(String));
    s.device.install.close();
  });

  it('fills older items while the newest wait to be tried again', async () => {
    const s = setup({
      granted: () => true,
      resources: {
        'https://granted.example/old': {
          text: '<head><title>Old</title><meta name="description" content="Still here"></head>',
          type: 'text/html',
        },
        'https://down.example/0': 'offline',
        'https://down.example/1': 'offline',
        'https://down.example/2': 'offline',
      },
    });
    const account = await s.device.install.captureTarget();
    const old = uuid7();
    await account.write('items', old, {
      type: 'bookmark',
      source_url: 'https://granted.example/old',
    });
    for (let n = 0; n < 3; n++) {
      await account.write('items', uuid7(), {
        type: 'link',
        source_url: `https://down.example/${n}`,
      });
    }
    // The three newest are down; the next alarm skips them and reaches the older one.
    expect(await s.previews.backfill(account)).toBe(3);
    expect(s.resources).not.toContain('https://granted.example/old');
    expect(await s.previews.backfill(account)).toBe(1);
    expect(await account.store.row('items', old)).toMatchObject({
      source_description: 'Still here',
      preview_checked_at: expect.any(String),
    });
    s.device.install.close();
  });

  it('reaches older items past many on hosts it may not read, and asks about a host once', async () => {
    let permissions = 'granted.example';
    const s = setup({
      granted: (url) =>
        url.startsWith('https://granted.example/') ||
        (permissions.includes('other.example') && url.startsWith('https://other.example/')),
      permissionsKey: () => permissions,
      resources: {
        'https://granted.example/old': {
          text: '<head><title>Old</title><meta name="description" content="Still here"></head>',
          type: 'text/html',
        },
      },
    });
    const account = await s.device.install.captureTarget();
    const old = uuid7();
    await account.write('items', old, {
      type: 'bookmark',
      source_url: 'https://granted.example/old',
    });
    // More unchecked items on a host the extension may not read than one scan looks at.
    const others: string[] = [];
    for (let n = 0; n < 70; n++) {
      const id = uuid7();
      others.push(id);
      await account.write('items', id, { type: 'link', source_url: `https://other.example/${n}` });
    }
    const otherChecks = () => s.grants.filter((u) => u.startsWith('https://other.example/')).length;
    let filled = 0;
    for (let run = 0; run < 2; run++) filled += await s.previews.backfill(account);
    expect(filled).toBe(1);
    expect(await account.store.row('items', old)).toMatchObject({
      source_description: 'Still here',
      preview_checked_at: expect.any(String),
    });
    // One check for the host, not one per item and alarm.
    expect(otherChecks()).toBe(1);
    expect(await s.previews.backfill(account)).toBe(0);
    expect(otherChecks()).toBe(1);
    // They stay unchecked (the web library's queue asks link-preview for them).
    expect((await account.store.row('items', others[0]))!.preview_checked_at ?? null).toBeNull();
    // Once the user grants the host, the next alarm asks again and fills them.
    permissions = 'granted.example other.example';
    expect(await s.previews.backfill(account)).toBe(BACKFILL_PER_RUN);
    expect(otherChecks()).toBe(2);
    s.device.install.close();
  });
});

describe('link-preview wait', () => {
  it('outlasts the server deadline of 30 s by a wide margin', () => {
    expect(LINK_PREVIEW_TIMEOUT_MS).toBeGreaterThanOrEqual(40_000);
  });
});

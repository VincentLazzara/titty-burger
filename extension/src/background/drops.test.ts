// vitest:drop_saves (WP-10.61): what the event page does with a drop from the sidebar or the
// shelf. Each entry goes by the existing save path: an image file is an image item (original and
// thumbnail), a video file a stored video, another file a file item, all acquisition "import"
// with no source page; a video over 200 MiB and another file over 50 MiB save nothing and say so;
// text is a text item with the page; a link a link item; a tab a bookmark (reused when it exists);
// a YouTube address the linked video with its transcript queued; an image address the image
// routes (ImageCapture.saveDropped). Entries from a page are checked, and only the top frame of a
// web page may send one. The shelf takes drops only from its own frame with the token its page's
// top frame gave, only while its option is on and the page's access stays; a sidebar drop is
// credited to a tab only after that tab's trusted dragstart, when the tab is the active one of the
// sidebar's window and the drag is still under way (or ended under DRAG_END_GRACE_MS ago); an
// image with no page asks for its own origin; two pages' hellos both keep their token, and a
// closed tab's tokens go; more than 50 things are reported.
import { createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HudState, ImageCapture } from '../acquire/capture';
import type { ClickContext } from '../acquire/routes';
import { nodeCanvas } from '../blob/test-canvas';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import {
  DropSaves,
  DRAG_CREDIT_MS,
  DRAG_END_GRACE_MS,
  MAX_DROP_ENTRIES,
  validEntry,
  type DropApi,
  type DropDeps,
  type DropResult,
} from './drops';
import type { Feedback } from './feedback';
import { MenuSaves } from './menu_saves';

const stack = new TestStack();
let user: ScenarioUser;
let dev: SimDevice;
const TIMEOUT = 60_000;
const PAGE = 'https://shop.example/tables/walnut';
const CLIP = readFileSync(new URL('../../e2e/fixtures/clip.mp4', import.meta.url));

(globalThis as unknown as { browser: unknown }).browser = {
  runtime: { id: 'saver@test' },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: {
    get: async (id: number) => ({ id, windowId: 1, url: PAGE, title: 'Walnut table' }),
  },
  permissions: { contains: async () => false },
};

function png(): Uint8Array {
  const canvas = createCanvas(40, 30);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#336699';
  ctx.fillRect(0, 0, 40, 30);
  return new Uint8Array(canvas.toBuffer('image/png'));
}

const log = { log: () => undefined };
const images: { calls: { ctx: ClickContext; show: boolean }[] } & Pick<
  ImageCapture,
  'saveDropped'
> = {
  calls: [],
  async saveDropped(ctx, _inspection, show) {
    images.calls.push({ ctx, show });
    return { itemId: ctx.itemId, phase: 'failed' } as HudState;
  },
};
const shown: HudState[] = [];

const FRAME = 'moz-extension://uuid/shelf/shelf.html';
const TOKEN = '0199d000-0000-7000-8000-0000000000aa';
const ITEM = '0199d000-0000-7000-8000-0000000000bb';

interface FakeApi extends DropApi {
  on: boolean;
  access: boolean;
  tokens: Record<string, string[]>;
  toTab: { tabId: number; message: unknown }[];
  /** The tabs' window and whether each is its window's active tab (default: window 1, active). */
  tabs: Record<number, { windowId: number; active: boolean }>;
}

function fakeApi(): FakeApi {
  const api: FakeApi = {
    on: true,
    access: true,
    tokens: {},
    toTab: [],
    tabs: {},
    getTab: async (id) =>
      ({
        id,
        ...(api.tabs[id] ?? { windowId: 1, active: true }),
        url: PAGE,
        title: 'Walnut table',
      }) as browser.tabs.Tab,
    sendToTab: async (tabId, message) => {
      api.toTab.push({ tabId, message });
    },
    hasAccess: async (url) => api.access && url.startsWith('https://shop.example/'),
    shelfOn: async () => api.on,
    frameUrl: () => FRAME,
    extensionId: () => 'saver@test',
    loadTokens: async () => structuredClone(api.tokens),
    saveTokens: async (t) => {
      api.tokens = structuredClone(t);
    },
  };
  return api;
}

const clock = { now: 0 };

/** The shelf script of tab `tabId` reports a trusted dragstart (and the dragged image). */
function credit(d: DropSaves, tabId: number, image: unknown = null) {
  const tab = { id: tabId, windowId: 1, url: PAGE, title: 'Walnut table' } as browser.tabs.Tab;
  return d.handleShelf(
    { cmd: 'shelfDragStart', image: image as never },
    { id: 'saver@test', tab, frameId: 0, url: PAGE },
  );
}

function drops(api: DropApi = fakeApi(), now?: () => number): DropSaves {
  const deps = {
    install: async () => dev.install,
    log,
    sync: () => undefined,
    feedback: {} as Feedback,
    saveForReading: async () => {
      throw new Error('unused');
    },
  };
  const menus = new MenuSaves(deps);
  const d: DropDeps = {
    install: deps.install,
    log,
    sync: () => undefined,
    images: images as unknown as ImageCapture,
    menus,
    show: async (_tabId, state) => {
      shown.push(state);
      return true;
    },
    describe: (account, itemId) => menus.describe(account, itemId),
    api,
    ...(now ? { now } : {}),
    files: {
      canvas: nodeCanvas,
      probe: { probe: async () => ({ width: 320, height: 180, duration: 2.04, frame: null }) },
    },
  };
  return new DropSaves(d);
}

beforeAll(async () => {
  user = await stack.createUser('drops');
  dev = new SimDevice(stack, 'firefox-drops', 'firefox');
  await dev.install.signInWithPassword(user.email, user.password);
});
afterAll(async () => {
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

describe('validEntry', () => {
  it('keeps valid entries and drops the rest', () => {
    expect(validEntry({ kind: 'file', index: 0, name: 'a' }, 1)).toEqual({
      kind: 'file',
      index: 0,
      name: 'a',
    });
    expect(validEntry({ kind: 'file', index: 1, name: 'a' }, 1)).toBeNull();
    expect(validEntry({ kind: 'link', url: 'javascript:alert(1)' }, 0)).toBeNull();
    expect(validEntry({ kind: 'image', url: 'file:///etc/passwd' }, 0)).toBeNull();
    expect(
      validEntry({ kind: 'image', url: 'https://a.example/x.png', itemId: 'nope' }, 0),
    ).toEqual({
      kind: 'image',
      url: 'https://a.example/x.png',
      inspection: null,
    });
    expect(validEntry({ kind: 'text', text: '  ' }, 0)).toBeNull();
    expect(validEntry({ kind: 'script', url: PAGE }, 0)).toBeNull();
  });
});

describe('drop saves', () => {
  it(
    'files: an image, a video and a PDF, each its own item with its original; no source page',
    async () => {
      const account = await dev.install.captureTarget();
      const files = [
        new File([png() as Uint8Array<ArrayBuffer>], 'swatch.png', { type: 'image/png' }),
        new File([CLIP], 'clip.mp4', { type: 'video/mp4' }),
        new File(['%PDF-1.4 hello'], 'Invoice March.pdf', { type: 'application/pdf' }),
        new File(['x'], '8d405a978a269c3f8d405a978a269c3f.bin', { type: '' }),
      ];
      const results = await drops().fromSidebar({
        cmd: 'dropSave',
        entries: files.map((f, index) => ({ kind: 'file', index, name: f.name })),
        files,
        fromPage: true,
        windowId: 1,
      });
      expect(results.map((r) => [r.ok, r.fileKind])).toEqual([
        [true, 'image'],
        [true, 'video'],
        [true, 'file'],
        [true, 'file'],
      ]);
      const [image, video, pdf, hashed] = await Promise.all(
        results.map((r) => account.store.row('items', r.itemId!)),
      );
      expect(image).toMatchObject({ type: 'image', source_url: null, title: null });
      expect(video).toMatchObject({ type: 'video', title: 'clip.mp4', source_kind: 'video' });
      expect(video!.source_facts).toEqual({ duration: 2.04 });
      expect(pdf).toMatchObject({ type: 'file', title: 'Invoice March.pdf' });
      expect(pdf!.source_url ?? null).toBeNull();
      // A machine name is not a title.
      expect(hashed).toMatchObject({ type: 'file', title: null });
      const assets = async (id: string) => account.store.rowsOfItem('assets', id);
      const imageAssets = await assets(results[0].itemId!);
      expect(imageAssets.map((a) => a.role).sort()).toEqual(['original', 'thumbnail']);
      expect(imageAssets.find((a) => a.role === 'original')).toMatchObject({
        acquisition: 'import',
        mime: 'image/png',
        width: 40,
        height: 30,
      });
      const videoOriginal = (await assets(results[1].itemId!)).find((a) => a.role === 'original');
      expect(videoOriginal).toMatchObject({
        acquisition: 'import',
        mime: 'video/mp4',
        bucket: 'originals',
        bytes: CLIP.length,
      });
      const pdfAssets = await assets(results[2].itemId!);
      expect(pdfAssets).toHaveLength(1);
      expect(pdfAssets[0]).toMatchObject({ role: 'original', mime: 'application/pdf' });
      expect(pdf!.cover_asset_id).toBe(pdfAssets[0].id);
    },
    TIMEOUT,
  );

  it(
    'a video over 200 MiB and another file over 50 MiB save nothing and say why',
    async () => {
      const account = await dev.install.captureTarget();
      const before = (await account.store.rows('items')).length;
      const big = (size: number, head: Uint8Array, type: string) =>
        ({
          size,
          type,
          slice: () => new Blob([head as Uint8Array<ArrayBuffer>]),
          arrayBuffer: async () => {
            throw new Error('must not read');
          },
        }) as unknown as File;
      const mp4Head = new Uint8Array(CLIP.subarray(0, 64));
      const results = await drops().fromSidebar({
        cmd: 'dropSave',
        entries: [
          { kind: 'file', index: 0, name: 'long.mp4' },
          { kind: 'file', index: 1, name: 'huge.zip' },
        ],
        files: [
          Object.setPrototypeOf(big(201 * 2 ** 20, mp4Head, 'video/mp4'), Blob.prototype),
          Object.setPrototypeOf(
            big(51 * 2 ** 20, new Uint8Array([80, 75, 3, 4]), 'application/zip'),
            Blob.prototype,
          ),
        ],
        fromPage: false,
        windowId: 1,
      });
      expect(results.map((r) => [r.ok, r.reason])).toEqual([
        [false, 'video_too_large'],
        [false, 'too_large'],
      ]);
      expect((await account.store.rows('items')).length).toBe(before);
    },
    TIMEOUT,
  );

  it(
    'text with its page, a link, a tab (a bookmark, reused) and a YouTube address',
    async () => {
      const account = await dev.install.captureTarget();
      const watch = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
      const d = drops();
      await credit(d, 3);
      const results = await d.fromSidebar({
        cmd: 'dropSave',
        entries: [
          { kind: 'text', text: 'Walnut, oil finish' },
          { kind: 'link', url: 'https://blog.example/post/1', title: 'A post' },
          { kind: 'page', url: 'https://tabs.example/one', title: null },
          { kind: 'page', url: 'https://tabs.example/one', title: null },
          { kind: 'video_link', url: watch, title: 'A video' },
        ],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      expect(results.every((r) => r.ok)).toBe(true);
      const [text, link, page, again, video] = results;
      expect(await account.store.row('items', text.itemId!)).toMatchObject({
        type: 'text',
        body_md: 'Walnut, oil finish',
        source_url: PAGE,
        source_title: 'Walnut table',
      });
      expect(await account.store.row('items', link.itemId!)).toMatchObject({
        type: 'link',
        source_url: 'https://blog.example/post/1',
        source_title: 'A post',
      });
      expect(await account.store.row('items', page.itemId!)).toMatchObject({
        type: 'bookmark',
        source_url: 'https://tabs.example/one',
      });
      expect(again).toMatchObject({ itemId: page.itemId, already: true });
      expect(await account.store.row('items', video.itemId!)).toMatchObject({
        type: 'video',
        source_url: watch,
        title: 'A video',
      });
      expect(await account.store.row('transcripts', video.itemId!)).toMatchObject({
        state: 'queued',
      });
    },
    TIMEOUT,
  );

  it(
    'a drop from page content without a reported dragstart has no page: no source, no tab route',
    async () => {
      const account = await dev.install.captureTarget();
      images.calls.length = 0;
      const d = drops();
      const [text] = await d.fromSidebar({
        cmd: 'dropSave',
        entries: [{ kind: 'text', text: 'Unknown page' }],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      const row = await account.store.row('items', text.itemId!);
      expect(row!.source_url ?? null).toBeNull();
      const [image] = await d.fromSidebar({
        cmd: 'dropSave',
        entries: [{ kind: 'image', url: 'https://cdn.example/b.jpg', inspection: null }],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      expect(images.calls[0].ctx).toMatchObject({
        tabId: -1,
        pageUrl: 'https://cdn.example/b.jpg',
        srcUrl: 'https://cdn.example/b.jpg',
      });
      // No page: its stand-in is not compared with the image itself; the image's origin is asked.
      expect(image).toMatchObject({
        ok: true,
        imagePending: true,
        needsAccess: 'cdn.example',
        origins: ['https://cdn.example/*'],
      });
      // A dragstart credits one drop only, and not after DRAG_CREDIT_MS.
      await credit(d, 3);
      await d.fromSidebar({
        cmd: 'dropSave',
        entries: [{ kind: 'text', text: 'a' }],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      const [second] = await d.fromSidebar({
        cmd: 'dropSave',
        entries: [{ kind: 'text', text: 'b' }],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      expect((await account.store.row('items', second.itemId!))!.source_url ?? null).toBeNull();
      const late = drops(fakeApi(), () => clock.now);
      clock.now = 0;
      await credit(late, 3);
      clock.now = DRAG_CREDIT_MS + 1;
      const [old] = await late.fromSidebar({
        cmd: 'dropSave',
        entries: [{ kind: 'text', text: 'c' }],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      expect((await account.store.row('items', old.itemId!))!.source_url ?? null).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'a sidebar drop is credited only to the active tab of its window, while the drag is under way',
    async () => {
      const account = await dev.install.captureTarget();
      const api = fakeApi();
      const d = drops(api, () => clock.now);
      clock.now = 1_000;
      const tab = { id: 3, windowId: 1, url: PAGE, title: 'Walnut table' } as browser.tabs.Tab;
      const content = { id: 'saver@test', tab, frameId: 0, url: PAGE };
      const dropText = async (text: string, windowId: number | null = 1) => {
        const [r] = await d.fromSidebar({
          cmd: 'dropSave',
          entries: [{ kind: 'text', text }],
          files: [],
          fromPage: true,
          windowId,
        });
        return (await account.store.row('items', r.itemId!))!.source_url ?? null;
      };
      // The sidebar of another window, or one that names no window: no credit (and the drag stays).
      await credit(d, 3);
      expect(await dropText('other window', 2)).toBeNull();
      expect(await dropText('no window', null)).toBeNull();
      expect(await dropText('this window')).toBe(PAGE);
      // The tab is no longer the active one of its window.
      await credit(d, 3);
      api.tabs[3] = { windowId: 1, active: false };
      expect(await dropText('tab left')).toBeNull();
      api.tabs[3] = { windowId: 1, active: true };
      // The dragend came just before the sidebar's message: still the drop of that drag.
      await credit(d, 3);
      expect((await d.handleShelf({ cmd: 'shelfDragEnd' }, content)).ok).toBe(true);
      clock.now += DRAG_END_GRACE_MS - 1;
      expect(await dropText('just ended')).toBe(PAGE);
      // A drag that ended longer ago (given up, or dropped elsewhere) is not the drop's.
      await credit(d, 3);
      await d.handleShelf({ cmd: 'shelfDragEnd' }, content);
      clock.now += DRAG_END_GRACE_MS + 1;
      expect(await dropText('ended earlier')).toBeNull();
      // Another tab's dragend does not end this tab's drag.
      await credit(d, 3);
      const other = { ...content, tab: { ...tab, id: 4 } };
      await d.handleShelf({ cmd: 'shelfDragEnd' }, other);
      clock.now += DRAG_END_GRACE_MS + 1;
      expect(await dropText('still dragging')).toBe(PAGE);
    },
    TIMEOUT,
  );

  it(
    'an image dragged in a tab and dropped on the sidebar: its element and page; no grant: Allow and retry',
    async () => {
      images.calls.length = 0;
      const d = drops();
      const inspection = { srcsets: ['x 2x'], baseUrl: PAGE, currentSrc: null, src: null };
      await credit(d, 3, { itemId: ITEM, url: 'https://cdn.example/a.jpg', inspection });
      const results = await d.fromSidebar({
        cmd: 'dropSave',
        entries: [{ kind: 'image', url: 'https://cdn.example/a.jpg', inspection: null }],
        files: [],
        fromPage: true,
        windowId: 1,
      });
      expect(images.calls).toHaveLength(1);
      expect(images.calls[0].show).toBe(false);
      expect(images.calls[0].ctx).toMatchObject({
        itemId: ITEM,
        tabId: 3,
        pageUrl: PAGE,
        documentUrl: PAGE,
        srcUrl: 'https://cdn.example/a.jpg',
        requireDocument: PAGE,
      });
      expect(results[0]).toMatchObject({
        ok: true,
        imagePending: true,
        needsAccess: 'cdn.example',
        origins: ['https://cdn.example/*', 'https://shop.example/*'],
      });
    },
    TIMEOUT,
  );

  it(
    'the shelf: a token from the page’s top frame, drops only from its frame, the HUD shows them',
    async () => {
      const api = fakeApi();
      const d = drops(api);
      const entries = [{ kind: 'text' as const, text: 'From the shelf' }];
      const tab = { id: 7, windowId: 1, url: PAGE, title: 'Walnut table' } as browser.tabs.Tab;
      const content = { id: 'saver@test', tab, frameId: 0, url: PAGE };
      const frame = { id: 'saver@test', tab, frameId: 5, url: `${FRAME}#${TOKEN}` };
      const drop = (
        sender: browser.runtime.MessageSender,
        token = TOKEN,
        list: unknown[] = entries,
      ) => d.handleShelf({ cmd: 'shelfDrop', token, entries: list as never, files: [] }, sender);
      // Before the page gave the token, the frame is unknown.
      expect(await drop(frame)).toEqual({ ok: false, error: 'unknown_shelf' });
      // A hello from a subframe or another extension does not count.
      expect(
        await d.handleShelf({ cmd: 'shelfHello', token: TOKEN }, { ...content, frameId: 2 }),
      ).toEqual({ ok: false, error: 'not_a_page' });
      expect(
        (await d.handleShelf({ cmd: 'shelfHello', token: TOKEN }, { ...content, id: 'other' })).ok,
      ).toBe(false);
      expect((await d.handleShelf({ cmd: 'shelfHello', token: TOKEN }, content)).ok).toBe(true);
      expect(api.tokens).toEqual({ '7': [TOKEN] });
      // The page itself, or a frame that is not the shelf's page, cannot send a drop.
      expect(await drop(content)).toEqual({ ok: false, error: 'not_the_shelf' });
      expect(await drop({ ...frame, url: 'moz-extension://uuid/panel/panel.html' })).toEqual({
        ok: false,
        error: 'not_the_shelf',
      });
      expect(await drop(frame, '0199d000-0000-7000-8000-0000000000ff')).toEqual({
        ok: false,
        error: 'unknown_shelf',
      });
      shown.length = 0;
      const ok = await drop(frame);
      expect(ok.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      expect(shown.at(-1)).toMatchObject({ phase: 'saved', titleKey: 'hudDropTextSaved' });
      // The frame's state goes to the page's top frame.
      await d.handleShelf({ cmd: 'shelfRelay', token: TOKEN, phase: 'over' }, frame);
      expect(api.toTab).toEqual([{ tabId: 7, message: { event: 'saverShelf', phase: 'over' } }]);
      // More than one drop saves: the rest is reported, not lost.
      const tooMany = Array.from({ length: MAX_DROP_ENTRIES + 3 }, () => entries[0]);
      const capped = (await drop(frame, TOKEN, tooMany)) as { ok: true; value: DropResult[] };
      expect(capped.value).toHaveLength(MAX_DROP_ENTRIES + 1);
      expect(capped.value.at(-1)).toMatchObject({ ok: false, reason: 'too_many', label: '3' });
      expect(shown.at(-1)).toMatchObject({ phase: 'failed', detailKey: 'hudDropTooMany' });
      // The option turned off, or the page's access removed: a shelf already in a page is refused.
      api.on = false;
      expect(await drop(frame)).toEqual({ ok: false, error: 'shelf_off' });
      expect(await d.handleShelf({ cmd: 'shelfDragStart', image: null }, content)).toEqual({
        ok: false,
        error: 'shelf_off',
      });
      api.on = true;
      api.access = false;
      expect(await drop(frame)).toEqual({ ok: false, error: 'no_access' });
    },
    TIMEOUT,
  );

  it('two pages say hello at once: both tokens are kept; a closed tab’s tokens go', async () => {
    const api = fakeApi();
    // storage.session reads and writes take time: an unserialized read-modify-write loses one.
    const load = api.loadTokens;
    const save = api.saveTokens;
    api.loadTokens = async () => {
      const tokens = await load();
      await new Promise((r) => setTimeout(r, 5));
      return tokens;
    };
    api.saveTokens = async (t) => {
      await new Promise((r) => setTimeout(r, 5));
      await save(t);
    };
    const d = drops(api);
    const hello = (tabId: number, token: string) => {
      const tab = { id: tabId, windowId: 1, url: PAGE, title: 'Walnut table' } as browser.tabs.Tab;
      return d.handleShelf(
        { cmd: 'shelfHello', token },
        { id: 'saver@test', tab, frameId: 0, url: PAGE },
      );
    };
    const other = '0199d000-0000-7000-8000-0000000000cc';
    const results = await Promise.all([hello(7, TOKEN), hello(8, other), hello(7, other)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(api.tokens).toEqual({ '7': [TOKEN, other], '8': [other] });
    await d.tabRemoved(7);
    expect(api.tokens).toEqual({ '8': [other] });
    // A tab with no tokens changes nothing.
    await d.tabRemoved(99);
    expect(api.tokens).toEqual({ '8': [other] });
  });
});

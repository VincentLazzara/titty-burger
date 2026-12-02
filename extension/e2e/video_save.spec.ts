// e2e:video_save (WP-10.60, contract "save videos like images"): "Save video" from Firefox's real
// menu. A cross-site MP4 (served with Range support) is downloaded by the event page after Allow;
// the stored original is the exact bytes the server sent, its poster frame is the thumbnail and
// the cover, and its size and duration come from the file. A player that covers its <video> with
// its own element shows "Save video" in the page menu once the extension may read the page.
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { sha256Hex } from '../src/blob/sha256';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import {
  answerPrompt,
  extensionLog,
  poll,
  recordHudPhases,
  serverItems,
  settledHud,
  signIn,
  targetPoint,
} from './acquire_helpers';
import { chromeEvaluate } from './chrome';
import { clickContextMenuItem } from './context_menu';
import {
  ACQUIRE_PREFS,
  VIDEO_SECONDS,
  VIDEO_SHA,
  startAcquireServer,
  type AcquireServer,
} from './fixtures/acquire_server';
import { startHarness, type Harness } from './harness';

const SAVE_VIDEO = 'save-video';
const SAVE_VIDEO_OVER = 'save-video-over';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: AcquireServer;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('video');
  server = await startAcquireServer();
  harness = await startHarness({ prefs: ACQUIRE_PREFS });
  const options = await signIn(harness, user.email, user.password);
  await options.close();
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) {
    console.log(await extensionLog(harness));
    console.log(JSON.stringify(server.log.slice(-6), null, 1));
  }
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

/** Firefox's own search for a <video> under an overlay (on by default in recent releases). */
const overlayDetection = (on: boolean) =>
  chromeEvaluate(
    harness.browser,
    `Services.prefs.setBoolPref('media.contextmenu.video-overlay-detection', ${on}); return true;`,
  );

const pageUrl = (name: string) => server.url('page.test', `/page/${name}.html`);

async function open(name: string): Promise<Page> {
  const page = await harness.browser.newPage();
  await page.goto(pageUrl(name));
  await recordHudPhases(page);
  // The player has its first frame, as when the user right-clicks it.
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
  return page;
}

/** The item of a fixture page once its video and poster are uploaded. */
async function uploaded(name: string) {
  const { items, assets } = await poll(
    () => serverItems(stack, user.id, pageUrl(name)),
    (r) =>
      r.items.length === 1 &&
      ['original', 'thumbnail'].every((role) =>
        r.assets.some((a) => a.role === role && a.state === 'uploaded'),
      ),
  );
  const original = assets.find((a) => a.role === 'original') as Row;
  const thumbnail = assets.find((a) => a.role === 'thumbnail') as Row;
  return { item: items[0], original, thumbnail };
}

async function expectStored(name: string, page: Page) {
  const card = await settledHud(page, 45_000);
  expect(card).toMatchObject({ phase: 'saved', title: 'Video saved' });
  const { item, original, thumbnail } = await uploaded(name);
  expect(item.id).toBe(card.item);
  expect(item).toMatchObject({
    type: 'video',
    captured_by: 'extension',
    source_url: pageUrl(name),
    source_domain: 'page.test',
    source_kind: 'video',
    source_kind_by: 'page',
    cover_asset_id: thumbnail.id,
  });
  const facts = item.source_facts as { duration: number };
  expect(facts.duration).toBeCloseTo(VIDEO_SECONDS, 1);
  expect(original).toMatchObject({
    acquisition: 'background_fetch',
    mime: 'video/mp4',
    width: 320,
    height: 180,
    sha256: VIDEO_SHA,
    bucket: 'originals',
  });
  const bytes = await stack.serviceDownload('originals', original.storage_path as string);
  expect(await sha256Hex(bytes)).toBe(VIDEO_SHA);
  expect(thumbnail).toMatchObject({ bucket: 'derived', width: 320, height: 180 });
  expect(String(thumbnail.mime)).toMatch(/^image\/(jpeg|webp)$/);
  // The whole file, not a part: the save asked without a Range header.
  expect(server.log.some((e) => e.path === '/vid/clip.mp4' && e.status === 200)).toBe(true);
  return { item, original };
}

describe('Save video', () => {
  test('a cross-site MP4 from the video menu: stored after Allow, poster from the file', async () => {
    const page = await open('video');
    const at = await targetPoint(page);
    await clickContextMenuItem(harness.browser, page, harness.extensionId, SAVE_VIDEO, at);
    const prompt = await answerPrompt(harness.browser, true);
    expect(prompt.shown).toBe(true);
    expect(prompt.domains?.sort()).toEqual(['cdn.test', 'page.test']);
    const { original } = await expectStored('video', page);
    expect(original.source_image_url).toBe(server.url('cdn.test', '/vid/clip.mp4'));
    // The poster is a frame of the downloaded file, read in the event page (not a screenshot).
    const saved = (await extensionLog(harness))
      .split('\n')
      .filter((l) => l.includes('video_saved'));
    expect(saved.at(-1)).toContain('"poster":"file"');
    await page.close();
  });

  test('a player that covers its video: Firefox finds it, so the video menu has the item', async () => {
    await overlayDetection(true);
    const page = await open('overlay');
    const at = await targetPoint(page);
    await clickContextMenuItem(harness.browser, page, harness.extensionId, SAVE_VIDEO, at);
    await expectStored('overlay', page);
    await page.close();
  });

  test('a player that covers its video, without Firefox finding it: "Save video" in the page menu', async () => {
    // A Firefox without media.contextmenu.video-overlay-detection gives the page context. The
    // extension finds the video itself: page.test was granted in the first test, so onShown has
    // the target element.
    await overlayDetection(false);
    const page = await open('overlay2');
    const at = await targetPoint(page);
    await clickContextMenuItem(harness.browser, page, harness.extensionId, SAVE_VIDEO_OVER, at);
    await expectStored('overlay2', page);
    await page.close();
  });
});

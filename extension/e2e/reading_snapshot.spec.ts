// e2e:reading_snapshot (WP-2.20, READ-01, READ-02, DEC-10, TEST-10): "Save for reading".
// - The page menu on a fixture article saves an article. Its snapshot asset is the sanitized
//   Readability document; the upload releases the archive job, which supersedes the URL job.
// - A YouTube page saves as a video item with a transcripts row and a transcribe job.
// - A bookmark of the same page (saved on another device) stays a bookmark: no reading_content
//   row, no archive job. Save for reading makes a separate article (P-14).
// - The popup path on a page that is not readerable saves an article without a snapshot, for
//   server extraction.
// The menu is Firefox's real context menu (context_menu.ts), so activeTab comes from the click.
// The YouTube page is served by BiDi request interception: no network access.
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { sha256Hex } from '../src/blob/sha256';
import { fmt, uuid7 } from '../src/sync/hlc';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { clickContextMenuItem, grantOrigins } from './context_menu';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
const MENU_ID = 'save-for-reading';
const VIDEO_URL = 'https://www.youtube.com/watch?v=saverFixture01';
let user: ScenarioUser;
let harness: Harness;
let options: Page;

type Row = Record<string, unknown>;
interface Job {
  kind: string;
  state: string;
  input_key: string;
  input_asset_id: string | null;
}

beforeAll(async () => {
  user = await stack.createUser('reading');
  harness = await startHarness();
  options = await harness.openExtensionPage('options/options.html');
  await waitFor(options, () => document.querySelector('#dev-email') !== null, undefined);
  await options.evaluate(
    (email, password) => {
      document.querySelector<HTMLInputElement>('#dev-email')!.value = email;
      document.querySelector<HTMLInputElement>('#dev-password')!.value = password;
      document.querySelector<HTMLButtonElement>('#dev-submit')!.click();
    },
    user.email,
    user.password,
  );
  await waitFor(
    options,
    (email) => document.querySelector('#account-status')?.textContent?.includes(email) ?? false,
    user.email,
  );
});

afterAll(async () => {
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 30_000) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read();
  }
  if (!done(value)) throw new Error(`timed out; last value ${JSON.stringify(value)}`);
  return value;
}

const select = (table: string, filter: Record<string, string>) =>
  stack.select(table, { user_id: `eq.${user.id}`, ...filter }) as Promise<Row[]>;

async function jobs(itemId: string, kind?: string): Promise<Job[]> {
  const res = await stack.serviceRpc('test_jobs', { item_id: itemId, ...(kind ? { kind } : {}) });
  return res.jobs as Job[];
}

/** A point on the first paragraph's text: a right-click on a link shows the link menu instead. */
function textPoint(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const p = [...document.querySelectorAll('p')].find((el) => !el.querySelector('a'))!;
    p.scrollIntoView({ block: 'center' });
    const box = p.getBoundingClientRect();
    return { x: box.left + 20, y: box.top + box.height / 2 };
  });
}

async function itemsAt(url: string, count = 1): Promise<Row[]> {
  return poll(
    () => select('items', { source_url: `eq.${url}` }),
    (rows) => rows.length >= count,
  );
}

test('the page menu saves an article whose sanitized snapshot releases the archive job', async () => {
  const web = await harness.browser.newPage();
  const url = harness.fixtureUrl('reading/article.html');
  await web.goto(url);
  const pageBefore = await web.evaluate(() => document.documentElement.outerHTML);

  await clickContextMenuItem(
    harness.browser,
    web,
    harness.extensionId,
    MENU_ID,
    await textPoint(web),
  );

  const [item] = await itemsAt(url);
  expect(item).toMatchObject({
    type: 'article',
    captured_by: 'extension',
    title: 'How to restore a walnut side table',
    source_title: 'How to restore a walnut side table | Saver Workshop',
    source_domain: '127.0.0.1',
  });
  // A page save also takes a page screenshot (ADR-0013 §2), so the snapshot is found by its role.
  const snapshot = (rows: Record<string, unknown>[]) => rows.find((r) => r.role === 'snapshot');
  const asset = snapshot(
    await poll(
      () => select('assets', { item_id: `eq.${item.id}` }),
      (rows) => snapshot(rows)?.state === 'uploaded',
    ),
  )!;
  expect(asset).toMatchObject({
    role: 'snapshot',
    bucket: 'originals',
    mime: 'text/html',
    acquisition: 'page_local',
    storage_path: `${user.id}/${asset.sha256 as string}`,
  });
  const reading = await select('reading_content', { id: `eq.${item.id}` });
  expect(['preparing', 'available']).toContain(reading[0]?.state);

  // The stored object is the snapshot: same bytes and hash, the article text, nothing active.
  const bytes = await stack.serviceDownload('originals', asset.storage_path as string);
  expect(bytes.length).toBe(asset.bytes);
  expect(await sha256Hex(bytes)).toBe(asset.sha256);
  const html = new TextDecoder().decode(bytes);
  for (const word of ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX']) {
    expect(html).toContain(`FIXTURE-PARAGRAPH-${word}`);
  }
  expect(html).toContain(`<base href="${url}">`);
  expect(html).toContain('<meta name="author" content="Ada Fixture">');
  expect(html).toContain(`src="${harness.fixtureUrl('images/table.svg')}"`);
  expect(html).not.toMatch(/<script|<iframe|<form|<style|<input|<button/i);
  expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  expect(html).not.toMatch(/javascript:/i);
  expect(html).not.toContain('FIXTURE-SCRIPT-TEXT');
  expect(html).not.toContain('menu entry');
  expect(html).not.toContain('Footer:');

  // The snapshot job replaced the server-fetch job and left waiting_for_input after the upload.
  const archive = await poll(
    () => jobs(item.id as string, 'archive'),
    (list) => list.at(-1)?.state !== 'waiting_for_input',
  );
  expect(archive.at(-1)).toMatchObject({
    input_key: `asset:${asset.id as string}`,
    input_asset_id: asset.id,
  });
  expect(['queued', 'running', 'done']).toContain(archive.at(-1)!.state);
  for (const job of archive.slice(0, -1)) expect(job.state).toBe('superseded');

  // Readability ran on a clone: the page did not change, except for the HUD's host element.
  const pageAfter = await web.evaluate(() => {
    document.getElementById('saver-hud-host')?.remove();
    return document.documentElement.outerHTML;
  });
  expect(pageAfter).toBe(pageBefore);
  await web.close();
});

test('a YouTube video page saves as a video item', async () => {
  const web = await harness.browser.newPage();
  await web.setRequestInterception(true);
  web.on('request', (request) => {
    if (request.url().startsWith('https://www.youtube.com/')) {
      void request.respond({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body:
          '<!doctype html><html><head><title>Fixture video - YouTube</title></head>' +
          '<body><h1>Fixture video</h1><p>A video player would be here.</p></body></html>',
      });
    } else {
      void request.continue();
    }
  });
  await web.goto(VIDEO_URL);

  await clickContextMenuItem(harness.browser, web, harness.extensionId, MENU_ID);

  const [item] = await itemsAt(VIDEO_URL);
  expect(item).toMatchObject({
    type: 'video',
    title: 'Fixture video - YouTube',
    source_domain: 'youtube.com',
  });
  const transcripts = await poll(
    () => select('transcripts', { id: `eq.${item.id}` }),
    (rows) => rows.length === 1,
  );
  expect(transcripts[0].state).toBe('queued');
  expect(await select('reading_content', { id: `eq.${item.id}` })).toEqual([]);
  expect(await select('assets', { item_id: `eq.${item.id}` })).toEqual([]);
  const list = await jobs(item.id as string);
  expect(list.map((j) => [j.kind, j.input_key])).toEqual([['transcribe', `url:${VIDEO_URL}`]]);
  await web.close();
});

test('a bookmark stays a bookmark; Save for reading makes a separate article', async () => {
  const url = harness.fixtureUrl('reading/article.html?saved=bookmark');
  // The bookmark comes from another device of the same user, as from the popup or the Mac app.
  const token = await stack.signIn(user.email, user.password);
  const deviceId = uuid7();
  const rpc = (name: string, p: Row) =>
    stack.request('POST', `/rest/v1/rpc/${name}`, { token, body: { p } }) as Promise<Row>;
  await rpc('register_device', {
    protocol_version: 1,
    device_id: deviceId,
    platform: 'mac',
    name: 'e2e Mac',
  });
  const bookmarkId = uuid7();
  const version = fmt(Date.now(), 0, deviceId);
  const fields = {
    type: 'bookmark',
    captured_by: 'mac',
    source_url: url,
    source_title: 'How to restore a walnut side table | Saver Workshop',
    source_domain: '127.0.0.1',
  };
  const push = await rpc('sync_push', {
    protocol_version: 1,
    device_id: deviceId,
    cursor: null,
    client_now: new Date().toISOString(),
    changes: [
      {
        client_change_id: uuid7(),
        entity: 'items',
        id: bookmarkId,
        op: 'upsert',
        fields,
        versions: Object.fromEntries(Object.keys(fields).map((k) => [k, version])),
      },
    ],
  });
  expect((push.acks as Row[])[0]).toMatchObject({ status: 'applied' });

  const web = await harness.browser.newPage();
  await web.goto(url);
  await clickContextMenuItem(
    harness.browser,
    web,
    harness.extensionId,
    MENU_ID,
    await textPoint(web),
  );

  const items = await itemsAt(url, 2);
  const bookmark = items.find((i) => i.id === bookmarkId)!;
  const article = items.find((i) => i.id !== bookmarkId)!;
  expect(bookmark.type).toBe('bookmark');
  expect(article.type).toBe('article');
  await poll(
    () => select('assets', { item_id: `eq.${article.id}` }),
    (rows) => rows[0]?.state === 'uploaded',
  );
  expect(await select('reading_content', { id: `eq.${bookmarkId}` })).toEqual([]);
  expect(await select('assets', { item_id: `eq.${bookmarkId}` })).toEqual([]);
  expect(await jobs(bookmarkId)).toEqual([]);
  expect((await select('reading_content', { id: `eq.${article.id}` })).length).toBe(1);
  expect((await jobs(article.id as string, 'archive')).length).toBeGreaterThan(0);
  await web.close();
});

test('the popup saves a page that is not readerable for server extraction', async () => {
  // The popup button on a page that is not a web page (here the popup itself in a tab).
  const popup = await harness.openExtensionPage('popup/popup.html');
  await popup.evaluate(() => document.querySelector<HTMLButtonElement>('#save-reading')!.click());
  await waitFor(
    popup,
    () =>
      document.querySelector('#reading-status')?.textContent ===
      'Only web pages can be saved for reading.',
    undefined,
  );
  await popup.close();

  const url = harness.fixtureUrl('reading/short.html');
  const web = await harness.browser.newPage();
  await web.goto(url);
  // Opening the popup grants activeTab; the test grants the fixture origin instead.
  await grantOrigins(harness.browser, harness.extensionId, ['http://127.0.0.1/*']);
  const saved = await options.evaluate(async (target) => {
    const tab = (await browser.tabs.query({})).find((t) => t.url === target);
    return browser.runtime.sendMessage({ cmd: 'saveForReading', tabId: tab!.id });
  }, url);
  expect(saved).toMatchObject({
    ok: true,
    value: { type: 'article', snapshotId: null, reason: 'not_readerable' },
  });

  const [item] = await itemsAt(url);
  expect(item).toMatchObject({ type: 'article', title: 'Fixture: link list' });
  await poll(
    () => select('reading_content', { id: `eq.${item.id}` }),
    (rows) => rows.length === 1,
  );
  expect(await select('assets', { item_id: `eq.${item.id}` })).toEqual([]);
  const archive = await jobs(item.id as string, 'archive');
  expect(archive.map((j) => j.input_key)).toEqual([`url:${url}`]);
  await web.close();
});

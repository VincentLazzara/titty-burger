// e2e:web_report ("Report a problem", user 2026-11-29: "Add quick bug note from saver, makes it
// easier than typing and pasting to claude"), on a production build under the CSP. Over an open
// item on a collection page, Alt+Shift+B opens the sheet with the focus in its text box; a pasted
// screenshot is attached; Ctrl+Enter saves, the toast says "Saved to Saver feedback", and the
// server gets a note in a new "Saver feedback" collection, tagged bug, its picture uploaded as a
// note_image, its Context naming the collection and the open item. The account menu opens the
// sheet too, and Escape closes it. Opened from the sidebar's note field, the shortcut types nothing
// there and Escape gives the focus back; the draft survives a reload, and the next report joins the
// same collection (one "Saver feedback"). REPORT_SHOTS=<dir> keeps screenshots of the sheet.
// Real input (WP-10.74 round 2): the screenshot is pasted with a real ⌘V from the system clipboard
// (Firefox's async-clipboard test prefs; an image/png ClipboardItem pastes as a file in headless
// Firefox 161), the account menu opens with a real click, and the toast's Open shows the note.
import { join } from 'node:path';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { hasText, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
const SHOTS = process.env.REPORT_SHOTS;

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const focused = () =>
  waitFor(page, () => document.activeElement?.matches('[data-report-field]') === true, undefined);

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-report');
  await seeded.account.sync();
  // The async clipboard without a prompt (test builds only), so the test can fill it.
  web = await startWeb({
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
    },
  });
  page = await web.open(`#/c/${seeded.ids.trip}?item=${seeded.ids.tram}`);
  await page.setViewport({ width: 1280, height: 860 });
  await signIn(page, seeded.user);
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') !== null,
    undefined,
  );
});

afterAll(async () => {
  await web?.close();
});

test('Alt+Shift+B over an open item: a bug note with its screenshot and context', async () => {
  // The first sync has read the rows: the overlay shows the item's title.
  await hasText(page, 'Tram 28 at dusk', 30_000);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyB');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Alt');
  await focused();

  await page.keyboard.type('The tram picture flickers when the overlay opens');
  // A screenshot on the system clipboard, pasted into the text box with a real ⌘V.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#c0392b';
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(40, 40, 120, 80);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  });
  await page.keyboard.down(MOD);
  await page.keyboard.press('v');
  await page.keyboard.up(MOD);
  await waitFor(
    page,
    () => document.querySelectorAll('[data-report-image]').length === 1,
    undefined,
  );
  if (SHOTS) {
    await new Promise((r) => setTimeout(r, 400));
    await page.screenshot({ path: join(SHOTS, 'report-sheet.png') as `${string}.png` });
  }

  await page.keyboard.down('Control');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  await hasText(page, 'Saved to Saver feedback');
  await waitFor(page, () => document.querySelector('[data-report-field]') === null, undefined);
  // The toast's Open shows the note in Saver feedback.
  await page.click('[data-toast-action]');
  await waitFor(
    page,
    () =>
      location.hash.startsWith('#/c/') &&
      location.hash.includes('?item=') &&
      (document.querySelector('[role="dialog"][aria-modal]')?.textContent ?? '').includes(
        'The tram picture flickers',
      ),
    undefined,
  );

  const uid = seeded.user.id;
  const feedback = await poll(
    () => stack.select('collections', { user_id: `eq.${uid}`, name: 'eq.Saver feedback' }),
    (rows) => rows.length === 1,
  );
  expect(feedback).toHaveLength(1);
  const notes = await poll(
    () => stack.select('items', { user_id: `eq.${uid}`, type: 'eq.note' }),
    (rows) => rows.some((r) => String(r.body_md).startsWith('The tram picture flickers')),
  );
  const note = notes.find((r) => String(r.body_md).startsWith('The tram picture flickers'))!;
  const body = String(note.body_md);
  expect(body).toContain('## Context');
  expect(body).toContain(`- Collection: Lisbon trip (\`${seeded.ids.trip}\`)`);
  expect(body).toContain(`- Open item: Tram 28 at dusk (\`${seeded.ids.tram}\`, image)`);
  expect(body).toContain('- Online: yes');
  expect(body).toMatch(/- Build: 0\.1\.0 · index-[\w-]+\.js · e2e/);
  expect(body).toMatch(/- Browser: Mozilla\/5\.0 .*Firefox/);

  const tags = await poll(
    () => stack.select('item_tags', { item_id: `eq.${note.id}` }),
    (rows) => rows.length > 0,
  );
  expect(tags.map((r) => r.tag)).toEqual(['bug']);
  const member = await stack.select('item_collections', { item_id: `eq.${note.id}` });
  expect(member.map((r) => r.collection_id)).toEqual([feedback[0].id]);
  const assets = await poll(
    () => stack.select('assets', { item_id: `eq.${note.id}` }),
    (rows) => rows.length === 1 && rows[0].state === 'uploaded',
    30_000,
  );
  expect(assets[0]).toMatchObject({ role: 'note_image', mime: 'image/png', state: 'uploaded' });
  expect(body).toContain(`![Photo](saver-asset:${assets[0].id})`);
});

test('the account menu opens the sheet; Escape closes it', async () => {
  await page.evaluate(() => (location.hash = '#/'));
  await waitFor(page, () => document.querySelector('[role="dialog"]') === null, undefined);
  // A real click on Account; the item carries its key hint (⌥⇧B), so it is found by its label's
  // start, and clicked for real too.
  await page.click('button[aria-label="Account"]');
  const label = 'Report a problem';
  await waitFor(
    page,
    (l) =>
      [...document.querySelectorAll('[role="menuitem"]')].some((e) =>
        e.textContent?.trim().startsWith(l),
      ),
    label,
  );
  for (const item of await page.$$('[role="menuitem"]')) {
    if ((await item.evaluate((e) => e.textContent?.trim() ?? '')).startsWith(label)) {
      await item.click();
      break;
    }
  }
  await focused();
  if (SHOTS) {
    await new Promise((r) => setTimeout(r, 400));
    await page.screenshot({ path: join(SHOTS, 'report-sheet-empty.png') as `${string}.png` });
  }
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-report-field]') === null, undefined);
});

test('a draft survives a reload, the next report joins the same collection, Escape gives the focus back', async () => {
  const press = async () => {
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.keyboard.press('KeyB');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
  };
  // Opened from the sidebar's note field: nothing is typed there ("ı"), and Escape returns to it.
  await page.focus('[data-quick-note]');
  await press();
  await focused();
  await page.keyboard.type('Second report: the sidebar count lags');
  await new Promise((r) => setTimeout(r, 500));
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-report-field]') === null, undefined);
  await waitFor(
    page,
    () => document.activeElement?.matches('[data-quick-note]') === true,
    undefined,
    5_000,
  );
  expect(
    await page.evaluate(
      () => document.querySelector<HTMLTextAreaElement>('[data-quick-note]')!.value,
    ),
  ).toBe('');

  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('[data-quick-note]') !== null,
    undefined,
    30_000,
  );
  await press();
  await focused();
  expect(
    await page.evaluate(
      () => document.querySelector<HTMLTextAreaElement>('[data-report-field]')!.value,
    ),
  ).toBe('Second report: the sidebar count lags');
  await page.keyboard.down('Control');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  await waitFor(page, () => document.querySelector('[data-report-field]') === null, undefined);

  const uid = seeded.user.id;
  const notes = await poll(
    () => stack.select('items', { user_id: `eq.${uid}`, type: 'eq.note' }),
    (rows) => rows.some((r) => String(r.body_md).startsWith('Second report')),
  );
  const second = notes.find((r) => String(r.body_md).startsWith('Second report'))!;
  const feedback = await stack.select('collections', {
    user_id: `eq.${uid}`,
    name: 'eq.Saver feedback',
  });
  expect(feedback).toHaveLength(1);
  const members = await poll(
    () => stack.select('item_collections', { collection_id: `eq.${feedback[0].id}` }),
    (rows) => rows.length === 2,
  );
  expect(members.map((m) => m.item_id)).toContain(second.id);
});

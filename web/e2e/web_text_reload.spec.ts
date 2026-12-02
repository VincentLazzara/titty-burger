// e2e:web_text_reload (round 2 review, 2026-11-29: typing just before a reload or a closed tab was
// lost). Firefox drops an IndexedDB write started as the page goes, and the text was saved 400 or
// 450 ms after the last key, so the last words typed into a page line, a notebook page or a note
// were gone after a reload, on screen and on the server. Every step here is real input: a real
// click at the end of the text, real keys, then at once a real reload (or a closed tab). The text
// must be back on screen, and on the server as the Mac pulls it. A line or a note changed on
// another device while the tab was closed keeps that change: a line keeps the other device's
// text, a note shows both versions.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openCard, poll, press, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
const ids: Record<string, string> = {};

const doc = (text: string) => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const NOTEBOOK = '[data-notebook-block] [data-notebook="embed"] [data-notebook-editor]';
const SHEET = '[role="dialog"] [data-notebook="sheet"] [data-notebook-editor]';
const TITLE = '[role="dialog"] [data-notebook-title]';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-text-reload');
  const { account } = seeded;
  // Two lines of text on the trip's page, as a person typed them earlier.
  for (const [name, key, text] of [
    ['alpha', 'b', 'Alpha line'],
    ['beta', 'c', 'Beta line'],
  ] as const) {
    ids[name] = uuid7();
    await account.write('page_blocks', ids[name], {
      collection_id: seeded.ids.trip,
      parent_id: null,
      kind: 'text',
      sort_key: key,
      block_props: { doc: doc(text) },
    });
  }
  await account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
}, 120_000);

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** A page line's text on screen. */
const lineText = (id: string) =>
  page.evaluate(
    (blockId) => document.querySelector(`[data-text-editor="${blockId}"]`)?.textContent ?? null,
    id,
  );

/** A page line's text on the server. */
async function lineOnServer(id: string): Promise<string | null> {
  const rows = (await stack.select('page_blocks', { id: `eq.${id}` })) as {
    block_props: { doc?: { content?: { text?: string }[] } };
  }[];
  const d = rows[0]?.block_props.doc;
  return rows[0] ? (d?.content ?? []).map((n) => n.text ?? '').join('') : null;
}

/** The item as the Mac pulls it. */
async function onMac(itemId: string, done: (row: Record<string, unknown> | null) => boolean) {
  return poll(
    async () => {
      await seeded.account.sync();
      return (await seeded.account.store.row('items', itemId)) as Record<string, unknown> | null;
    },
    done,
    30_000,
  );
}

/** A real click after the end of a page line's text, then the caret is in it. */
async function clickLineEnd(id: string) {
  const sel = `[data-text-editor="${id}"]`;
  await waitFor(page, (s) => document.querySelector(s) !== null, sel, 30_000);
  const at = await press(page, { selector: sel, at: { x: 0.9, y: 0.5 } });
  await waitFor(page, (s) => document.activeElement === document.querySelector(s), sel);
  return at;
}

/** A real click after the end of the last line of the note in `sel`. */
async function clickNoteEnd(sel: string) {
  await waitFor(page, (s) => document.querySelector(s) !== null, sel, 30_000);
  await page.$eval(sel, (el) => el.scrollIntoView({ block: 'center' }));
  await pause(250);
  const at = await page.$eval(sel, (el) => {
    const range = document.createRange();
    range.selectNodeContents(el.lastElementChild!);
    const lines = range.getClientRects();
    const r = lines[lines.length - 1];
    return { x: el.getBoundingClientRect().right - 8, y: r.top + r.height / 2 };
  });
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.mouse.click(at.x, at.y);
  await waitFor(page, (s) => document.activeElement === document.querySelector(s), sel);
}

/** Back on the trip's page after a reload or in a new tab. */
async function pageShows(p: Page) {
  await waitFor(p, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
}

test('a page line typed just before a reload is kept, on screen and on the server', async () => {
  let expected = 'Alpha line';
  // At once after the last key, and while the save the pause started is on its way.
  for (const [wait, word] of [
    [0, ' typed and reloaded'],
    [450, ' saved as it went'],
  ] as const) {
    await clickLineEnd(ids.alpha);
    await page.keyboard.type(word);
    expected += word;
    if (wait) await pause(wait);
    expect(await lineText(ids.alpha)).toBe(expected);
    await page.reload();
    await pageShows(page);
    expect(
      await poll(
        () => lineText(ids.alpha),
        (t) => t === expected,
        20_000,
      ),
    ).toBe(expected);
    expect(
      await poll(
        () => lineOnServer(ids.alpha),
        (t) => t === expected,
        20_000,
      ),
    ).toBe(expected);
  }
  // Once more: it comes back once, not twice.
  await page.reload();
  await pageShows(page);
  await pause(1500);
  expect(await lineText(ids.alpha)).toBe(expected);
}, 120_000);

test('a closed tab keeps the line too, unless another device changed it meanwhile', async () => {
  // Typed, and the tab closed at once; the next tab has it.
  await clickLineEnd(ids.beta);
  await page.keyboard.type(' from the closed tab');
  await page.close();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await pageShows(page);
  const kept = 'Beta line from the closed tab';
  expect(
    await poll(
      () => lineText(ids.beta),
      (t) => t === kept,
      20_000,
    ),
  ).toBe(kept);
  expect(
    await poll(
      () => lineOnServer(ids.beta),
      (t) => t === kept,
      20_000,
    ),
  ).toBe(kept);

  // Typed and closed again, but the Mac changes the line before the tab comes back: the Mac's
  // newer text stays, on screen and on the server.
  await clickLineEnd(ids.beta);
  await page.keyboard.type(' and lost');
  await page.close();
  await seeded.account.sync();
  await seeded.account.write('page_blocks', ids.beta, {
    block_props: { doc: doc('Beta line, as the Mac has it') },
  });
  await seeded.account.sync();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await pageShows(page);
  const mac = 'Beta line, as the Mac has it';
  expect(
    await poll(
      () => lineText(ids.beta),
      (t) => t === mac,
      20_000,
    ),
  ).toBe(mac);
  await pause(3000);
  expect(await lineText(ids.beta)).toBe(mac);
  expect(await lineOnServer(ids.beta)).toBe(mac);
}, 120_000);

test('a notebook page typed just before a reload is kept', async () => {
  await press(page, '[data-dock-insert="notebook"]');
  await waitFor(
    page,
    (s) => document.activeElement === document.querySelector(s),
    NOTEBOOK,
    20_000,
  );
  await page.keyboard.type('Ferry at nine');
  const pageId = await page.$eval('[data-notebook-block] [data-page-tab]', (el) =>
    el.getAttribute('data-page-tab'),
  );
  await onMac(pageId!, (r) => r?.body_md === 'Ferry at nine');
  await clickNoteEnd(NOTEBOOK);
  await page.keyboard.type(', then the tram');
  await page.reload();
  await pageShows(page);
  const text = 'Ferry at nine, then the tram';
  expect(
    await poll(
      () => page.evaluate((s) => document.querySelector(s)?.textContent ?? null, NOTEBOOK),
      (t) => t === text,
      20_000,
    ),
  ).toBe(text);
  expect((await onMac(pageId!, (r) => r?.body_md === text))?.body_md).toBe(text);
}, 120_000);

test('a note and its title typed just before a reload are kept', async () => {
  await page.goto(page.url().replace(/#.*$/, '#/all'));
  await openCard(page, 'Packing list');
  await clickNoteEnd(SHEET);
  await page.keyboard.type(' and the charger');
  await page.reload();
  // The overlay comes back with the note (its route), with the text typed.
  const body = 'socks\nchargers\nthe good camera and the charger';
  expect((await onMac(seeded.ids.note, (r) => r?.body_md === body))?.body_md).toBe(body);
  await waitFor(page, (s) => document.querySelector(s) !== null, SHEET, 30_000);
  expect(
    await poll(
      () => page.evaluate((s) => document.querySelector(s)?.textContent ?? '', SHEET),
      (t) => t.endsWith('the good camera and the charger'),
    ),
  ).toMatch(/the good camera and the charger$/);

  // The title, typed at its end and reloaded at once.
  const title = await press(page, { selector: TITLE, at: { x: 0.95, y: 0.5 } });
  void title;
  await waitFor(page, (s) => document.activeElement === document.querySelector(s), TITLE);
  await page.keyboard.type(' for Lisbon');
  await page.reload();
  const named = 'Packing list for Lisbon';
  expect((await onMac(seeded.ids.note, (r) => r?.title === named))?.title).toBe(named);
  await waitFor(page, (s) => document.querySelector(s) !== null, TITLE, 30_000);
  expect(
    await poll(
      () => page.$eval(TITLE, (el) => (el as HTMLTextAreaElement).value),
      (v) => v === named,
    ),
  ).toBe(named);
}, 120_000);

test('a note changed on another device while the tab was closed shows both versions', async () => {
  await waitFor(page, (s) => document.querySelector(s) !== null, SHEET, 30_000);
  await clickNoteEnd(SHEET);
  await page.keyboard.type(' (tablet)');
  const url = page.url();
  await page.close();
  await seeded.account.sync();
  await seeded.account.editNote(seeded.ids.note, 'socks\nchargers\nthe good camera (Mac)');
  await seeded.account.sync();
  page = await web.open(url.slice(url.indexOf('#')));
  await page.setViewport({ width: 1280, height: 1000 });
  // Neither is lost: the note shows both versions, to keep one or combine them.
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"] [data-note-conflict]') !== null,
    undefined,
    30_000,
  );
  const shown = await page.$eval('[role="dialog"] [data-note-conflict]', (el) => el.textContent);
  expect(shown).toContain('the good camera and the charger (tablet)');
  expect(shown).toContain('the good camera (Mac)');
  const row = await onMac(seeded.ids.note, (r) => r?.conflict === true);
  expect(row?.conflict).toBe(true);
}, 120_000);

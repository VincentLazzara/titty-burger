// e2e:context_menus (WP-2.14, CAP-01, CAP-02, LIB-02, SHOP-01, TEST-01): Firefox's real context
// menus (context_menu.ts) create the right item type for each action, in the destination the
// user picked, and the HUD adds the note, tags and collection.
// - Page "Save for later", then the HUD's Collection (Apartment) and Add note: the bookmark is in
//   Apartment with its source and note (TEST-01).
// - Link "Save link for later": link. Selection "Save selection": text with the selection as body.
// - Image "Save image": image in Inbox. "Add to image board" ▸ recent collection: image in it.
//   "Choose…": the HUD opens the picker; with "Use for new saves" the choice is remembered.
// - Page "Save item": product with its values and cover. "Save for reading": article.
// The collections come from another device of the same user (SimDevice on the local stack).
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { uuid7 } from '../src/sync/hlc';
import type { Account } from '../src/sync/engine';
import { SimDevice } from '../src/sync/testing/runner';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { extensionLog, hudCards, poll, settledHud, signIn, targetPoint } from './acquire_helpers';
import { clickContextMenuItem } from './context_menu';
import { startHarness, waitFor, type Harness } from './harness';

type Row = Record<string, unknown>;

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let options: Page;
let mac: SimDevice;
let macAccount: Account;
const apartment = uuid7();
const studio = uuid7();
let failed = false;

beforeAll(async () => {
  user = await stack.createUser('menus');
  mac = new SimDevice(stack, 'e2e-mac', 'mac');
  macAccount = await mac.install.signInWithPassword(user.email, user.password);
  await macAccount.write('collections', apartment, { name: 'Apartment', sort_key: 'm' });
  await macAccount.write('collections', studio, { name: 'Studio', sort_key: 't' });
  await macAccount.sync();
  harness = await startHarness();
  options = await signIn(harness, user.email, user.password);
  // The extension pulls the collections before the first menu click.
  await waitFor(
    options,
    () => {
      void browser.runtime.sendMessage({ cmd: 'syncNow' });
      const select = document.querySelector<HTMLSelectElement>('#default-collection');
      return [...(select?.options ?? [])].some((o) => o.text === 'Studio');
    },
    undefined,
    30_000,
  );
});

afterEach((context) => {
  if (context.task.result?.state === 'fail') failed = true;
});

afterAll(async () => {
  if (failed && harness) console.log(await extensionLog(harness).catch(String));
  await harness?.close();
  mac?.install.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const select = (table: string, filter: Record<string, string>) =>
  stack.select(table, { user_id: `eq.${user.id}`, ...filter }) as Promise<Row[]>;

/** The user's items with this type and source, once `count` exist. */
function items(type: string, sourceUrl: string, count = 1): Promise<Row[]> {
  return poll(
    () => select('items', { type: `eq.${type}`, source_url: `eq.${sourceUrl}` }),
    (rows) => rows.length >= count,
  );
}

/** The live collections of an item on the server. */
async function collectionsOf(itemId: string): Promise<string[]> {
  const adds = await select('item_collections', { item_id: `eq.${itemId}` });
  return adds.filter((a) => a.deleted_at === null).map((a) => a.collection_id as string);
}

/** Center of an element, in the page or in the newest HUD card (`hud: true`). */
function point(page: Page, selector: string, hud = false) {
  return page.evaluate(
    (sel, inHud) => {
      const root = inHud
        ? [
            ...(document
              .getElementById('saver-hud-host')
              ?.shadowRoot?.querySelectorAll<HTMLElement>('.card') ?? []),
          ].at(-1)
        : document;
      const el = root?.querySelector<HTMLElement>(sel);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
    },
    selector,
    hud,
  );
}

/** A trusted click on an element of the newest HUD card, once it is there. */
async function clickInHud(page: Page, selector: string): Promise<void> {
  await waitFor(
    page,
    (sel) => {
      const cards = document
        .getElementById('saver-hud-host')
        ?.shadowRoot?.querySelectorAll('.card');
      return !!cards?.[cards.length - 1]?.querySelector(sel);
    },
    selector,
  );
  const at = await point(page, selector, true);
  if (!at) throw new Error(`the HUD has no ${selector}`);
  await page.mouse.click(at.x, at.y);
}

async function menu(page: Page, menuId: string, selector: string): Promise<void> {
  const at = await point(page, selector);
  if (!at) throw new Error(`the page has no ${selector}`);
  await clickContextMenuItem(harness.browser, page, harness.extensionId, menuId, at);
}

async function fixture(path: string): Promise<{ page: Page; url: string }> {
  const page = await harness.browser.newPage();
  const url = harness.fixtureUrl(path);
  await page.goto(url);
  return { page, url };
}

test('Save for later, then Collection and Add note in the HUD: the bookmark is in Apartment with its source and note', async () => {
  const { page, url } = await fixture('menus/page.html');
  await menu(page, 'save-for-later', '#plain');
  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Saved for later', detail: 'In Inbox' });
  expect(card.actions).toEqual(['close', 'add-note', 'tags', 'collection']);

  await clickInHud(page, 'button[data-action="collection"]');
  await clickInHud(page, `button[data-action="pick-collection"][data-collection="${apartment}"]`);
  await waitFor(
    page,
    () => {
      const cards = document
        .getElementById('saver-hud-host')
        ?.shadowRoot?.querySelectorAll('.card');
      return cards?.[cards.length - 1]?.querySelector('.detail')?.textContent === 'In Apartment';
    },
    undefined,
  );
  await clickInHud(page, 'button[data-action="add-note"]');
  await page.keyboard.type('Measure the hallway first');
  await clickInHud(page, 'button[data-action="save-note"]');

  const [bookmark] = await poll(
    () => items('bookmark', url),
    (rows) => rows[0]?.body_md === 'Measure the hallway first',
  );
  expect(bookmark).toMatchObject({
    id: card.item,
    captured_by: 'extension',
    title: 'Hallway lamp and side table | Saver Fixtures',
    source_title: 'Hallway lamp and side table | Saver Fixtures',
    source_domain: '127.0.0.1',
    body_md: 'Measure the hallway first',
  });
  expect(
    await poll(
      () => collectionsOf(card.item),
      (c) => c.length === 1,
    ),
  ).toEqual([apartment]);

  // A second click finds the same bookmark.
  await menu(page, 'save-for-later', '#plain');
  await poll(
    () => hudCards(page),
    (cards) => cards.some((c) => c.item === card.item && c.title === 'Already saved for later'),
  );
  expect(await items('bookmark', url)).toHaveLength(1);
  await page.close();
});

test('Save link for later saves the link as a link item', async () => {
  const { page, url } = await fixture('menus/page.html');
  await menu(page, 'save-link', '#link');
  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Link saved for later' });
  const href = harness.fixtureUrl('reading/short.html');
  const [link] = await items('link', href);
  expect(link).toMatchObject({
    id: card.item,
    title: null,
    source_title: 'Care guide for walnut tables',
  });
  expect(await select('items', { source_url: `eq.${url}`, type: 'eq.link' })).toEqual([]);
  await page.close();
});

test('Save selection saves a text item whose body is the selection', async () => {
  const { page, url } = await fixture('menus/page.html');
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('quote')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await menu(page, 'save-selection', '#quote');
  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Selection saved' });
  // The selection is the content, so there is no separate note.
  expect(card.actions).toEqual(['close', 'tags', 'collection']);
  const [text] = await poll(
    () => items('text', url),
    (rows) => typeof rows[0]?.body_md === 'string',
  );
  expect(text).toMatchObject({
    id: card.item,
    body_md: 'A narrow table keeps the hallway clear and gives the lamp a place to stand.',
    source_title: 'Hallway lamp and side table | Saver Fixtures',
  });
  await page.close();
});

async function imageMenu(page: Page, menuId: string): Promise<void> {
  await targetPoint(page);
  await page.waitForFunction(
    () => (document.getElementById('target') as HTMLImageElement).complete,
  );
  await menu(page, menuId, '#target');
}

/** The first HUD card that is not in `known` and has left "Saving…". */
async function newCard(page: Page, known: Set<string>) {
  const cards = await poll(
    () => hudCards(page),
    (list) => list.some((c) => !known.has(c.item) && c.phase !== 'saving'),
  );
  const card = cards.find((c) => !known.has(c.item) && c.phase !== 'saving')!;
  known.add(card.item);
  return card;
}

async function savedImage(page: Page, url: string, count: number, known = new Set<string>()) {
  const card = await newCard(page, known);
  expect(card.phase).toBe('saved');
  const list = await items('image', url, count);
  const item = list.find((i) => i.id === card.item)!;
  expect(item).toBeDefined();
  const assets = await poll(
    () => select('assets', { item_id: `eq.${card.item}` }),
    (rows) => rows.some((a) => a.role === 'original'),
  );
  expect(assets.find((a) => a.role === 'original')).toMatchObject({ mime: 'image/png' });
  return card;
}

test('Save image saves to Inbox; Add to image board saves to a recent collection', async () => {
  const { page, url } = await fixture('menus/page.html');
  const known = new Set<string>();
  await imageMenu(page, 'save-image');
  const inbox = await savedImage(page, url, 1, known);
  expect(inbox.detail).toBe('In Inbox');
  expect(await collectionsOf(inbox.item)).toEqual([]);

  // Apartment holds the bookmark of the first test, so it is the first recent collection.
  await imageMenu(page, 'image-board-recent-0');
  const board = await savedImage(page, url, 2, known);
  expect(board.detail).toBe('In Apartment');
  expect(
    await poll(
      () => collectionsOf(board.item),
      (c) => c.length === 1,
    ),
  ).toEqual([apartment]);
  await page.close();
});

test('Choose… opens the picker; Use for new saves makes the choice the remembered collection', async () => {
  const { page, url } = await fixture('menus/page.html');
  const before = (await select('items', { type: 'eq.image', source_url: `eq.${url}` })).length;
  const known = new Set<string>();
  await imageMenu(page, 'image-board-choose');
  const chosen = await savedImage(page, url, before + 1, known);
  // The picker is open at once.
  await clickInHud(page, 'input[data-role="remember"]');
  await clickInHud(page, `button[data-action="pick-collection"][data-collection="${studio}"]`);
  expect(
    await poll(
      () => collectionsOf(chosen.item),
      (c) => c[0] === studio,
    ),
  ).toEqual([studio]);
  const [settings] = await poll(
    () => select('user_settings', { id: `eq.${user.id}` }),
    (rows) => rows[0]?.default_collection_id === studio,
  );
  expect(settings.default_collection_id).toBe(studio);

  // The next one-shot save goes to the remembered collection.
  await imageMenu(page, 'save-image');
  const next = await savedImage(page, url, before + 2, known);
  expect(next.detail).toBe('In Studio');
  expect(
    await poll(
      () => collectionsOf(next.item),
      (c) => c.length === 1,
    ),
  ).toEqual([studio]);
  await page.close();
});

test('Save item saves a product with its values and cover; Save for reading saves an article', async () => {
  const { page, url } = await fixture('menus/product.html');
  await menu(page, 'save-item', '#plain');
  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Item saved', detail: 'In Studio' });
  const [product] = await items('product', url);
  expect(product).toMatchObject({ id: card.item, title: 'Brass Desk Lamp' });
  const [details] = await poll(
    () => select('product_details', { id: `eq.${card.item}` }),
    (rows) => Array.isArray(rows[0]?.gallery),
  );
  expect(details).toMatchObject({
    site: 'generic',
    listing_id: 'BL-200',
    shop: 'Lamp Shop',
    price: 89,
    currency: 'USD',
  });
  const assets = await select('assets', { item_id: `eq.${card.item}`, role: 'eq.original' });
  expect(details.gallery).toEqual([assets[0].id]);
  expect(assets[0]).toMatchObject({ acquisition: 'page_local', mime: 'image/png' });
  expect(await select('auction_details', { id: `eq.${card.item}` })).toEqual([]);
  await page.close();

  const reading = await fixture('reading/article.html?from=menus');
  await menu(reading.page, 'save-for-reading', 'p');
  const saved = await settledHud(reading.page);
  expect(saved).toMatchObject({ phase: 'saved', title: 'Saved for reading' });
  const [article] = await items('article', reading.url);
  expect(article.id).toBe(saved.item);
  await reading.page.close();
});

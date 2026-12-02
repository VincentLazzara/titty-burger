// e2e:web_capture (WP-10.28, R-51, ADR-0015 §4, TEST-42): saving from the web, on a production
// build under the CSP. On Home, a pasted URL becomes a bookmark, two dropped images and a PDF
// become two images and a file with their originals uploaded, and a quick note written in the
// capture bar saves with ⌘↵ (Ctrl↵ here). In a collection, a pasted URL joins that collection.
// Each appears where it was made with captured_by = 'web' on the server, and the link gets its
// preview: the tab's call to the link-preview Edge Function is answered by a stub (request
// interception, as web_link_preview.spec.ts does), so no real site is read.
//
// Real input (WP-10.74 round 2): text is pasted with a real ⌘V from the system clipboard
// (Firefox's async-clipboard test prefs, as web_page_text.spec.ts does), after a real Esc has
// taken the focus out of the capture field. The note's toast says where it went and its Open
// shows it (AU-8); words typed just before a switch of collection or a reload are kept (AU-11).
// The review of round 2: Open ends a ⌘K search that is on; Show (several links) and a paste on a
// page with tabs show the cards on the tab they are on, the page body ("Overview") too; the
// card's mark waits while the note is open over the page. A failed test leaves no draft behind
// for the next (afterEach), and every test waits for the first sync (it can run alone).
// Files dropped on the window are still a built DragEvent: headless Firefox starts a native drag
// but never fires its drop (audit H3, dnd.json), so the drop is checked with the bytes a drop
// carries, and the native drop is not run (vitest:capture_drop covers the handler).
import { loadStack } from '@saver/extension/blob/test-stack';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { HTTPRequest, Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import {
  hasText,
  ORIGIN,
  poll,
  press as pressOn,
  signIn,
  startWeb,
  synced,
  waitFor,
  type WebHarness,
} from './harness';
import { pageBlockId } from '../src/core/page/ids';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

const LINK = 'https://www.example.org/azulejo-museum';
const TRIP_LINK = 'https://www.example.org/tram-28-timetable';
const FUNCTION = `${loadStack().url}/functions/v1/link-preview`;
const CORS = {
  'access-control-allow-origin': ORIGIN,
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  vary: 'Origin',
};

function stub(request: HTTPRequest): void {
  if (request.url() !== FUNCTION) {
    void request.continue();
    return;
  }
  if (request.method() === 'OPTIONS') {
    void request.respond({ status: 204, headers: CORS, body: '' });
    return;
  }
  void request.respond({
    status: 200,
    headers: CORS,
    contentType: 'application/json',
    body: JSON.stringify({
      title: 'National Azulejo Museum',
      description: 'Five centuries of Portuguese tiles in a sixteenth-century convent.',
      siteName: 'Museu do Azulejo',
      themeColor: '#1f5fa8',
      canonical: LINK,
    }),
  });
}

/** The user's items on the server, newest first. */
const serverItems = () =>
  stack.select('items', { user_id: `eq.${seeded.user.id}`, captured_by: 'eq.web' });

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const FIELD = '[data-capture-bar][data-variant="side"] [data-quick-note]';
/** Lisbon trip's entry in the sidebar. */
const TRIP_ENTRY = () => `li[data-place="collection"] a[href="#/c/${seeded.ids.trip}"]`;
const OVERLAY = '[role="dialog"][aria-modal]';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function chord(key: string) {
  await page.keyboard.down(MOD);
  await page.keyboard.press(key as never);
  await page.keyboard.up(MOD);
}

/**
 * Clicks into the sidebar's capture field and waits for it to finish opening (a person's typing
 * takes longer than its 200 ms; the keys after this come at full speed).
 */
async function openField(): Promise<void> {
  await page.click(FIELD);
  await waitFor(
    page,
    () => {
      const bar = document.querySelector('[data-capture-bar][data-variant="side"]');
      return bar?.getAttribute('data-open') === 'true' && bar.getAnimations().length === 0;
    },
    undefined,
  );
}

/** The caret to the end of the field's text (End stops at the end of a wrapped line). */
async function toEnd(): Promise<void> {
  if (MOD === 'Meta') await chord('ArrowDown');
  else await chord('End');
}

/** The library is drawn, synced, and its sidebar lists Lisbon trip. */
async function ready(): Promise<void> {
  await waitFor(
    page,
    () => document.querySelector('[data-quick-note]') !== null,
    undefined,
    30_000,
  );
  await synced(page);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, TRIP_ENTRY(), 30_000);
}

/** The tab shown on the page, by its name. */
const shownTab = () =>
  page.evaluate(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent);

/** A real press on the page's tab named `name`, and the page shows it. */
async function showTab(name: string): Promise<void> {
  await waitFor(
    page,
    (n) => [...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent === n),
    name,
    30_000,
  );
  await pressOn(page, { selector: '[role="tab"]', text: name });
  await waitFor(
    page,
    (n) => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === n,
    name,
  );
}

/** The card of `id` is drawn whole on screen, marked, with nothing over it. */
const cardShown = (id: string) =>
  waitFor(
    page,
    ([itemId, overlay]) => {
      const card = document.querySelector(`[data-item="${itemId}"]`);
      if (!card || document.querySelector(overlay)) return false;
      const r = card.getBoundingClientRect();
      return card.hasAttribute('data-search-hit') && r.top >= 0 && r.bottom <= innerHeight;
    },
    [id, OVERLAY] as const,
  );

/**
 * Watches the drafts table in the page (AU-11): when the capture field last changed, and when the
 * table was written since. The 250 ms timer can't write sooner than 250 ms after the change, so
 * a write sooner was the keep of the bar that went (or the page that went). A test aid that only
 * looks: the gestures stay real.
 */
async function watchKeeps(): Promise<void> {
  await page.evaluate(() => {
    type Keeps = { input: number; writes: number[] };
    const w = window as unknown as { keeps?: Keeps };
    if (w.keeps) return;
    const keeps: Keeps = (w.keeps = { input: 0, writes: [] });
    document.addEventListener(
      'input',
      () => {
        keeps.input = performance.now();
        keeps.writes = [];
      },
      true,
    );
    for (const name of ['put', 'delete'] as const) {
      const real = IDBObjectStore.prototype[name] as (...a: unknown[]) => IDBRequest;
      IDBObjectStore.prototype[name] = function (this: IDBObjectStore, ...a: unknown[]) {
        if (this.name === 'drafts') keeps.writes.push(performance.now());
        return real.apply(this, a);
      } as never;
    }
  });
}

/** How long after the field's last change the drafts table was first written; null: not yet. */
const firstKeep = () =>
  page.evaluate(() => {
    const k = (window as unknown as { keeps: { input: number; writes: number[] } }).keeps;
    return k.writes.length ? Math.round(k.writes[0] - k.input) : null;
  });

/**
 * Empties the sidebar's capture field with real keys, lets it go, and waits for the bar to close:
 * Esc closes it at once, and the entries below slide up while it does, so a click aimed at one
 * then lands on another (a run on a busy machine went to the wrong place that way).
 */
async function emptyField(): Promise<void> {
  await page.click(FIELD);
  await chord('a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => {
      const bar = document.querySelector('[data-capture-bar][data-variant="side"]');
      return bar?.getAttribute('data-open') === 'false' && bar.getAnimations().length === 0;
    },
    undefined,
  );
}

/** A press as a person makes it: the pointer moves there in steps, the button is held 120 ms. */
async function press(selector: string): Promise<void> {
  const box = (await (await page.$(selector))!.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.down();
  await new Promise((r) => setTimeout(r, 120));
  await page.mouse.up();
}

/**
 * Pastes outside any field with a real ⌘V: the text goes on the system clipboard, a real Esc in
 * the sidebar's capture field lets the focus go (no field has it), then ⌘V.
 */
async function pasteText(text: string): Promise<void> {
  await page.click(FIELD);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.activeElement?.closest('input, textarea'), undefined);
  await page.evaluate(async (t) => {
    await navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': new Blob([t], { type: 'text/plain' }) }),
    ]);
  }, text);
  await chord('v');
}

/**
 * Files dropped on the window. Not the real gesture: headless Firefox never fires a native drop
 * (audit H3), so this dispatches the DragEvents a drop would, with the files it would carry.
 */
async function dropFiles(files: { name: string; type: string; text?: string; png?: true }[]) {
  await page.evaluate(async (list) => {
    const data = new DataTransfer();
    for (const f of list) {
      let body: BlobPart = f.text ?? '';
      if (f.png) {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 48;
        const g = canvas.getContext('2d')!;
        g.fillStyle = f.name.includes('blue') ? '#2f6db8' : '#e8a317';
        g.fillRect(0, 0, 64, 48);
        body = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
      }
      data.items.add(new File([body], f.name, { type: f.type }));
    }
    const fire = (type: string) =>
      document.body.dispatchEvent(
        new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
      );
    fire('dragenter');
    fire('dragover');
    fire('drop');
  }, files);
}

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-capture');
  // Lisbon trip's page has tabs, as the user's pages do: Notes (shown first), then To Do; its
  // cards are on a tab of their own.
  const trip = seeded.ids.trip;
  const notesTab = uuid7();
  const doc = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const blocks: [string, Record<string, unknown>][] = [
    [pageBlockId(trip), { parent_id: null, kind: 'page', sort_key: null, block_props: {} }],
    [notesTab, { parent_id: null, kind: 'tab', sort_key: 'V', block_props: { name: 'Notes' } }],
    [uuid7(), { parent_id: null, kind: 'tab', sort_key: 'l', block_props: { name: 'To Do' } }],
    [
      uuid7(),
      {
        parent_id: notesTab,
        kind: 'text',
        sort_key: 'V',
        block_props: { style: 'body', doc: doc('Trams before nine') },
      },
    ],
  ];
  for (const [id, fields] of blocks)
    await seeded.account.write('page_blocks', id, { collection_id: trip, ...fields });
  // Kitchen's cards are under its first tab (cards_place 'first', what removing the Cards tab
  // does), and its first tab is its body, "Overview", with a line on it; then Plans and Shopping.
  const kitchen = seeded.ids.kitchen;
  const kitchenBlocks: [string, Record<string, unknown>][] = [
    [
      pageBlockId(kitchen),
      { parent_id: null, kind: 'page', sort_key: null, block_props: { cards_place: 'first' } },
    ],
    [
      uuid7(),
      {
        parent_id: null,
        kind: 'text',
        sort_key: 'V',
        block_props: { style: 'body', doc: doc('Measure the counter') },
      },
    ],
    [uuid7(), { parent_id: null, kind: 'tab', sort_key: 'k', block_props: { name: 'Plans' } }],
    [uuid7(), { parent_id: null, kind: 'tab', sort_key: 'l', block_props: { name: 'Shopping' } }],
  ];
  for (const [id, fields] of kitchenBlocks)
    await seeded.account.write('page_blocks', id, { collection_id: kitchen, ...fields });
  await seeded.account.sync();
  // The async clipboard without a prompt (test builds only), so the test can fill it.
  web = await startWeb({
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
    },
  });
  page = await web.open('#/');
  await page.setViewport({ width: 1280, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', stub);
  await signIn(page, seeded.user);
  // The first sync too, or a test run alone (-t) finds no Lisbon trip in the sidebar.
  await ready();
});

// A failed test leaves its words in a capture field and its page as it was, and the tests after
// it failed on that: start again on Home with no drafts.
afterEach(async (ctx) => {
  if (ctx.task.result?.state !== 'fail') return;
  await page.goto(`${ORIGIN}/#/`);
  await page.reload();
  await ready();
  await page.evaluate(async (db) => {
    for (const k of Object.keys(localStorage))
      if (k.startsWith('saver:draft-rescue:')) localStorage.removeItem(k);
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(db);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('drafts', 'readwrite');
        tx.objectStore('drafts').clear();
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, `saver-web-prefs-${seeded.user.id}`);
  await page.reload();
  await ready();
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('a URL pasted on Home saves a bookmark that gets its preview', async () => {
  await pasteText(LINK);
  await hasText(page, 'Saved 1 item');
  const rows = await poll(serverItems, (r) => r.some((i) => i.source_url === LINK), 30_000);
  const link = rows.find((i) => i.source_url === LINK)!;
  expect(link).toMatchObject({
    type: 'bookmark',
    captured_by: 'web',
    // The domain as every client stores it (the shared url rules drop a leading www.).
    source_domain: 'example.org',
  });
  // In no collection: it shows on Home's "Not in a collection" feed.
  expect(await stack.select('item_collections', { item_id: `eq.${link.id}` })).toEqual([]);
  const previewed = await poll(
    () => stack.select('items', { id: `eq.${link.id}` }),
    (r) => r[0]?.source_site_name === 'Museu do Azulejo',
    30_000,
  );
  expect(previewed[0].preview_checked_at).not.toBeNull();
});

test('two images and a PDF dropped on Home save with their originals uploaded (built drop: native drop not run)', async () => {
  await dropFiles([
    { name: 'tile-blue.png', type: 'image/png', png: true },
    { name: 'tile-amber.png', type: 'image/png', png: true },
    { name: 'Lease.pdf', type: 'application/pdf', text: '%PDF-1.4\n% e2e\n' },
  ]);
  await hasText(page, 'Saved 3 items');
  const rows = await poll(
    serverItems,
    (r) => r.filter((i) => i.type === 'image').length === 2 && r.some((i) => i.type === 'file'),
    30_000,
  );
  const file = rows.find((i) => i.type === 'file')!;
  expect(file.title).toBe('Lease.pdf');
  for (const item of rows.filter((i) => i.type !== 'bookmark')) {
    const originals = await poll(
      () => stack.select('assets', { item_id: `eq.${item.id}`, role: 'eq.original' }),
      (a) => a[0]?.state === 'uploaded',
      30_000,
    );
    expect(originals[0]).toMatchObject({ state: 'uploaded', acquisition: 'import' });
  }
});

test('a quick note written in the bar saves with Ctrl↵; the toast says where and opens it', async () => {
  await page.click('[data-quick-note]');
  await waitFor(
    page,
    () => document.querySelector('[data-capture-bar]')?.getAttribute('data-open') === 'true',
    undefined,
  );
  await page.type('[data-quick-note]', 'Ask the museum about the tile workshop');
  await page.keyboard.down('Control');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  // AU-8: not just "Note saved": where it went, and Open.
  await hasText(page, 'Note saved to Home');
  const rows = await poll(serverItems, (r) => r.some((i) => i.type === 'note'), 30_000);
  const note = rows.find((i) => i.type === 'note')!;
  expect(note).toMatchObject({
    captured_by: 'web',
    body_md: 'Ask the museum about the tile workshop',
  });
  await page.click('[data-toast-action]');
  await waitFor(
    page,
    (id) =>
      location.hash === `#/?item=${id}` &&
      (document.querySelector('[role="dialog"][aria-modal]')?.textContent ?? '').includes(
        'Ask the museum about the tile workshop',
      ),
    note.id as string,
  );
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') === null,
    undefined,
  );
});

// AU-11: the bar keeps its draft 250 ms after the last key, and leaving it cleared that wait.
//
// The race is the test's to set up, not to assume: real keys, then one real click on Home, and
// the drafts table says who kept the words. Written sooner than 250 ms after the last change, it
// was the bar that went (the timer can't fire sooner); later, the timer won the race and the try
// proves nothing, though the words must still come back. On a loaded machine the switch (the
// click, Firefox's hashchange, the render) can take over 250 ms (review: 294 ms), so the test
// tries up to five times for one try that proves it. Every try checks the words.
const TRIES = 5;

test('words typed just before switching collections, or a reload, are kept', async ({
  annotate,
}) => {
  const proved: (number | null)[] = [];
  await page.click(TRIP_ENTRY());
  await waitFor(page, (id) => location.hash === `#/c/${id}`, seeded.ids.trip);
  for (let i = 1; i <= TRIES && !proved.some((ms) => ms !== null && ms < 250); i++) {
    const words = `Tile workshop on Tuesday, try ${i}`;
    await waitFor(
      page,
      (sel) =>
        (document.querySelector(sel) as HTMLInputElement | null)?.placeholder.includes(
          'Lisbon trip',
        ) === true,
      FIELD,
    );
    await watchKeeps();
    await openField();
    // Aimed while the open bar holds still; then one real click, right after the last key.
    const home = (await (await page.$('li[data-place="home"] a'))!.boundingBox())!;
    await page.keyboard.type(words);
    await page.mouse.click(home.x + home.width / 2, home.y + home.height / 2);
    await waitFor(page, () => location.hash === '#/', undefined);
    await waitFor(
      page,
      () => (window as unknown as { keeps: { writes: number[] } }).keeps.writes.length > 0,
      undefined,
    );
    proved.push(await firstKeep());
    await page.click(TRIP_ENTRY());
    await waitFor(
      page,
      ([sel, want]) => (document.querySelector(sel) as HTMLTextAreaElement | null)?.value === want,
      [FIELD, words] as const,
      10_000,
    );
    if (proved.at(-1)! >= 250) await emptyField();
  }
  expect(
    proved.some((ms) => ms !== null && ms < 250),
    `no switch came inside the 250 ms in ${TRIES} tries (the first keep after the last key, ms: ` +
      `${proved.join(', ')}): the machine is too busy to set up the race`,
  ).toBe(true);
  await annotate(`switch: the first keep after the last key, ms, per try: ${proved.join(', ')}`);

  // The same just before a reload (⌘R): the page goes, and the words come back with it. The keep
  // the page starts as it goes is an IndexedDB write Firefox drops; the rescue in localStorage
  // brings them back. pagehide's timeStamp is when the page began to go, before any handler.
  let text = (await page.$eval(FIELD, (el) => (el as HTMLTextAreaElement).value)) as string;
  const reloads: { early: boolean; rescued: boolean }[] = [];
  for (let i = 1; i <= TRIES && !reloads.some((r) => r.early); i++) {
    await watchKeeps();
    await page.evaluate(() => {
      const keeps = (window as unknown as { keeps: { writes: number[] } }).keeps;
      addEventListener(
        'pagehide',
        (e) => {
          const rescued = Object.entries(localStorage)
            .filter(([k]) => k.startsWith('saver:draft-rescue:'))
            .map(([, v]) => (JSON.parse(v) as { text: string }).text);
          sessionStorage.setItem(
            'zz-reload',
            JSON.stringify({ early: !keeps.writes.some((t) => t < e.timeStamp), rescued }),
          );
        },
        { once: true },
      );
    });
    await openField();
    await toEnd();
    const more = `, ${9 + i} am`;
    await page.keyboard.type(more);
    text += more;
    await page.reload();
    await waitFor(
      page,
      ([sel, want]) => (document.querySelector(sel) as HTMLTextAreaElement | null)?.value === want,
      [FIELD, text] as const,
      30_000,
    );
    const seen = await page.evaluate(
      () =>
        JSON.parse(sessionStorage.getItem('zz-reload')!) as { early: boolean; rescued: string[] },
    );
    reloads.push({ early: seen.early, rescued: seen.rescued.includes(text) });
    // Gone before the timer kept them: the rescue had them.
    if (seen.early) expect(seen.rescued).toContain(text);
    await ready();
  }
  expect(
    reloads.some((r) => r.early),
    `the page never went inside the 250 ms in ${TRIES} tries: ${JSON.stringify(reloads)}`,
  ).toBe(true);
  await annotate(`reload, per try: ${JSON.stringify(reloads)}`);
  // Leave the bar empty for the tests after this one.
  await emptyField();
});

// Round 2: a press on a sidebar entry takes the focus on its pointerdown. The bar closed then,
// the entries below slid up under the pointer, and the release landed on another one: the press
// did nothing (the probe: down on Home, up on Read later, the click on the list).
test('a press on a sidebar entry just after typing goes there', async () => {
  const trip = seeded.ids.trip;
  await page.click(`li[data-place="collection"] a[href="#/c/${trip}"]`);
  await waitFor(page, (id) => location.hash === `#/c/${id}`, trip);
  await openField();
  await page.keyboard.type('Ask about the tram pass');
  await press('li[data-place="home"] a');
  await waitFor(page, () => location.hash === '#/', undefined, 5_000);
  await openField();
  await page.keyboard.type('Buy a tile for Ana');
  await press(`li[data-place="collection"] a[href="#/c/${trip}"]`);
  await waitFor(page, (id) => location.hash === `#/c/${id}`, trip, 5_000);
  // Each place kept its words; leave both bars empty.
  await waitFor(
    page,
    (sel) =>
      (document.querySelector(sel) as HTMLTextAreaElement | null)?.value ===
      'Ask about the tram pass',
    FIELD,
  );
  for (const place of [
    `li[data-place="collection"] a[href="#/c/${trip}"]`,
    'li[data-place="home"] a',
  ]) {
    await page.click(place);
    await emptyField();
  }
});

// AU-8 on a page with tabs: the note saved there was on no tab shown (the user's Organization page
// showed Overview). The toast's Open shows the note, and the page under it the tab its cards are
// on, at the note's card, marked. Review: the mark ran out under the note (2.4 s) before anyone
// could see it; it waits now, so the test reads the note for 3 s first.
test('a note saved on a page with tabs: Open shows it, and the page its card', async () => {
  await page.click(TRIP_ENTRY());
  await showTab('Notes');
  await openField();
  await page.keyboard.type('Ask for the tram pass at the kiosk');
  await chord('Enter');
  await hasText(page, 'Note saved to Lisbon trip');
  const rows = await poll(
    serverItems,
    (r) => r.some((i) => i.body_md === 'Ask for the tram pass at the kiosk'),
    30_000,
  );
  const note = rows.find((i) => i.body_md === 'Ask for the tram pass at the kiosk')!;
  // Not on the tab shown.
  expect(await page.$(`[data-item="${note.id as string}"]`)).toBeNull();
  await page.click('[data-toast-action]');
  await waitFor(
    page,
    (sel) =>
      (document.querySelector(sel)?.textContent ?? '').includes(
        'Ask for the tram pass at the kiosk',
      ),
    OVERLAY,
  );
  await sleep(3000);
  await page.keyboard.press('Escape');
  await cardShown(note.id as string);
  expect(await shownTab()).not.toBe('Notes');
});

// Review: Show, after several links, asked the page for nothing: on a page with tabs the links
// were on no tab shown ("2 links saved to Lisbon trip [Show]", then still Notes, no card).
test('Show, after links saved on a page with tabs, shows their cards on the Cards tab', async () => {
  const urls = ['https://www.example.org/tram-pass', 'https://www.example.org/tile-workshop'];
  await page.click(TRIP_ENTRY());
  await showTab('Notes');
  await openField();
  await page.keyboard.type(urls[0]);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.keyboard.type(urls[1]);
  await page.keyboard.press('Enter');
  await hasText(page, '2 links saved to Lisbon trip');
  const rows = await poll(
    serverItems,
    (r) => urls.every((u) => r.some((i) => i.source_url === u)),
    30_000,
  );
  const ids = urls.map((u) => rows.find((i) => i.source_url === u)!.id as string);
  expect(await page.$eval('[data-toast-action]', (el) => el.textContent?.trim())).toBe('Show');
  await page.click('[data-toast-action]');
  await waitFor(
    page,
    (list) => list.every((id) => document.querySelector(`[data-item="${id}"][data-search-hit]`)),
    ids,
  );
  expect(await shownTab()).not.toBe('Notes');
});

// Review: ⌘K "tram", a note written and saved, then Open: the note opened, but under it the main
// area kept the search's results, without the note, and Esc came back to them.
test('Open while a ⌘K search is on ends the search, and Home shows the note', async () => {
  await page.click('li[data-place="home"] a');
  await waitFor(page, () => location.hash === '#/', undefined);
  await chord('k');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') === true,
    undefined,
  );
  await page.keyboard.type('tram');
  await waitFor(page, () => document.querySelector('[data-search-results]') !== null, undefined);
  await openField();
  await page.keyboard.type('Shelf heights for the pantry closet');
  await chord('Enter');
  await hasText(page, 'Note saved to Home');
  await page.click('[data-toast-action]');
  await waitFor(
    page,
    (sel) =>
      (document.querySelector(sel)?.textContent ?? '').includes(
        'Shelf heights for the pantry closet',
      ),
    OVERLAY,
  );
  const id = await page.evaluate(() =>
    new URLSearchParams(location.hash.split('?')[1]).get('item'),
  );
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    ([itemId, overlay]) =>
      !document.querySelector(overlay) &&
      !document.querySelector('[data-search-results]') &&
      document.querySelector(`main [data-item="${itemId}"]`) !== null,
    [id!, OVERLAY] as const,
  );
  expect(await page.$eval('[data-search]', (el) => (el as HTMLInputElement).value)).toBe('');
});

// Review: the cards under the first tab, the page body ("Overview"): the reveal read the body's
// id (null) as "no switch needed", so Open left the page on Shopping, with no card.
test('Open on a page whose cards are under Overview, from another tab, shows Overview at the card', async () => {
  await page.goto(`${ORIGIN}/#/c/${seeded.ids.kitchen}`);
  await showTab('Shopping');
  await openField();
  await page.keyboard.type('Measure the shelf for the mixer');
  await chord('Enter');
  await hasText(page, 'Note saved to Kitchen');
  const rows = await poll(
    serverItems,
    (r) => r.some((i) => i.body_md === 'Measure the shelf for the mixer'),
    30_000,
  );
  const note = rows.find((i) => i.body_md === 'Measure the shelf for the mixer')!;
  await page.click('[data-toast-action]');
  await waitFor(page, (sel) => document.querySelector(sel) !== null, OVERLAY);
  await page.keyboard.press('Escape');
  await cardShown(note.id as string);
  expect(await shownTab()).toBe('Overview');
});

// The same mistake in AU-7's line reveal: a line in the page body, found with ⌘K while the page was
// left on another tab, opened the page on that tab, without the line.
test('⌘K on a page left on another tab: a line in the body opens Overview at the line', async () => {
  await page.goto(`${ORIGIN}/#/c/${seeded.ids.kitchen}`);
  await showTab('Plans');
  await chord('k');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') === true,
    undefined,
  );
  await page.keyboard.type('Measure the counter');
  await waitFor(page, () => document.querySelector('[data-page-hit]') !== null, undefined);
  await pressOn(page, { selector: '[data-page-hit]' });
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll('[data-block][data-search-hit]')].some((b) =>
        b.textContent?.includes('Measure the counter'),
      ),
    undefined,
  );
  expect(await shownTab()).toBe('Overview');
});

// The paste's toast keeps Undo; the page shows what it saved, on the tab its cards are on
// (review: on Notes, what was pasted was on no tab shown).
test('a URL pasted in a collection joins it, and the page shows its card', async () => {
  await page.goto(`${ORIGIN}/#/c/${seeded.ids.trip}`);
  await waitFor(page, () => document.querySelector('nav[aria-label]') !== null, undefined, 30_000);
  await showTab('Notes');
  await pasteText(TRIP_LINK);
  await hasText(page, 'Saved 1 item to Lisbon trip');
  const rows = await poll(serverItems, (r) => r.some((i) => i.source_url === TRIP_LINK), 30_000);
  const link = rows.find((i) => i.source_url === TRIP_LINK)!;
  const memberships = await poll(
    () => stack.select('item_collections', { item_id: `eq.${link.id}` }),
    (m) => m.length > 0,
  );
  expect(memberships.map((m) => m.collection_id)).toEqual([seeded.ids.trip]);
  await cardShown(link.id as string);
  expect(await shownTab()).not.toBe('Notes');
});

test('files dragged over the window show where they will go (built events: native drop not run)', async () => {
  await page.goto(`${ORIGIN}/#/c/${seeded.ids.trip}`);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  // Files dragged in from the desktop can't be made in headless Firefox (audit H3).
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'x.txt', { type: 'text/plain' }));
    document.body.dispatchEvent(
      new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true }),
    );
  });
  await waitFor(
    page,
    () =>
      document.querySelector('[data-capture-drop]')?.textContent?.includes('Lisbon trip') ?? false,
    undefined,
  );
  await page.evaluate(() =>
    document.body.dispatchEvent(new DragEvent('dragend', { bubbles: true })),
  );
});

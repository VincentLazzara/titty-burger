// e2e:web_page_text (E1–E4, docs/quality/2026-11-29-first-use.md; the user, 2026-11-29: "Can't
// paste notes without the whole thing borking", "WHY IS EVERY LINE A NEW LINE", "hitting enter
// caused a bunch of blank space that I had to delete each row one by one", "Would like to drag
// select text, edit all of them together"). The user's first night of notes, done for real in
// Firefox: the page has the shape of their Notes tab (a list, an empty line, a heading and its
// list), so a paste has blocks after it to land among. Text goes on the system clipboard and in
// with ⌘V / Ctrl+V, keys are pressed, the mouse drags across blocks, and ⌘C / Ctrl+C is read back
// from the clipboard. The order is checked on the page, after a reload and on the server.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { nodeId } from '../src/core/page/board';
import { sequence } from '../src/core/sortKey';
import { poll, press, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
let org = '';
let notesTab = '';
const ids: Record<string, string> = {};

/** ⌘ on a Mac, Ctrl elsewhere: the key the browser's own copy and paste use. */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const doc = (text: string) => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});

// The user's notes as they pasted them (2026-11-29), copied from a chat app.
const CLOSET = [
  'Closet',
  '- Closet as the charging spot (for the vacuum (?)). Downstairs closet probably has no outlet',
  '- Downstairs: big broom plus a handheld broom',
  '- Maybe a second corded one (vacuum?) downstairs',
  '- Easy to grab, but not mounted on the doors',
  '- Use the open-door space for storage',
  '- Inside of door: something fun to see when it opens.',
  '- Maybe a bar theme inside with bar wallpaper',
  '- Candy jars: clear, not airtight, easy to open, filled with Skittles',
].join('\n');
const CLOSET_ITEMS = CLOSET.split('\n')
  .slice(1)
  .map((l) => l.slice(2));

const SINK = ['Archive area: tools', 'Everything there was forgotten', 'Only needs: trash can'];
const PANTRY = ['Two systems: Active and Refill', 'Name: Refill, not Archive', 'Active: oatmeal'];

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-page-text');
  const { account } = seeded;
  org = uuid7();
  await account.write('collections', org, { name: 'Organization', sort_key: 'm', parent_id: null });
  const overview = uuid7();
  notesTab = uuid7();
  const tab = (id: string, key: string, name: string) =>
    account.write('page_blocks', id, {
      collection_id: org,
      parent_id: null,
      kind: 'tab',
      sort_key: key,
      block_props: { name },
    });
  await tab(overview, 'V', 'Overview');
  await tab(notesTab, 'l', 'Notes');
  // A to-do list on its own tab (the audit saw E1 interleave to-dos too).
  const todoTab = uuid7();
  await tab(todoTab, 'Z', 'To Do');
  const todoKeys = sequence(null, 3);
  for (const [n, text] of ['one', 'two', 'three'].entries()) {
    ids[`todo${n}`] = uuid7();
    await account.write('page_blocks', ids[`todo${n}`], {
      collection_id: org,
      parent_id: todoTab,
      kind: 'text',
      sort_key: todoKeys[n],
      block_props: { style: 'todo', checked: false, doc: doc(text) },
    });
  }
  const lines: [string, Record<string, unknown>][] = [
    ['sink', { doc: doc('Under the Sink') }],
    ...SINK.map((t, n): [string, Record<string, unknown>] => [
      `s${n}`,
      { style: 'bullet', doc: doc(t) },
    ]),
    ['empty', { doc: doc('') }],
    ['pantry', { doc: doc('Pantry') }],
    ...PANTRY.map((t, n): [string, Record<string, unknown>] => [
      `p${n}`,
      { style: 'bullet', doc: doc(t) },
    ]),
  ];
  const keys = sequence(null, lines.length);
  for (const [n, [name, props]] of lines.entries()) {
    ids[name] = uuid7();
    await account.write('page_blocks', ids[name], {
      collection_id: org,
      parent_id: notesTab,
      kind: 'text',
      sort_key: keys[n],
      block_props: props,
    });
  }
  // A whiteboard with two rectangles on its own tab, under a line of text.
  const boardTab = uuid7();
  await tab(boardTab, 'p', 'Board');
  ids.planLine = uuid7();
  await account.write('page_blocks', ids.planLine, {
    collection_id: org,
    parent_id: boardTab,
    kind: 'text',
    sort_key: 'V',
    block_props: { doc: doc('Plan') },
  });
  ids.board = uuid7();
  await account.write('page_blocks', ids.board, {
    collection_id: org,
    parent_id: boardTab,
    kind: 'board',
    sort_key: 'l',
    block_props: { title: 'Plan board', height: 420 },
  });
  for (const [n, x] of [40, 300].entries()) {
    const el = {
      id: `rect${n}`,
      type: 'rectangle',
      x,
      y: 60,
      width: 160,
      height: 100,
      angle: 0,
      strokeColor: '#1e1e1e',
      backgroundColor: '#a5d8ff',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      seed: 7 + n,
      version: 1,
      versionNonce: 11 + n,
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
      index: `a${n}`,
    };
    await account.write('page_blocks', nodeId(ids.board, el.id), {
      collection_id: org,
      parent_id: ids.board,
      kind: 'node',
      sort_key: el.index,
      block_props: { el },
    });
  }
  await account.sync();

  // The async clipboard without a prompt (test builds only), so the test can fill and read it.
  web = await startWeb({
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
    },
  });
  page = await web.open(`#/c/${org}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
  await openNotes();
}, 120_000);

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A real click on the page's tab `name` (round 2 review: it was a click() from JS). */
async function openTab(name: string, firstText: string) {
  await press(page, { selector: '[role="tab"]', text: name });
  await waitFor(
    page,
    (t) => [...document.querySelectorAll('[data-text-block]')].some((el) => el.textContent === t),
    firstText,
    20_000,
  );
}

const openNotes = () => openTab('Notes', 'Under the Sink');

/** The Notes tab's text blocks as drawn: [style, text]. */
const drawn = () =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.page-blocks > div > [data-block] [data-text-block]',
      ),
    ].map((el) => [el.dataset.style ?? '', el.querySelector('.page-rich')?.textContent ?? '']),
  );

/** The Notes tab's text blocks on the server, in their order: [style, text]. */
async function onServer() {
  const rows = (await stack.select('page_blocks', {
    collection_id: `eq.${org}`,
    parent_id: `eq.${notesTab}`,
    deleted_at: 'is.null',
  })) as { id: string; sort_key: string; block_props: Record<string, unknown> }[];
  rows.sort((a, b) =>
    a.sort_key < b.sort_key ? -1 : a.sort_key > b.sort_key ? 1 : a.id < b.id ? -1 : 1,
  );
  return rows.map((r) => {
    const d = r.block_props.doc as { content?: { text?: string }[] } | undefined;
    return [
      (r.block_props.style as string | undefined) ?? 'body',
      (d?.content ?? []).map((n) => n.text ?? '').join(''),
    ];
  });
}

/** Clicks into a text block at the end of its text, as a user does. */
async function clickInto(id: string, at: 'start' | 'end' = 'end') {
  await page.evaluate((blockId) => {
    document
      .querySelector<HTMLElement>(`[data-text-editor="${blockId}"]`)!
      .scrollIntoView({ block: 'center' });
  }, id);
  // Measured once the scroll and the page's layout (the dock's reserve) have settled.
  await pause(250);
  const box = await page.evaluate(
    (blockId, where) => {
      const r = document
        .querySelector<HTMLElement>(`[data-text-editor="${blockId}"]`)!
        .getBoundingClientRect();
      return { x: where === 'end' ? r.right - 16 : r.left + 2, y: r.top + r.height / 2 };
    },
    id,
    at,
  );
  await page.mouse.click(box.x, box.y);
  await waitFor(
    page,
    (blockId) => document.activeElement?.getAttribute('data-text-editor') === blockId,
    id,
  );
  await page.keyboard.press(at === 'end' ? 'End' : 'Home');
}

/** Puts text (and HTML) on the system clipboard. */
const toClipboard = (text: string, html?: string) =>
  page.evaluate(
    async (t, h) => {
      const parts: Record<string, Blob> = { 'text/plain': new Blob([t], { type: 'text/plain' }) };
      if (h) parts['text/html'] = new Blob([h], { type: 'text/html' });
      await navigator.clipboard.write([new ClipboardItem(parts)]);
    },
    text,
    html ?? '',
  );

async function chord(key: string) {
  await page.keyboard.down(MOD);
  await page.keyboard.press(key as never);
  await page.keyboard.up(MOD);
}

const before = () => [['body', 'Under the Sink'], ...SINK.map((t) => ['bullet', t])];
const after = () => [['body', 'Pantry'], ...PANTRY.map((t) => ['bullet', t])];

test('the user’s notes pasted into the empty line between two lists stay together, in order', async () => {
  await clickInto(ids.empty);
  await toClipboard(CLOSET);
  await chord('v');
  const expected = [
    ...before(),
    ['heading', 'Closet'],
    ...CLOSET_ITEMS.map((t) => ['bullet', t]),
    ...after(),
  ];
  await poll(drawn, (d) => d.length === expected.length);
  expect(await drawn()).toEqual(expected);
  // The caret ends the last pasted line.
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(CLOSET_ITEMS.at(-1));
  // Kept on the server in that order, and after a reload.
  expect(await poll(onServer, (rows) => rows.length === expected.length)).toEqual(expected);
  await page.reload();
  await waitFor(page, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
  await openNotes();
  await poll(drawn, (d) => d.length === expected.length);
  expect(await drawn()).toEqual(expected);
}, 90_000);

test('Enter in an empty bullet leaves the list, and Backspace takes an empty line in one press', async () => {
  const last = await page.evaluate(
    (text) =>
      [...document.querySelectorAll<HTMLElement>('[data-text-block]')].find(
        (el) => el.textContent === text,
      )?.dataset.textBlock ?? '',
    CLOSET_ITEMS.at(-1)!,
  );
  await clickInto(last);
  const count = (await drawn()).length;
  await page.keyboard.press('Enter');
  await poll(drawn, (d) => d.length === count + 1);
  const row = 4 + CLOSET_ITEMS.length + 1;
  expect((await drawn())[row]).toEqual(['bullet', '']);
  // Enter again: the empty item is a plain line, not another bullet.
  await page.keyboard.press('Enter');
  await poll(drawn, (d) => d[row]?.[0] === 'body');
  expect(await drawn()).toHaveLength(count + 1);
  // One Backspace takes the empty line; the caret ends the item above.
  await page.keyboard.press('Backspace');
  await poll(drawn, (d) => d.length === count);
  await page.keyboard.type('!');
  await poll(drawn, (d) => d[row - 1]?.[1] === `${CLOSET_ITEMS.at(-1)}!`);
  await page.keyboard.press('Backspace');
  await poll(drawn, (d) => d[row - 1]?.[1] === CLOSET_ITEMS.at(-1));
}, 60_000);

test('a drag across blocks selects them; ⌘C copies them as Markdown; Delete removes them, one undo', async () => {
  const point = (id: string, where: 'start' | 'end') =>
    page.evaluate(
      (blockId, w) => {
        const el = document.querySelector<HTMLElement>(`[data-text-editor="${blockId}"]`)!;
        const r = el.getBoundingClientRect();
        return { x: w === 'start' ? r.left + 3 : r.left + 40, y: r.top + r.height / 2 };
      },
      id,
      where,
    );
  await page.evaluate((id) => {
    document.querySelector(`[data-text-editor="${id}"]`)!.scrollIntoView({ block: 'center' });
  }, ids.p1);
  await pause(150);
  const from = await point(ids.p0, 'start');
  const to = await point(ids.p2, 'end');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let n = 1; n <= 8; n += 1) {
    await page.mouse.move(from.x + ((to.x - from.x) * n) / 8, from.y + ((to.y - from.y) * n) / 8);
    await pause(20);
  }
  await page.mouse.up();
  const selected = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-block][data-selected]')].map(
        (el) => el.dataset.block,
      ),
    );
  await poll(selected, (s) => s.length === 3);
  expect(await selected()).toEqual([ids.p0, ids.p1, ids.p2]);

  await chord('c');
  const copied = await poll(
    () => page.evaluate(() => navigator.clipboard.readText()),
    (t) => t.includes('Active: oatmeal'),
  );
  expect(copied).toBe(PANTRY.map((t) => `- ${t}`).join('\n'));

  const count = (await drawn()).length;
  await page.keyboard.press('Backspace');
  await poll(drawn, (d) => d.length === count - 3);
  expect((await drawn()).at(-1)).toEqual(['body', 'Pantry']);
  await chord('z');
  await poll(drawn, (d) => d.length === count);
  expect((await drawn()).slice(-3)).toEqual(PANTRY.map((t) => ['bullet', t]));
}, 60_000);

test('a chat app’s rich answer keeps its headings, nesting, numbers and bold', async () => {
  const pantry = ids.pantry;
  await clickInto(pantry);
  const html =
    '<h2>Garage</h2><ul><li>Shelves<ul><li><strong>Metal</strong> ones</li></ul></li></ul><ol><li>Measure</li><li>Buy</li></ol>';
  await toClipboard('Garage\n- Shelves\n  - Metal ones\n1. Measure\n2. Buy', html);
  await chord('v');
  await poll(drawn, (d) => d.some(([, t]) => t === 'Buy'));
  const d = await drawn();
  const at = d.findIndex(([, t]) => t === 'PantryGarage');
  expect(d.slice(at, at + 5)).toEqual([
    ['body', 'PantryGarage'],
    ['bullet', 'Shelves'],
    ['bullet', 'Metal ones'],
    ['number', 'Measure'],
    ['number', 'Buy'],
  ]);
  const nested = await page.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLElement>('[data-text-block]')].find(
      (x) => x.textContent === 'Metal ones',
    )!;
    return { indent: el.dataset.indent, bold: el.querySelector('strong')?.textContent };
  });
  expect(nested).toEqual({ indent: '1', bold: 'Metal' });
}, 60_000);

test('lines pasted at the start of a to-do list become to-dos, in order (E1 on to-dos)', async () => {
  await openTab('To Do', 'one');
  await clickInto(ids.todo0, 'start');
  await toClipboard('x1\nx2\nx3');
  await chord('v');
  await poll(drawn, (d) => d.length === 5);
  expect(await drawn()).toEqual([
    ['todo', 'x1'],
    ['todo', 'x2'],
    ['todo', 'x3one'],
    ['todo', 'two'],
    ['todo', 'three'],
  ]);
}, 60_000);

test('fast typing keeps every key: Enter, Tab and a word typed while the line splits (AU-5)', async () => {
  await clickInto(ids.todo2);
  // No pauses: the keys arrive while the split is still saving.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('child');
  await poll(drawn, (d) => d.at(-1)?.[1] === 'child');
  expect((await drawn()).slice(-2)).toEqual([
    ['todo', 'three'],
    ['todo', 'child'],
  ]);
  // The text shows as it is typed; the nesting once its write comes back.
  const indent = await poll(
    () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll<HTMLElement>('[data-text-block]')].find(
            (el) => el.textContent === 'child',
          )?.dataset.indent,
      ),
    (v) => v === '1',
  );
  expect(indent).toBe('1');
}, 60_000);

test('Tab in a plain line keeps the focus there, and what is typed next lands in it (AU-5)', async () => {
  await openNotes();
  await clickInto(ids.sink);
  await page.keyboard.press('Tab');
  await page.keyboard.type(' (kitchen)');
  await poll(drawn, (d) => d[0]?.[1] === 'Under the Sink (kitchen)');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-text-editor'))).toBe(
    ids.sink,
  );
}, 60_000);

/** The Notes tab's text blocks as drawn, with their nesting: [style, text, indent]. */
const nested = () =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.page-blocks > div > [data-block] [data-text-block]',
      ),
    ].map((el) => [
      el.dataset.style ?? '',
      el.querySelector('.page-rich')?.textContent ?? '',
      Number(el.dataset.indent ?? 0),
    ]),
  );

const focusedBlock = () =>
  page.evaluate(() => document.activeElement?.getAttribute('data-text-editor') ?? null);

// Round 2 (2026-11-29): Backspace in an empty nested item deleted it. Nested, empty or not, it
// moves out a level first, as in Notion and Google Docs; at the top level it goes as before.
// Enter, Tab and Shift-Tab beside it do what they did.
test('Backspace at the start of a nested item moves it out a level first, empty or not', async () => {
  await clickInto(ids.s2);
  const base = (await nested()).length;
  // Under the Sink, s0, s1, s2, then A (and B, C) under s2.
  const A = 4;
  const B = 5;
  /** Waits for the rows to read `want` at `at` (and `length` rows), and returns them. */
  const until = async (at: number, want: (string | number)[], length: number) => {
    const d = await poll(
      nested,
      (rows) => rows.length === length && JSON.stringify(rows[at]) === JSON.stringify(want),
    );
    expect(d[at]).toEqual(want);
    expect(d).toHaveLength(length);
  };
  const shiftTab = async () => {
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
  };
  await page.keyboard.press('Enter');
  await until(A, ['bullet', '', 0], base + 1);
  const a = await focusedBlock();
  // Tab nests it; Backspace in it, empty, moves it out a level: still there, still a bullet,
  // the caret still in it.
  await page.keyboard.press('Tab');
  await until(A, ['bullet', '', 1], base + 1);
  await page.keyboard.press('Backspace');
  await until(A, ['bullet', '', 0], base + 1);
  expect(await focusedBlock()).toBe(a);
  // Two levels down, one Backspace a level, then (at the top) one more takes the empty item.
  await page.keyboard.press('Tab');
  await until(A, ['bullet', '', 1], base + 1);
  await page.keyboard.type('Bin');
  await until(A, ['bullet', 'Bin', 1], base + 1);
  await page.keyboard.press('Enter');
  await until(B, ['bullet', '', 1], base + 2);
  await page.keyboard.press('Tab');
  await until(B, ['bullet', '', 2], base + 2);
  await page.keyboard.press('Backspace');
  await until(B, ['bullet', '', 1], base + 2);
  await page.keyboard.press('Backspace');
  await until(B, ['bullet', '', 0], base + 2);
  await page.keyboard.press('Backspace');
  await until(A, ['bullet', 'Bin', 1], base + 1);
  expect(await focusedBlock()).toBe(a);
  // The caret ends the line above: what is typed next goes there.
  await page.keyboard.type('!');
  await until(A, ['bullet', 'Bin!', 1], base + 1);
  // With text: Backspace at its start moves it out a level and keeps the text.
  // (ArrowLeft to the start: Home scrolls on a Mac, it does not move the caret.)
  for (let n = 0; n < 4; n += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await until(A, ['bullet', 'Bin!', 0], base + 1);
  // Tab and Shift-Tab beside it: in and out a level.
  await page.keyboard.press('Tab');
  await until(A, ['bullet', 'Bin!', 1], base + 1);
  await shiftTab();
  await until(A, ['bullet', 'Bin!', 0], base + 1);
  await page.keyboard.press('Tab');
  await until(A, ['bullet', 'Bin!', 1], base + 1);
  // Enter at the end of a nested item continues at its depth; Enter in the empty one moves it
  // out a level, then out of the list; Backspace then takes the empty line in one press.
  for (let n = 0; n < 4; n += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await until(B, ['bullet', '', 1], base + 2);
  await page.keyboard.press('Enter');
  await until(B, ['bullet', '', 0], base + 2);
  await page.keyboard.press('Enter');
  await until(B, ['body', '', 0], base + 2);
  await page.keyboard.press('Backspace');
  await until(A, ['bullet', 'Bin!', 1], base + 1);
  expect(await focusedBlock()).toBe(a);
  // The server has the same: the item, its text and its depth.
  const stored = await poll(
    async () =>
      (
        (await stack.select('page_blocks', { id: `eq.${a}` })) as {
          block_props: { style?: string; indent?: number; doc?: { content?: { text?: string }[] } };
          deleted_at: string | null;
        }[]
      )[0],
    (r) => r?.block_props.doc?.content?.[0]?.text === 'Bin!' && r.block_props.indent === 1,
  );
  expect(stored.deleted_at).toBeNull();
  expect(stored.block_props).toMatchObject({ style: 'bullet', indent: 1 });
}, 120_000);

test('the board keeps its own pointer: Shift-click and a marquee select its elements, not blocks; Delete deletes them, not the board', async () => {
  await openTab('Board', 'Plan');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .excalidraw canvas') !== null,
    undefined,
    30_000,
  );
  await page.evaluate(() =>
    document.querySelector('[data-block-kind="board"]')!.scrollIntoView({ block: 'center' }),
  );
  await pause(1500);
  const box = await page.evaluate(() => {
    const r = document
      .querySelector('[data-block-kind="board"] .board-stage')!
      .getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const blocksSelected = () =>
    page.evaluate(() => document.querySelectorAll('[data-block][data-selected]').length);
  const inBlockSelection = () =>
    page.evaluate(() => document.activeElement?.hasAttribute('data-block-selection') ?? false);
  // The board fits its content at 100%: the two rectangles' middles are 130 px either side of
  // the content's middle, which the fit puts at the stage's middle.
  const mid = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  // A marquee that starts on empty board and leaves it over the text: no block selection.
  const line = await page.evaluate((id) => {
    const r = document.querySelector(`[data-text-editor="${id}"]`)!.getBoundingClientRect();
    return { x: r.left + 20, y: r.top + r.height / 2 };
  }, ids.planLine);
  const start = { x: box.x + box.w * 0.15, y: box.y + box.h * 0.75 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let n = 1; n <= 10; n += 1) {
    await page.mouse.move(
      start.x + ((line.x - start.x) * n) / 10,
      start.y + ((line.y - start.y) * n) / 10,
    );
    await pause(20);
  }
  await page.mouse.up();
  await pause(200);
  expect(await blocksSelected()).toBe(0);
  // The caret in the line above first (the page's focused block), then a click on one rectangle
  // and a Shift-click on the other: the board selects both, the page selects no block.
  await clickInto(ids.planLine);
  await page.mouse.click(mid.x - 130, mid.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(mid.x + 130, mid.y);
  await page.keyboard.up('Shift');
  await pause(250);
  expect(await blocksSelected()).toBe(0);
  expect(await inBlockSelection()).toBe(false);
  // Delete deletes the two elements, not the board.
  await page.keyboard.press('Delete');
  const nodes = () =>
    stack.select('page_blocks', { parent_id: `eq.${ids.board}`, kind: 'eq.node' }) as Promise<
      { deleted_at: string | null; block_props: { el: { isDeleted?: boolean } } }[]
    >;
  const live = await poll(nodes, (rows) =>
    rows.every((r) => r.deleted_at != null || r.block_props.el.isDeleted === true),
  );
  expect(live.every((r) => r.deleted_at != null || r.block_props.el.isDeleted === true)).toBe(true);
  const [board] = (await stack.select('page_blocks', { id: `eq.${ids.board}` })) as {
    deleted_at: string | null;
  }[];
  expect(board.deleted_at).toBeNull();
  expect(
    await page.evaluate(() => document.querySelector('[data-block-kind="board"]') !== null),
  ).toBe(true);
}, 120_000);

// e2e:web_journeys (round 2 of 2026-11-29): the user's ten core journeys, start to finish, with
// real input only: ⌘V of text set on the system clipboard, the mouse moved in steps, keys at full
// speed, Tab presses. They ran once as a scratch spec on the prod copy the first night; now they
// run in `make test-web-e2e` on a library of the same shape (seed_journeys.ts: a page with tabs,
// a Notes tab of about 50 lines in sections, a whiteboard, rows of 1, 2 and 8 cards,
// subcollections, stacks, about 300 items; synthetic text).
//
// JOURNEYS_PROD=1 runs the same journeys on the local prod copy instead (`make prod-copy`; the
// sign-in is read from .prod-copy/account.txt at run time). Nothing in this file names the user's
// content: every journey finds its page, tab, line, card and target by shape (profile(), below),
// and pastes, types and names only its own words. It changes the copy as a person would and puts
// back all it changed, as a person would (the pasted lines, the card, the frozen board, the tab's
// name, the board's edits, the notebooks, the items its steps made, deleted for good from Trash, and
// a collection the report made); the last test checks the library holds what it held before:
// its live items, its Trash, its collections, memberships and places, and its pages' blocks.
//
//   JOURNEYS_PROD=1  the prod copy instead of the seed
//   JOURNEY_SHOTS    a folder for screenshots of each step (a supplement, never the evidence)
//
// Native HTML5 drag and drop is not in these journeys: headless Firefox never finishes a native
// drop (audit dnd.json A, C). The card drag in journey 3 is a pointer drag (dnd-kit) onto the
// sidebar's pointer drop target, which it is in the app too.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchFirefox } from '@saver/extension/e2e/firefox';
import { uuidV5 } from '@saver/extension/sync/tags';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  aimAt,
  CARD_CONTROLS,
  chord,
  CLIPBOARD_PREFS,
  findItem,
  hover,
  moveTo,
  nextFrame,
  ORIGIN,
  pointerDrag,
  poll,
  press,
  realPaste,
  signIn,
  startWeb,
  synced,
  waitFor,
  type WebHarness,
} from './harness';
import { HOVER_INTENT_MS } from '../src/ui/library/useRowSettle';
import { seedJourneys } from './seed_journeys';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PROD = process.env.JOURNEYS_PROD === '1';
const SHOTS = process.env.JOURNEY_SHOTS;

const stack = new TestStack();
let web: WebHarness | undefined;
let page: Page;
let account: { email: string; password: string };
let owner = '';
let seededUser: string | null = null;
let p: Profile;
/** The library as the journeys found it (library(), below): the last test compares. */
let start: Library;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** report.ts feedbackId (its module needs the app's @ alias). */
const feedbackId = (user: string) =>
  uuidV5('03787bea-dfc7-434e-a77c-ffd224df3260', `${user}:saver-feedback`);

async function shot(name: string, on: Page = page) {
  if (!SHOTS) return;
  await pause(150);
  await on.screenshot({ path: join(SHOTS, `${name}.png`) as `${string}.png` });
}

type Row = Record<string, unknown> & { id: string; sort_key: string | null };
const byKey = (a: Row, b: Row) =>
  (a.sort_key ?? '') < (b.sort_key ?? '')
    ? -1
    : (a.sort_key ?? '') > (b.sort_key ?? '')
      ? 1
      : a.id < b.id
        ? -1
        : 1;
const props = (r: Row) => (r.block_props ?? {}) as Record<string, unknown>;
const textOf = (r: Row) =>
  ((props(r).doc as { content?: { text?: string }[] } | undefined)?.content ?? [])
    .map((n) => n.text ?? '')
    .join('');

/** What the journeys work on, found by shape in the library they run on. */
interface Profile {
  /** The page with the most tabs (on the seed, Workshop). */
  page: string;
  pageName: string;
  board: string;
  /** The tab bar as it should read. */
  tabNames: string[];
  /** The tabs with blocks of their own, in order. */
  tabs: { id: string; name: string }[];
  /** The tab with the most lines (Notes). */
  notes: { id: string; name: string };
  /** A tab other than Notes for the notebook (To Do). */
  other: { id: string; name: string };
  /** A tab whose lines share sort keys (Shelf ideas; the copy's third tab), or null. */
  tied: { id: string; name: string } | null;
  cardsName: string;
  /** The parent with the most subcollections (on the seed, Flat) and its row of one card. */
  parent: string;
  loneRow: string;
  /** A line of a tab after the first, unique on the page, for ⌘K (a to-do), and its block. */
  searchLine: { id: string; text: string; tab: string };
  /** Collections at the top of the tree, and the page's own parents. */
  topLevel: { id: string; name: string }[];
  ancestors: string[];
  /** Notes' sections as the app names them when they move into a notebook (labelOf). */
  sections: string[];
}

async function profile(): Promise<Profile> {
  const cols = (await stack.select('collections', {
    user_id: `eq.${owner}`,
    deleted_at: 'is.null',
  })) as Row[];
  const blocks = (await stack.select('page_blocks', {
    user_id: `eq.${owner}`,
    deleted_at: 'is.null',
  })) as Row[];
  const places = (await stack.select('collection_places', {
    user_id: `eq.${owner}`,
    deleted_at: 'is.null',
  })) as Row[];
  const tabsOf = (c: string) =>
    blocks
      .filter((b) => b.collection_id === c && b.kind === 'tab' && b.parent_id === null)
      .sort(byKey);
  const textsOf = (tab: string) =>
    blocks.filter((b) => b.parent_id === tab && b.kind === 'text').sort(byKey);
  const page = cols.map((c) => c.id).sort((a, b) => tabsOf(b).length - tabsOf(a).length)[0];
  const tabBlocks = tabsOf(page);
  expect(tabBlocks.length, 'a page with tabs').toBeGreaterThanOrEqual(2);
  const content = tabBlocks.filter((t) => props(t).cards !== true);
  const cardsBlock = tabBlocks.find((t) => props(t).cards === true);
  const tabs = content.map((t) => ({ id: t.id, name: String(props(t).name ?? '') }));
  const notes = [...tabs].sort((a, b) => textsOf(b.id).length - textsOf(a.id).length)[0];
  const other = tabs.find((t) => t.id !== notes.id)!;
  const tied =
    tabs.find((t) => {
      const keys = textsOf(t.id).map((b) => b.sort_key);
      return new Set(keys).size < keys.length;
    }) ?? null;
  const board = blocks.find(
    (b) => b.collection_id === page && b.kind === 'board' && b.parent_id === null,
  );
  expect(board, 'a whiteboard on the page').toBeDefined();
  const cardsName = cardsBlock ? String(props(cardsBlock).name ?? 'Cards') : 'Cards';
  const tabNames = [
    'Overview',
    ...tabBlocks.map((t) => (props(t).cards === true ? cardsName : String(props(t).name))),
    ...(cardsBlock ? [] : ['Cards']),
  ];
  const kids = (c: string) => cols.filter((k) => k.parent_id === c).length;
  const parent = cols.map((c) => c.id).sort((a, b) => kids(b) - kids(a))[0];
  expect(kids(parent), 'a parent with subcollections').toBeGreaterThanOrEqual(3);
  const loneRow = blocks.find(
    (b) =>
      b.collection_id === parent &&
      b.kind === 'row' &&
      places.filter((x) => x.block_id === b.id).length === 1,
  );
  expect(loneRow, 'a row of one card').toBeDefined();
  // A line of a later tab, two words or more, that no other line of the page has.
  const all = blocks.filter((b) => b.collection_id === page && b.kind === 'text').map(textOf);
  let searchLine: Profile['searchLine'] | null = null;
  for (const t of tabs
    .slice(0)
    .sort((a, b) => (a.id === other.id ? -1 : b.id === other.id ? 1 : 0)))
    for (const b of textsOf(t.id)) {
      const text = textOf(b).trim();
      if (
        !searchLine &&
        /\S+\s+\S+/.test(text) &&
        text.length <= 40 &&
        all.filter((x) => x.includes(text)).length === 1
      )
        searchLine = { id: b.id, text, tab: t.name };
    }
  expect(searchLine, 'a line to search for').not.toBeNull();
  const ancestors: string[] = [];
  for (let c = cols.find((x) => x.id === page); c?.parent_id;) {
    ancestors.push(String(c.parent_id));
    c = cols.find((x) => x.id === c!.parent_id);
  }
  // A section starts at a heading-style line, or at a short body line that is bold all through
  // with a list under it (the user's own notes are written so; core/page/notebook.ts labelOf).
  const lines = textsOf(notes.id);
  const runs = (r: Row) =>
    (
      (props(r).doc as { content?: { text?: string; marks?: { type: string }[] }[] } | undefined)
        ?.content ?? []
    ).filter((n) => (n.text ?? '').trim());
  const style = (r: Row) => String(props(r).style ?? 'body');
  const sections = lines.flatMap((r, i) => {
    const text = textOf(r);
    if (!text) return [];
    if (['title', 'subtitle', 'heading', 'strong'].includes(style(r))) return [text];
    const bold = runs(r).every((n) => (n.marks ?? []).some((m) => m.type === 'bold'));
    const next = lines.slice(i + 1).find((x) => textOf(x).trim());
    const list = next && ['bullet', 'number', 'todo'].includes(style(next));
    return style(r) === 'body' && text.length <= 60 && bold && list ? [text] : [];
  });
  return {
    page,
    pageName: String(cols.find((c) => c.id === page)!.name),
    board: board!.id,
    tabNames,
    tabs,
    notes,
    other,
    tied,
    cardsName,
    parent,
    loneRow: String(props(loneRow!).title ?? ''),
    searchLine: searchLine!,
    topLevel: cols
      .filter((c) => c.parent_id === null)
      .map((c) => ({ id: c.id, name: String(c.name) })),
    ancestors,
    sections,
  };
}

beforeAll(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  if (PROD) {
    const [email, password] = readFileSync(join(ROOT, '.prod-copy/account.txt'), 'utf8')
      .split('\n')
      .filter((l) => l && !l.startsWith('#'));
    account = { email, password };
    const token = await stack.signIn(email, password);
    owner = (
      JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { sub: string }
    ).sub;
  } else {
    const lib = await seedJourneys(stack, 'web-journeys');
    account = lib.user;
    owner = seededUser = lib.user.id;
  }
  p = await profile();
  web = await startWeb({ prefs: { ...CLIPBOARD_PREFS, 'ui.systemUsesDarkTheme': 1 } });
  page = await web.open('');
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, account as never);
  await synced(page, 180_000);
  start = await library();
}, 600_000);

afterAll(async () => {
  await web?.close();
  if (seededUser) await stack.deleteUser(seededUser).catch(() => undefined);
});

// -- Helpers ---------------------------------------------------------------------------------

async function openPage(id = p.page) {
  if (!(await page.evaluate((c) => location.hash === `#/c/${c}`, id))) {
    await page.goto(`${ORIGIN}/#/c/${id}`);
  }
  await waitFor(page, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
}

async function pickTab(name: string, on: Page = page) {
  if (!(await on.evaluate((id) => location.hash.includes(id), p.page))) {
    await on.goto(`${ORIGIN}/#/c/${p.page}`);
    await waitFor(on, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
  }
  await press(on, { selector: '[role="tablist"] [role="tab"]', text: name });
  await waitFor(
    on,
    (n) => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === n,
    name,
  );
  await pause(300);
}

const tabNames = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((t) => t.textContent),
  );

/** The tab panel's own text blocks as drawn: [style, text]. */
const drawn = () =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="tabpanel"] .page-blocks > div > [data-block] [data-text-block]',
      ),
    ].map((el) => [el.dataset.style ?? '', el.querySelector('.page-rich')?.textContent ?? '']),
  );
const drawnIds = () =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="tabpanel"] .page-blocks > div > [data-block] [data-text-block]',
      ),
    ].map((el) => el.dataset.textBlock ?? ''),
  );

/** A tab's text blocks on the server, in their order: [style, text]. */
async function onServer(tab: string) {
  const rows = (await stack.select('page_blocks', {
    collection_id: `eq.${p.page}`,
    parent_id: `eq.${tab}`,
    kind: 'eq.text',
    deleted_at: 'is.null',
  })) as Row[];
  return rows.sort(byKey).map((r) => [(props(r).style as string | undefined) ?? 'body', textOf(r)]);
}

/** Clicks into a text block at the end (or start) of its text, as a person does. */
async function clickInto(id: string, at: 'start' | 'end' = 'end') {
  const sel = `[data-text-editor="${id}"]`;
  await aimAt(page, { selector: sel });
  const box = await page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, r: r.right, y: r.top + r.height / 2 };
  });
  const x = at === 'end' ? box.r - 16 : box.l + 2;
  await moveTo(page, x, box.y);
  await page.mouse.click(x, box.y);
  await waitFor(
    page,
    (blockId) => document.activeElement?.getAttribute('data-text-editor') === blockId,
    id,
  );
  await page.keyboard.press(at === 'end' ? 'End' : 'Home');
}

/** The centre of the first element matching `sel`, once it is still. */
const centreOf = (sel: string) => aimAt(page, { selector: sel });

/**
 * Clicks the empty band of the page's header (between the title and the toolbar, at 1440 wide),
 * as a person clicks out of the text before ⌘Z: the text loses the focus to the page (the main
 * pane, the skip link's target). It was a real click and then blur() in the page until round 2's
 * review, which hid whether the click alone took the focus off the text.
 */
async function clickOutsideText() {
  await moveTo(page, 700, 120);
  await page.mouse.click(700, 120);
  await waitFor(
    page,
    () => !document.activeElement?.closest('[contenteditable="true"], input, textarea, select'),
    undefined,
    5000,
  );
}

/**
 * ⌘Z until `done`, at most `max` times. A journey puts back what it changed this way in a
 * `finally`, before its checks fail it: the prod copy (JOURNEYS_PROD=1) is shared.
 */
async function undoUntil(done: () => Promise<boolean>, max: number) {
  for (let i = 0; i < max && !(await done()); i++) {
    await chord(page, 'z');
    await pause(600);
  }
}

// -- What the library holds, and putting back what a journey made ----------------------------

type ItemState = {
  id: string;
  deleted_at: string | null;
  purged_at: string | null;
  type?: string | null;
  title?: string | null;
};
const itemStates = async () =>
  (await stack.select('items', {
    user_id: `eq.${owner}`,
    select: 'id,deleted_at,purged_at,type,title',
  })) as ItemState[];
/** Every item id of the library, live, in Trash or deleted for good. */
const itemIds = async () => new Set((await itemStates()).map((r) => r.id));

/**
 * What the library holds, as the journeys must leave it: its live items, its Trash, its live
 * collections, which live item is in which collection and placed in which row, and every live
 * page block but a board's elements (journey 5 checks those), by what it shows, not by its id (an
 * undo may bring a block back under a new id).
 */
async function library() {
  const items = await itemStates();
  const live = new Set(items.filter((r) => !r.deleted_at && !r.purged_at).map((r) => r.id));
  const rows = async (table: string, select?: string) =>
    (await stack.select(table, {
      user_id: `eq.${owner}`,
      deleted_at: 'is.null',
      ...(select ? { select } : {}),
    })) as Row[];
  const blocks = await rows('page_blocks');
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const label = (b: Row | undefined) =>
    b ? `${String(b.kind)}:${textOf(b) || String(props(b).name ?? props(b).title ?? '')}` : '-';
  return {
    live: [...live].sort(),
    trash: items
      .filter((r) => r.deleted_at && !r.purged_at)
      .map((r) => `${r.id} ${r.type ?? ''} "${r.title ?? ''}" deleted ${r.deleted_at}`)
      .sort(),
    collections: (await rows('collections', 'id')).map((c) => c.id).sort(),
    members: (await rows('item_collections', 'item_id,collection_id'))
      .filter((m) => live.has(String(m.item_id)))
      .map((m) => `${String(m.item_id)} in ${String(m.collection_id)}`)
      .sort(),
    places: (await rows('collection_places', 'item_id,collection_id,block_id'))
      .filter((x) => live.has(String(x.item_id)))
      .map(
        (x) =>
          `${String(x.item_id)} at ${String(x.collection_id)} ${label(byId.get(String(x.block_id)))}`,
      )
      .sort(),
    blocks: blocks
      .filter((b) => b.kind !== 'node')
      .map(
        (b) =>
          `${String(b.collection_id)} ${label(byId.get(String(b.parent_id)))} > ${label(b)} ` +
          `${String(props(b).style ?? '')}${props(b).frozen ? ' frozen' : ''}`,
      )
      .sort(),
  };
}
type Library = Awaited<ReturnType<typeof library>>;

/** Picks the item of a card's menu (a real right-click) whose text starts with `item`. */
async function fromCardMenu(id: string, item: string) {
  const sel = await findItem(page, id);
  await press(page, { selector: sel, avoid: CARD_CONTROLS }, { button: 'right' });
  await waitFor(
    page,
    (t) =>
      [...document.querySelectorAll('[role="menuitem"]')].some((e) =>
        e.textContent?.trim().startsWith(t),
      ),
    item,
  );
  const label = await page.evaluate(
    (t) =>
      [...document.querySelectorAll('[role="menuitem"]')]
        .find((e) => e.textContent?.trim().startsWith(t))!
        .textContent!.trim(),
    item,
  );
  await press(page, { selector: '[role="menuitem"]', text: label });
}

/**
 * Puts away the items a journey made, as a person does: a live one to Trash from its card's menu
 * in Everything, then each one deleted for good from its card's menu in Trash ("Delete now", and
 * the confirm that names one item, so nothing else in the Trash goes). The steps that make items
 * leave them behind when undone: ⌘Z of Move into notebook sends its pages to Trash, a notebook's
 * Delete returns its pages to the page as notes, and a report's note goes to Trash. Round 2's
 * second review found one run left 2 notes, 8 trashed items and a collection in the library.
 */
async function putAway(ids: string[]) {
  if (ids.length === 0) return;
  const states = async () =>
    new Map(
      (
        (await stack.select('items', {
          id: `in.(${ids.join(',')})`,
          select: 'id,deleted_at,purged_at',
        })) as ItemState[]
      ).map((r) => [r.id, r]),
    );
  let now = await states();
  const live = ids.filter(
    (id) => now.get(id) && !now.get(id)!.deleted_at && !now.get(id)!.purged_at,
  );
  if (live.length > 0) {
    await page.goto(`${ORIGIN}/#/all`);
    for (const id of live) await fromCardMenu(id, 'Move to Trash');
    now = await poll(states, (m) => live.every((id) => m.get(id)?.deleted_at), 20_000);
  }
  const trashed = ids.filter((id) => now.get(id) && !now.get(id)!.purged_at);
  if (trashed.length > 0) {
    await page.goto(`${ORIGIN}/#/trash`);
    for (const id of trashed) {
      await fromCardMenu(id, 'Delete now');
      await waitFor(
        page,
        () =>
          document.querySelector('[role="dialog"]')?.textContent?.includes('Delete 1 item now?') ??
          false,
        undefined,
        10_000,
      );
      await press(page, { selector: '[role="dialog"] button', text: 'Delete now' });
      await waitFor(page, () => document.querySelector('[role="dialog"]') === null, undefined);
    }
  }
  const after = await poll(
    states,
    (m) => ids.every((id) => !m.get(id) || m.get(id)!.purged_at),
    30_000,
  );
  expect(
    ids.filter((id) => after.get(id) && !after.get(id)!.purged_at),
    'what the journey made, deleted for good',
  ).toEqual([]);
}

/**
 * Puts away every item made since `known` (itemIds() when the journey began), once the server has
 * the `made` items the journey saw made: an item made a moment ago may still be in the browser's
 * outbox, and a read of the server then missed it (6b's page, the first time the last test ran).
 */
async function putAwayNew(known: Set<string>, made: number) {
  const fresh = async () => [...(await itemIds())].filter((id) => !known.has(id));
  await putAway(await poll(fresh, (ids) => ids.length >= made, 20_000));
}

// -- 1. Notes: paste, Enter, Backspace, drag-select, Delete, ⌘Z --------------------------------

const PASTE_HEAD = 'Bench';
const PASTE_ITEMS = [
  'Pegboard above the bench for the hand tools',
  'A clamp rack on the left end',
  'Two drawers for screws and wall plugs',
  'Keep the vise clear of the shelf',
];
const PASTE = [PASTE_HEAD, ...PASTE_ITEMS.map((t) => `- ${t}`)].join('\n');

describe('the core journeys', () => {
  // Each journey starts as a person sits down to it: the wide window, nothing open, the pointer
  // off the page's controls. A journey that failed half way (at 390 px, a menu open) must not fail
  // the next one too.
  beforeEach(async () => {
    await page.setViewport({ width: 1440, height: 1000 });
    for (let i = 0; i < 3; i++) {
      const open = await page.evaluate(
        () =>
          document.querySelector(
            '[role="menu"], [role="dialog"][aria-modal], [data-report-sheet], [role="listbox"]',
          ) !== null,
      );
      if (!open) break;
      await page.keyboard.press('Escape');
      await pause(300);
    }
    await moveTo(page, 720, 990);
  });

  test('1. notes pasted into an empty line between two sections stay together, in order', async () => {
    await openPage();
    await shot('01-page-1440');
    await pickTab(p.notes.name);
    await poll(drawn, (d) => d.length > 10);
    const before = await drawn();
    const ids = await drawnIds();
    // An empty line with a section above and below it, the one nearest the middle.
    const gaps = before
      .map((_, i) => i)
      .filter((i) => before[i][1] === '' && i > 0 && before[i - 1][1] && before[i + 1]?.[1]);
    expect(gaps.length, 'an empty line between sections').toBeGreaterThan(0);
    const emptyAt = gaps.sort(
      (a, b) => Math.abs(a - before.length / 2) - Math.abs(b - before.length / 2),
    )[0];
    expect(before.length - emptyAt, 'lines below the paste point').toBeGreaterThan(3);
    await clickInto(ids[emptyAt]);
    await shot('01a-caret-on-empty-line-1440');
    const same = (d: string[][]) => JSON.stringify(d) === JSON.stringify(before);
    try {
      await realPaste(page, PASTE);
      const expected = [
        ...before.slice(0, emptyAt),
        ['heading', PASTE_HEAD],
        ...PASTE_ITEMS.map((t) => ['bullet', t]),
        ...before.slice(emptyAt + 1),
      ];
      await poll(drawn, (d) => d.length === expected.length, 15_000);
      await shot('01b-after-paste-1440');
      expect(await drawn()).toEqual(expected);
      expect(
        await poll(
          () => onServer(p.notes.id),
          (r) => r.length === expected.length,
        ),
      ).toEqual(expected);

      // Enter on the last pasted bullet makes an empty bullet; Enter again leaves the list.
      const lastId = (await drawnIds())[emptyAt + PASTE_ITEMS.length];
      await clickInto(lastId);
      await page.keyboard.press('Enter');
      await poll(drawn, (d) => d.length === expected.length + 1);
      const row = emptyAt + PASTE_ITEMS.length + 1;
      expect((await drawn())[row]).toEqual(['bullet', '']);
      await page.keyboard.press('Enter');
      await poll(drawn, (d) => d[row]?.[0] === 'body');
      expect(await drawn()).toHaveLength(expected.length + 1);
      await shot('01c-enter-leaves-list-1440');
      // One Backspace takes the empty line; the caret ends the item above.
      await page.keyboard.press('Backspace');
      await poll(drawn, (d) => d.length === expected.length);
      expect(await drawn()).toEqual(expected);
      expect(
        await page.evaluate(
          () => document.activeElement?.closest('[data-text-block]')?.textContent,
        ),
      ).toBe(PASTE_ITEMS.at(-1));

      // A mouse drag from the first pasted bullet to the third selects three blocks.
      const pasted = (await drawnIds()).slice(emptyAt + 1, emptyAt + 4);
      await aimAt(page, { selector: `[data-text-editor="${pasted[1]}"]` });
      const point = (id: string, where: 'start' | 'end') =>
        page.evaluate(
          (blockId, w) => {
            const r = document
              .querySelector<HTMLElement>(`[data-text-editor="${blockId}"]`)!
              .getBoundingClientRect();
            return { x: w === 'start' ? r.left + 3 : r.left + 40, y: r.top + r.height / 2 };
          },
          id,
          where,
        );
      await pointerDrag(page, await point(pasted[0], 'start'), await point(pasted[2], 'end'), 10);
      const selected = () =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-block][data-selected]')].map(
            (el) => el.dataset.block,
          ),
        );
      await poll(selected, (s) => s.length === 3);
      expect(await selected()).toEqual(pasted);
      await shot('01d-three-selected-1440');
      await page.keyboard.press('Delete');
      await poll(drawn, (d) => d.length === expected.length - 3);
      expect(await drawn()).toEqual([
        ...expected.slice(0, emptyAt + 1),
        ...expected.slice(emptyAt + 4),
      ]);
      await chord(page, 'z');
      await poll(drawn, (d) => d.length === expected.length);
      expect(await drawn()).toEqual(expected);
      expect(
        await poll(
          () => onServer(p.notes.id),
          (r) => r.length === expected.length,
        ),
      ).toEqual(expected);
    } finally {
      // Put the tab back as it was, one undo at a time (the Backspace, the two Enters, the
      // paste), whatever failed above: the prod copy is shared.
      await undoUntil(async () => same(await drawn()), 8);
    }
    expect(await poll(drawn, same, 15_000)).toEqual(before);
    expect(
      await poll(
        () => onServer(p.notes.id),
        (r) => r.length === before.length,
      ),
    ).toEqual(before);
    await shot('01e-undone-1440');
  }, 180_000);

  // -- 2. Every tab shows its lines in their stored order (ties too) ----------------------------
  test('2. every tab shows its lines in the order they are kept, tied keys too', async () => {
    for (const tab of p.tabs) {
      const want = await onServer(tab.id);
      await pickTab(tab.name);
      await poll(drawn, (d) => d.length === want.length);
      expect(await drawn(), tab.name).toEqual(want);
    }
    await shot('02-last-tab-1440');
  }, 120_000);

  // -- 3. A card from the page onto a collection in the sidebar ---------------------------------
  test('3. a card dragged from the page onto a sidebar collection is added, with Undo', async () => {
    await pickTab(p.cardsName);
    await waitFor(
      page,
      () => document.querySelectorAll('.page-rest [data-item]').length > 0,
      undefined,
      20_000,
    );
    // A top-level collection whose row is on screen in the sidebar, not this page's parent.
    const onScreen = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('nav li[data-place="collection"] > a')]
        .filter((a) => {
          const r = a.getBoundingClientRect();
          return r.top > 80 && r.bottom < innerHeight - 80;
        })
        .map((a) => a.getAttribute('href')!.slice(4)),
    );
    const target = p.topLevel.find((c) => onScreen.includes(c.id) && !p.ancestors.includes(c.id));
    expect(target, 'a collection in the sidebar').toBeDefined();
    const members = new Set(
      (
        (await stack.select('item_collections', {
          collection_id: `eq.${target!.id}`,
          deleted_at: 'is.null',
        })) as { item_id: string }[]
      ).map((r) => r.item_id),
    );
    const card = await page.evaluate(
      (have) => {
        const cards = [...document.querySelectorAll<HTMLElement>('.page-rest [data-item]')];
        const c = cards.find((e) => !have.includes(e.getAttribute('data-item') ?? ''));
        return c?.getAttribute('data-item') ?? null;
      },
      [...members],
    );
    expect(card, 'a card the target does not have').not.toBeNull();
    const cardSel = `.page-rest [data-item="${card}"]`;
    const rowSel = `nav li[data-place="collection"] > a[href="#/c/${target!.id}"]`;
    const from = await centreOf(cardSel);
    const to = await page.$eval(rowSel, (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 };
    });
    const memberships = async () =>
      (
        (await stack.select('item_collections', {
          item_id: `eq.${card}`,
          deleted_at: 'is.null',
        })) as { collection_id: string }[]
      ).map((r) => r.collection_id);
    let lit: (string | null)[];
    let added: string[];
    let toast: boolean;
    let undoneBy: 'Undo' | '⌘Z' | null = null;
    try {
      await moveTo(page, from.x, from.y);
      await page.mouse.down();
      try {
        const steps = 30;
        for (let i = 1; i <= steps; i++) {
          await page.mouse.move(
            from.x + ((to.x - from.x) * i) / steps,
            from.y + ((to.y - from.y) * i) / steps,
          );
          await nextFrame(page);
        }
        await pause(350);
        lit = await page.evaluate(() =>
          [...document.querySelectorAll('[data-drop-over]')].map((e) =>
            e.getAttribute('data-drop-label'),
          ),
        );
        await shot('03a-drag-over-1440');
      } finally {
        await page.mouse.up();
      }
      added = await poll(memberships, (m) => m.includes(target!.id), 10_000).catch(() => []);
      toast = await page
        .waitForFunction(
          (n) => document.body.innerText.includes(`Added 1 item to ${n}`),
          { timeout: 10_000 },
          target!.name,
        )
        .then(() => true)
        .catch(() => false);
      await shot('03b-added-1440');
      // Still on the page; the toast's Undo takes it out again.
      expect(await page.$(cardSel)).not.toBeNull();
    } finally {
      // This toast's Undo (the stack's child that says it); ⌘Z when the toast is gone (a failure
      // above), to put the card back: the prod copy is shared. The checks below say which ran.
      if ((await memberships()).includes(target!.id)) {
        const at = await page.evaluate(
          (n) =>
            [...document.querySelectorAll('.toast-stack > *')].findIndex(
              (t) =>
                t.textContent?.includes(`Added 1 item to ${n}`) &&
                t.querySelector('[data-toast-action]'),
            ),
          target!.name,
        );
        if (at >= 0) {
          await press(page, {
            selector: `.toast-stack > :nth-child(${at + 1}) [data-toast-action]`,
            text: 'Undo',
          });
          undoneBy = 'Undo';
        } else {
          await chord(page, 'z');
          undoneBy = '⌘Z';
        }
      }
    }
    expect(lit).toEqual([`Add to ${target!.name}`]);
    expect(added).toContain(target!.id);
    expect(added).toContain(p.page);
    expect(toast, 'the "Added 1 item" toast').toBe(true);
    // The toast's own Undo took the card out of the collection again, and only out of that one
    // (the review: poll() returns its last value at its deadline, and the check passed on it
    // whether Undo had worked or not).
    expect(undoneBy, "the toast's Undo").toBe('Undo');
    const after = await poll(memberships, (m) => !m.includes(target!.id));
    expect(after, 'out of the collection again').not.toContain(target!.id);
    expect(after).toContain(p.page);
  }, 120_000);

  // -- 4. The Cards tab; renamed; the whiteboard on every tab, then not -------------------------
  test('4. cards only on the Cards tab; renamed by a double click; the board on every tab', async () => {
    const cards = () =>
      page.evaluate(() => document.querySelectorAll('.page-rest [data-item]').length);
    expect(await tabNames()).toEqual(p.tabNames);
    for (const name of p.tabNames.filter((n) => n !== p.cardsName)) {
      await pickTab(name);
      expect(await cards(), name).toBe(0);
    }
    await pickTab(p.cardsName);
    expect(await poll(cards, (n) => n > 0)).toBeGreaterThan(0);
    const rename = async (from: string, to: string) => {
      await press(page, { selector: '[role="tablist"] [role="tab"]', text: from }, { count: 2 });
      await page.waitForSelector('textarea[aria-label="Tab name"]');
      await chord(page, 'a');
      await page.keyboard.type(to);
      await page.keyboard.press('Enter');
      await waitFor(
        page,
        (n) => [...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent === n),
        to,
      );
    };
    let renamed: (string | null)[];
    let pinned: number;
    try {
      await rename(p.cardsName, 'Pins');
      renamed = await tabNames();
      pinned = await cards();
      await shot('04a-pins-1440');
    } finally {
      // ⌘Z, outside the text, puts the name back: the derived Cards tab's first rename writes its
      // block in the same undo step (core/page/tabs.ts), so the undo takes the block away too,
      // where a rename back left a block named Cards behind (round 2's second review, the last
      // test). A rename back if ⌘Z fails, so the name is right whatever happened.
      if ((await tabNames()).includes('Pins')) {
        await clickOutsideText();
        await undoUntil(async () => !(await tabNames()).includes('Pins'), 1);
      }
      if ((await tabNames()).includes('Pins')) await rename('Pins', p.cardsName);
    }
    expect(renamed).toEqual(p.tabNames.map((n) => (n === p.cardsName ? 'Pins' : n)));
    expect(pinned).toBeGreaterThan(0);
    expect(await tabNames()).toEqual(p.tabNames);

    // The whiteboard: "Show on every tab" from its block menu, with the mouse.
    await pickTab('Overview');
    const boardSel = `[data-block="${p.board}"]`;
    /** Opens the board's block menu: whether "Show on every tab" is checked. */
    const everyTabMenu = async () => {
      await hover(page, { selector: boardSel, at: { x: 0.5, y: 0.05 } });
      await press(page, `${boardSel} .page-block-more`);
      await waitFor(
        page,
        () =>
          [...document.querySelectorAll('[role="menuitemcheckbox"]')].some(
            (e) => e.textContent?.trim() === 'Show on every tab',
          ),
        undefined,
      );
      return page.evaluate(() =>
        [...document.querySelectorAll('[role="menuitemcheckbox"]')]
          .find((e) => e.textContent?.trim() === 'Show on every tab')
          ?.getAttribute('aria-checked'),
      );
    };
    const everyTab = async (checked: 'true' | 'false') => {
      expect(await everyTabMenu()).toBe(checked);
      await press(page, { selector: '[role="menuitemcheckbox"]', text: 'Show on every tab' });
    };
    let onOther: boolean;
    try {
      await everyTab('false');
      await waitFor(
        page,
        () => document.querySelector('[data-frozen][data-kind="board"]') !== null,
        undefined,
      );
      await pickTab(p.other.name);
      onOther = await page.evaluate(
        (s) => document.querySelector(`[role="tabpanel"] ${s}`) !== null,
        boardSel,
      );
      await shot('04b-board-on-another-tab-1440');
      await everyTab('true');
      await waitFor(
        page,
        (s) => document.querySelector(`[role="tabpanel"] ${s}`) === null,
        boardSel,
      );
    } finally {
      // Off again, whatever failed above, as the menu shows it (the server lags the click).
      await pickTab('Overview');
      if ((await everyTabMenu()) === 'true')
        await press(page, { selector: '[role="menuitemcheckbox"]', text: 'Show on every tab' });
      else await page.keyboard.press('Escape');
    }
    expect(onOther, 'the board on another tab').toBe(true);
    const row = (
      (await poll(
        () => stack.select('page_blocks', { id: `eq.${p.board}` }),
        (r) => !(r[0]?.block_props as Record<string, unknown>)?.frozen,
      )) as Row[]
    )[0];
    expect(props(row).frozen ?? false).toBe(false);
    await pickTab('Overview');
    expect(await page.$(boardSel)).not.toBeNull();
  }, 120_000);

  // -- 5. The whiteboard ------------------------------------------------------------------------
  type El = Record<string, unknown> & { id: string; type: string };
  async function serverElements(): Promise<El[]> {
    const rows = (await stack.select('page_blocks', {
      collection_id: `eq.${p.page}`,
      parent_id: `eq.${p.board}`,
      kind: 'eq.node',
    })) as { deleted_at: string | null; block_props: { el: El } }[];
    return rows
      .filter((r) => r.deleted_at == null && !r.block_props.el.isDeleted)
      .map((r) => r.block_props.el);
  }
  /** Scene → screen, as the board paints its grounds (board-under: (scene + scroll) × zoom). */
  const view = () =>
    page.evaluate((id) => {
      const board = document.querySelector(`[data-block="${id}"]`)!;
      const under = board.querySelector<HTMLElement>('.board-under')!;
      const canvas = board.querySelector<HTMLElement>('.board-canvas')!.getBoundingClientRect();
      const stage = board.querySelector<HTMLElement>('.board-stage')!.getBoundingClientRect();
      const m = /scale\(([-\d.e]+)\)\s*translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/.exec(
        under.style.transform,
      );
      const dock = board.querySelector('.board-dock')!.getBoundingClientRect();
      return {
        zoom: Number(m?.[1] ?? 1),
        sx: Number(m?.[2] ?? 0),
        sy: Number(m?.[3] ?? 0),
        left: canvas.left,
        top: canvas.top,
        stage: { x: stage.left, y: stage.top, w: stage.width, h: stage.height },
        dock: { x: dock.left, y: dock.top, r: dock.right, b: dock.bottom },
      };
    }, p.board);
  type View = Awaited<ReturnType<typeof view>>;
  const boxOf = (v: View, e: El) => ({
    x: v.left + (Number(e.x) + v.sx) * v.zoom,
    y: v.top + (Number(e.y) + v.sy) * v.zoom,
    w: Number(e.width) * v.zoom,
    h: Number(e.height) * v.zoom,
  });
  const middle = (v: View, e: El) => {
    const b = boxOf(v, e);
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  };
  /** How far a screen point is from every element's box (0 inside one). */
  const clearance = (v: View, els: El[], pt: { x: number; y: number }) =>
    Math.min(
      ...els.map((e) => {
        const b = boxOf(v, e);
        return Math.hypot(
          Math.max(b.x - pt.x, 0, pt.x - (b.x + b.w)),
          Math.max(b.y - pt.y, 0, pt.y - (b.y + b.h)),
        );
      }),
    );
  const onStage = (v: View, pt: { x: number; y: number }) =>
    pt.x > v.stage.x + 8 &&
    pt.x < v.dock.x - 8 &&
    pt.y > v.stage.y + 8 &&
    pt.y < v.stage.y + v.stage.h - 8;
  /** The board's own floating parts (its title label, the selection bar, the dock), padded. */
  const chromeRects = () =>
    page.evaluate((id) => {
      const board = document.querySelector(`[data-block="${id}"]`)!;
      return [...board.querySelectorAll('.board-title, .board-sel, .board-dock')].map((e) => {
        const r = e.getBoundingClientRect();
        return { x: r.left - 24, y: r.top - 24, r: r.right + 104, b: r.bottom + 84 };
      });
    }, p.board);
  const selCount = () =>
    page.evaluate(() =>
      Number(document.querySelector('.board-sel')?.getAttribute('data-count') ?? 0),
    );
  async function settleBoard() {
    await aimAt(page, { selector: `[data-block="${p.board}"] .board-stage` });
    let last = JSON.stringify(await view());
    for (let i = 0; i < 30; i++) {
      await pause(150);
      const now = JSON.stringify(await view());
      if (now === last) break;
      last = now;
    }
    return view();
  }
  /** A spot of empty canvas with room for a note, away from the board's own parts. */
  async function emptySpot(v: View) {
    const els = await serverElements();
    const chrome = await chromeRects();
    for (let y = v.stage.y + 40; y < v.stage.y + v.stage.h - 120; y += 20)
      for (let x = v.stage.x + 40; x < v.stage.x + v.stage.w - 120; x += 20) {
        const pt = { x, y };
        const room = { x: x + 60, y: y + 40 };
        const free = !chrome.some((c) => x >= c.x && x <= c.r && y >= c.y && y <= c.b);
        if (free && clearance(v, els, pt) > 40 && clearance(v, els, room) > 40) return pt;
      }
    return null;
  }
  /** A click on empty canvas: no selection. */
  async function clearSelection(v: View) {
    const spot = await emptySpot(v);
    expect(spot, 'empty canvas').not.toBeNull();
    await moveTo(page, spot!.x, spot!.y);
    await page.mouse.click(spot!.x, spot!.y);
    await pause(200);
  }
  async function boardTool(name: string) {
    await press(page, `[data-block="${p.board}"] .board-dock [data-tool="${name}"]`);
    await pause(200);
  }
  /** Headers with the lines under them, clear canvas around them, wholly on screen. */
  function findGroups(v: View, els: El[]) {
    const found: { group: El[]; start: { x: number; y: number }; end: { x: number; y: number } }[] =
      [];
    const texts = els.filter((e) => e.type === 'text' && !e.containerId);
    for (const head of [...texts].sort((a, b) => Number(a.y) - Number(b.y))) {
      const group = [head];
      for (;;) {
        const lastEl = group.at(-1)!;
        const next = texts
          .filter(
            (e) =>
              !group.includes(e) &&
              // Under the header: across its width (a header centred over longer lines, as the
              // user's are, overlaps them), and less than a line's height below the last line.
              Number(e.x) < Number(head.x) + Number(head.width) &&
              Number(e.x) + Number(e.width) > Number(head.x) &&
              Number(e.y) > Number(lastEl.y) &&
              Number(e.y) - (Number(lastEl.y) + Number(lastEl.height)) < Number(lastEl.height),
          )
          .sort((a, b) => Number(a.y) - Number(b.y))[0];
        if (!next) break;
        group.push(next);
      }
      if (group.length < 3) continue;
      const boxes = group.map((e) => boxOf(v, e));
      const start = {
        x: Math.min(...boxes.map((b) => b.x)) - 14,
        y: Math.min(...boxes.map((b) => b.y)) - 14,
      };
      const end = {
        x: Math.max(...boxes.map((b) => b.x + b.w)) + 14,
        y: Math.max(...boxes.map((b) => b.y + b.h)) + 14,
      };
      const others = els.filter((e) => !group.includes(e));
      const inside = others.some((e) => {
        const b = boxOf(v, e);
        return b.x < end.x && b.x + b.w > start.x && b.y < end.y && b.y + b.h > start.y;
      });
      if (!inside && onStage(v, start) && onStage(v, end) && clearance(v, els, start) > 9)
        found.push({ group, start, end });
    }
    return found;
  }
  /** The first group whose marquee starts and ends on bare canvas (the board's title field
   * sits over the canvas's top left: a drag that starts there selects text, not elements). */
  async function findGroup(v: View, els: El[]) {
    for (const g of findGroups(v, els)) {
      const bare = await page.evaluate(
        (a, b) =>
          [a, b].every((pt) =>
            document.elementFromPoint(pt.x, pt.y)?.classList.contains('excalidraw__canvas'),
          ),
        g.start,
        g.end,
      );
      if (bare) return g;
    }
    return null;
  }

  test('5. the whiteboard: one dock, marquee, one size for all, Group, a Note, height, Delete', async () => {
    await pickTab('Overview');
    await waitFor(
      page,
      (id) => document.querySelector(`[data-block="${id}"] .board-shell[data-loaded]`) !== null,
      p.board,
      30_000,
    );
    let v = await settleBoard();
    const before = await serverElements();
    await shot('05a-board-1440');
    const docks = await page.evaluate((id) => {
      const board = document.querySelector(`[data-block="${id}"]`)!;
      const shown = (sel: string) =>
        [...board.querySelectorAll<HTMLElement>(sel)].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
        }).length;
      return {
        docks: shown('.board-dock'),
        toolbars: shown('[role="toolbar"]'),
        excalidrawUi: shown('.App-top-bar, .App-bottom-bar, .App-menu_top'),
      };
    }, p.board);
    expect(docks).toEqual({ docks: 1, toolbars: 1, excalidrawUi: 0 });
    expect(Math.abs(v.stage.x + v.stage.w - 12 - v.dock.r)).toBeLessThan(4);
    expect(Math.abs(v.stage.y + v.stage.h - 12 - v.dock.b)).toBeLessThan(4);

    // The height handle's row, and the board as it was (by element, size and group): what the
    // journey puts back in its `finally`.
    const heightOf = async () =>
      (
        ((await stack.select('page_blocks', { id: `eq.${p.board}` })) as Row[])[0].block_props as {
          height?: number;
        }
      ).height ?? 480;
    const height0 = await heightOf();
    const same = (list: El[]) =>
      list.length === before.length &&
      before.every((b) => {
        const e = list.find((x) => x.id === b.id);
        return e && e.fontSize === b.fontSize && String(e.groupIds) === String(b.groupIds);
      });
    try {
      // A marquee from empty canvas around a header and its lines. The pointer goes onto the board
      // first: the board's title label shows only then, over the canvas's top left.
      await clearSelection(v);
      const found = await findGroup(v, before);
      expect(found, 'a group of texts to marquee').not.toBeNull();
      const { group, start, end } = found!;
      await pointerDrag(page, start, end, 14);
      await waitFor(
        page,
        (n) => Number(document.querySelector('.board-sel')?.getAttribute('data-count') ?? 0) >= n,
        group.length,
      );
      expect(await selCount()).toBe(group.length);
      await shot('05b-marquee-1440');
      // One size for all of them, from the selection bar.
      await press(page, '.board-sel [data-size="l"]');
      const sized = await poll(
        serverElements,
        (list) => group.every((g) => list.find((e) => e.id === g.id)?.fontSize === 28),
        20_000,
      );
      for (const g of group) expect(sized.find((e) => e.id === g.id)?.fontSize).toBe(28);
      // Group: a glass cell behind them.
      await press(page, '.board-sel [data-sel="group"]');
      const grouped = await poll(
        serverElements,
        (list) =>
          list.some(
            (e) =>
              (e.customData as { kind?: string } | null)?.kind === 'cell' &&
              !before.some((b) => b.id === e.id),
          ),
        20_000,
      );
      const cell = grouped.find(
        (e) =>
          (e.customData as { kind?: string } | null)?.kind === 'cell' &&
          !before.some((b) => b.id === e.id),
      )!;
      const gid = (cell.groupIds as string[])[0];
      for (const g of group) expect(grouped.find((e) => e.id === g.id)?.groupIds).toContain(gid);
      v = await settleBoard();
      await shot('05c-grouped-1440');

      // Two notes on empty canvas, typed into at once.
      const addNote = async (text: string) => {
        v = await settleBoard();
        await clearSelection(v);
        const spot = await emptySpot(v);
        expect(spot, 'room for a note').not.toBeNull();
        await boardTool('note');
        await moveTo(page, spot!.x, spot!.y);
        await page.mouse.click(spot!.x, spot!.y);
        await pause(300);
        await page.keyboard.type(text);
        await page.keyboard.press('Escape');
        const list = await poll(
          serverElements,
          (l) => l.some((e) => e.type === 'text' && e.originalText === text),
          20_000,
        );
        const t = list.find((e) => e.type === 'text' && e.originalText === text)!;
        const note = list.find((e) => e.id === t.containerId)!;
        expect((note.customData as { kind?: string }).kind).toBe('note');
        return note;
      };
      const note1 = await addNote('Hooks for the brooms inside the door');
      await shot('05d-note-1440');

      // The height handle under the board, dragged down 160 px.
      const handle = await centreOf(`[data-block="${p.board}"] .board-resize`);
      await pointerDrag(page, handle, { x: handle.x, y: handle.y + 160 }, 10);
      expect(await poll(heightOf, (h) => h >= height0 + 150, 20_000)).toBe(height0 + 160);
      await shot('05e-taller-1440');

      const note2 = await addNote('A second rail for the long tools');
      const live = (await serverElements()).length;
      // Click one note, Shift-click the other, Delete: the two go, the board stays.
      await boardTool('selection');
      v = await settleBoard();
      await clearSelection(v);
      const n1 = middle(v, note1);
      const n2 = middle(v, note2);
      await moveTo(page, n1.x, n1.y);
      await page.mouse.click(n1.x, n1.y);
      await pause(400);
      await page.keyboard.down('Shift');
      await moveTo(page, n2.x, n2.y);
      await page.mouse.click(n2.x, n2.y);
      await page.keyboard.up('Shift');
      await pause(300);
      expect(await selCount()).toBe(2);
      expect(
        await page.evaluate(
          (id) => document.activeElement?.closest(`[data-block="${id}"]`) !== null,
          p.board,
        ),
      ).toBe(true);
      await shot('05f-two-selected-1440');
      await page.keyboard.press('Delete');
      const after = await poll(
        serverElements,
        (list) => !list.some((e) => e.id === note1.id || e.id === note2.id),
        20_000,
      );
      // The notes and their texts went; nothing else did, and the board is still there.
      expect(after.length).toBe(live - 4);
      const boardRow = ((await stack.select('page_blocks', { id: `eq.${p.board}` })) as Row[])[0];
      expect(boardRow.deleted_at).toBeNull();
    } finally {
      // Put the board back as it was, whatever failed above: ⌘Z through the steps with the board
      // in focus, and the height handle back.
      if (!same(await serverElements())) {
        await page.keyboard.press('Escape');
        await boardTool('selection');
        await clearSelection(await settleBoard());
        await undoUntil(async () => same(await serverElements()), 12);
      }
      const grown = (await heightOf()) - height0;
      if (grown) {
        const back = await centreOf(`[data-block="${p.board}"] .board-resize`);
        await pointerDrag(page, back, { x: back.x, y: back.y - grown }, 10);
      }
    }
    expect(same(await poll(serverElements, same, 20_000)), 'the board undone').toBe(true);
    expect(await poll(heightOf, (h) => h === height0, 20_000)).toBe(height0);
    await shot('05g-undone-1440');
  }, 300_000);

  // -- 6. A notebook ----------------------------------------------------------------------------
  test('6. a notebook: Markdown pasted formatted; pages added and renamed; Move into notebook; ⌘Z', async () => {
    // A tab whose lines tie comes back from ⌘Z in another order until 6b holds: never move one on
    // the shared prod copy (where Notes is that tab only once an earlier run moved its lines away).
    if (PROD) expect(p.notes.id, 'Notes ties keys: run make prod-copy first').not.toBe(p.tied?.id);
    await pickTab(p.other.name);
    await moveTo(page, 10, 500);
    const NB = '[role="tabpanel"] [data-notebook-block]';
    const EDITOR = `${NB} [data-notebook="embed"] [data-notebook-editor]`;
    expect(await page.$(NB)).toBeNull();
    const nbTabs = () =>
      page.evaluate(
        (nb) =>
          [...document.querySelectorAll(`${nb} [role="tab"]`)].map((t) => t.textContent?.trim()),
        NB,
      );
    // What the Notes tab and the other tab were, and what the journey saw: it checks them once
    // both tabs are put back (the prod copy is shared).
    let lines: string[][] = [];
    let moved: { label?: string; left: number; pages: (string | undefined)[] };
    let toast: string | null;
    let undone: string[][];
    let clicked = false;
    const known = await itemIds();
    // The items the journey makes: the new notebook's pages, then the pages Move into notebook makes.
    let made = 0;
    try {
      await press(page, '[data-dock-insert="notebook"]');
      await waitFor(page, (sel) => document.querySelector(sel) !== null, EDITOR, 20_000);
      made = 1;
      await waitFor(
        page,
        (sel) => document.activeElement === document.querySelector(sel),
        EDITOR,
        10_000,
      );
      const MD = [
        '# Garage plan',
        '',
        '- Shelves',
        '  - **Metal** ones, not wood',
        '  - Two deep',
        '- Hooks from the [hardware store](https://example.com/hooks)',
      ].join('\n');
      await realPaste(page, MD);
      await waitFor(page, (sel) => document.querySelector(`${sel} h1`) !== null, EDITOR);
      expect(
        await page.$eval(EDITOR, (el) => ({
          h1: el.querySelector('h1')?.textContent,
          nested: [...el.querySelectorAll('ul > li > ul > li')].map((li) => li.textContent),
          bold: el.querySelector('strong')?.textContent,
          link: el.querySelector('a')?.getAttribute('href'),
          literal: el.textContent?.includes('**') || el.textContent?.includes('](') || false,
        })),
      ).toEqual({
        h1: 'Garage plan',
        nested: ['Metal ones, not wood', 'Two deep'],
        bold: 'Metal',
        link: 'https://example.com/hooks',
        literal: false,
      });
      await shot('06a-pasted-1440');
      // The page takes its heading's name once the paste is saved.
      await waitFor(
        page,
        (nb) => document.querySelector(`${nb} [role="tab"]`)?.textContent?.trim() === 'Garage plan',
        NB,
        15_000,
      );
      await pause(300);
      // A new page, named; the first renamed by a double click.
      await press(page, `${NB} [data-notebook-add]`);
      await waitFor(page, () => document.querySelector('[data-notebook-name]') !== null, undefined);
      await page.keyboard.type('Tools');
      await page.keyboard.press('Enter');
      await waitFor(
        page,
        (sel) => document.activeElement === document.querySelector(sel),
        EDITOR,
        10_000,
      );
      await page.keyboard.type('Drill, level, stud finder.');
      await press(page, { selector: `${NB} [role="tab"]`, text: 'Garage plan' }, { count: 2 });
      await waitFor(page, () => document.querySelector('[data-notebook-name]') !== null, undefined);
      await chord(page, 'a');
      await page.keyboard.type('Garage');
      await page.keyboard.press('Enter');
      expect(await poll(nbTabs, (t) => t.join('|') === 'Garage|Tools')).toEqual([
        'Garage',
        'Tools',
      ]);
      made = 2;
      await shot('06b-pages-1440');

      // Move into notebook, on the Notes tab's lines, through the block menu's submenu.
      await pickTab(p.notes.name);
      lines = await drawn();
      const ids = await drawnIds();
      const target = `[data-block="${ids[2]}"]`;
      await hover(page, target);
      await press(page, `${target} .page-block-more`);
      await page.waitForSelector('[data-move-into-notebook]');
      const label = await page.$eval('[data-move-into-notebook]', (el) => el.textContent?.trim());
      // The sub-trigger, then its item: the pointer travels from one to the other, as a hand does.
      await press(page, '[data-move-into-notebook]');
      await page.waitForSelector('[data-move-into-notebook-new]');
      await shot('06c-submenu-1440');
      await press(page, '[data-move-into-notebook-new]');
      clicked = true;
      await waitFor(page, (nb) => document.querySelectorAll(nb).length === 1, NB, 20_000);
      await pause(800);
      moved = { label, left: (await drawn()).length, pages: await nbTabs() };
      made += moved.pages.length;
      await shot('06d-moved-1440');
      toast = await page.evaluate(
        () => document.body.innerText.match(/Moved \d+ lines? into [^\n]+/)?.[0] ?? null,
      );
      // ⌘Z, outside the text, puts every line back where it was.
      await clickOutsideText();
      await chord(page, 'z');
      undone = await poll(drawn, (d) => d.length === lines.length, 20_000);
      expect(await page.evaluate((nb) => document.querySelectorAll(nb).length, NB)).toBe(0);
      await shot('06e-undone-1440');
    } finally {
      // The Notes tab's lines back, whatever failed above (⌘Z outside the text).
      if (clicked && JSON.stringify(await drawn()) !== JSON.stringify(lines)) {
        await pickTab(p.notes.name);
        await clickOutsideText();
        await undoUntil(async () => JSON.stringify(await drawn()) === JSON.stringify(lines), 3);
      }
      // The notebook off the other tab again, from its block menu.
      await pickTab(p.other.name);
      const nbBlock = await page
        .$eval(NB, (el) => el.closest('[data-block]')!.getAttribute('data-block'))
        .catch(() => null);
      if (nbBlock) {
        await hover(page, { selector: `[data-block="${nbBlock}"]`, at: { x: 0.5, y: 0.1 } });
        await press(page, `[data-block="${nbBlock}"] .page-block-more`);
        await press(page, { selector: '[role="menuitem"]', text: 'Delete' });
        await waitFor(page, (nb) => document.querySelector(nb) === null, NB, 20_000);
      }
      // Its pages (Garage and Tools, back on the page as notes) and the pages ⌘Z of Move into
      // notebook sent to Trash, deleted for good: only once the Notes lines are back, as until
      // then those pages hold them.
      const back = await poll(
        () => onServer(p.notes.id),
        (r) => JSON.stringify(r) === JSON.stringify(lines),
        10_000,
      );
      if (!clicked || JSON.stringify(back) === JSON.stringify(lines)) await putAwayNew(known, made);
    }
    // The tab's sections, in order, became its pages (core/page/notebook.ts textSections): with
    // two labels or more, a page per label, and what comes before the first a page named after
    // the tab; with one, one page named by it; with none, one page named after the tab.
    const s = p.sections;
    const lead = lines.slice(
      0,
      Math.max(
        0,
        lines.findIndex(([, t]) => t === s[0]),
      ),
    );
    const labels =
      s.length >= 2
        ? [...(lead.some(([, t]) => t) ? [p.notes.name] : []), ...s]
        : [s[0] ?? p.notes.name];
    expect(moved).toEqual({
      label: `Move ${lines.length} lines into a notebook`,
      left: 0,
      pages: labels,
    });
    expect(toast).toBe(
      labels.length > 1
        ? `Moved ${lines.length} lines into ${labels.length} pages`
        : `Moved ${lines.length} lines into a new notebook`,
    );
    expect(undone).toEqual(lines);
  }, 240_000);

  // -- 6b. Lines that share a sort key, into a notebook and back ------------------------------
  // The user's third tab holds lines pasted at once before 2026-11-29, on one sort key (they show
  // in id order). ⌘Z of "Move into notebook" must bring them back in that order. Seed only: until
  // it holds, the run would leave the shared prod copy's tab in another order.
  test.skipIf(PROD)(
    '6b. lines that share a sort key: Move into notebook, then ⌘Z, keeps their order',
    async () => {
      expect(p.tied, 'a tab whose lines share a sort key').not.toBeNull();
      const NB = '[role="tabpanel"] [data-notebook-block]';
      await pickTab(p.tied!.name);
      const lines = await drawn();
      expect(await onServer(p.tied!.id)).toEqual(lines);
      let back: string[][];
      let clicked = false;
      const known = await itemIds();
      let made = 0;
      try {
        const target = `[data-block="${(await drawnIds())[1]}"]`;
        await hover(page, target);
        await press(page, `${target} .page-block-more`);
        await press(page, '[data-move-into-notebook]');
        await page.waitForSelector('[data-move-into-notebook-new]');
        await press(page, '[data-move-into-notebook-new]');
        clicked = true;
        await waitFor(page, (nb) => document.querySelectorAll(nb).length === 1, NB, 20_000);
        made = await page.evaluate(
          (nb) => document.querySelectorAll(`${nb} [role="tab"]`).length,
          NB,
        );
        expect(await drawn()).toEqual([]);
        await clickOutsideText();
        await chord(page, 'z');
        back = await poll(drawn, (d) => d.length === lines.length, 20_000);
        await shot('06f-tied-undone-1440');
      } finally {
        // The lines back (one ⌘Z), whatever failed above; the notebook is never deleted here,
        // as it may hold them.
        if (clicked && (await drawn()).length !== lines.length) {
          await clickOutsideText();
          await undoUntil(async () => (await drawn()).length === lines.length, 1);
        }
        // The notebook's page, which ⌘Z sent to Trash, deleted for good once the lines are back.
        if ((await drawn()).length === lines.length) await putAwayNew(known, made);
      }
      expect(back, 'the lines in the order they were').toEqual(lines);
      expect(
        await poll(
          () => onServer(p.tied!.id),
          (r) => r.length === lines.length,
        ),
      ).toEqual(lines);
    },
    120_000,
  );

  // -- 7. Subcollections as a bento; the lone card whole, its words beside ---------------------
  async function parentPage(width: number, theme: string, on: Page = page) {
    await on.setViewport({ width, height: width < 600 ? 844 : 1000 });
    await on.goto(`${ORIGIN}/#/c/${p.parent}`);
    await waitFor(
      on,
      () => document.querySelector('.page-children-bento') !== null,
      undefined,
      30_000,
    );
    await aimAt(on, { selector: '.page-children-bento' });
    await pause(1500);
    const look = await on.evaluate((rowTitle) => {
      const bento = document.querySelector<HTMLElement>('.page-children-bento')!;
      const main = document.getElementById('library-main');
      // A strip (.page-strip, a row of cards at their own size) is made to scroll sideways, with
      // its arrows, when its cards don't fit: at 390 px two wide pictures already don't (a short
      // row grows to fill, layouts.ts fillLine; a long one scrolls). Nothing else is.
      const sideways = [...document.querySelectorAll<HTMLElement>('*')].filter((e) => {
        const s = getComputedStyle(e);
        return (
          (s.overflowX === 'auto' || s.overflowX === 'scroll') &&
          e.scrollWidth > e.clientWidth + 1 &&
          e.getBoundingClientRect().width > 0 &&
          !e.closest('nav') &&
          !e.classList.contains('page-strip')
        );
      });
      const row = [...document.querySelectorAll<HTMLElement>('[data-block]')].find(
        (b) => b.querySelector('.page-row-title')?.textContent?.trim() === rowTitle,
      );
      const feature = row?.querySelector<HTMLElement>('[data-feature]');
      const img = feature?.querySelector<HTMLImageElement>('img');
      const words = feature?.querySelector<HTMLElement>('.page-feature-words');
      const ir = img?.getBoundingClientRect();
      const wr = words?.getBoundingClientRect();
      const box = row?.querySelector('[data-container]')?.getBoundingClientRect();
      const title = words?.querySelector('.page-feature-title')?.getBoundingClientRect();
      return {
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        mainScroll: main ? main.scrollWidth - main.clientWidth : 0,
        bentoScroll: bento.scrollWidth - bento.clientWidth,
        sideways: sideways.map((e) => e.className.toString().slice(0, 60)),
        feature: !!feature,
        fit: img ? getComputedStyle(img).objectFit : null,
        ratio:
          img && ir
            ? { box: ir.width / ir.height, natural: img.naturalWidth / img.naturalHeight }
            : null,
        words: words?.textContent ?? null,
        beside: ir && wr ? wr.left >= ir.right - 1 : null,
        wordsInside:
          box && wr && title ? wr.right <= box.right + 0.5 && title.right <= box.right + 0.5 : null,
      };
    }, p.loneRow);
    await on.evaluate(() => window.scrollTo(0, 0));
    await shot(`07-parent-${width}-${theme}`, on);
    return look;
  }
  const whole = (l: Awaited<ReturnType<typeof parentPage>>) =>
    l.fit === 'contain' || (l.ratio !== null && Math.abs(l.ratio.box - l.ratio.natural) < 0.03);

  test('7. subcollections as a bento with no sideways scroll; the lone card whole, words beside', async () => {
    const wide = await parentPage(1440, 'dark');
    expect(wide).toMatchObject({
      docScroll: 0,
      bentoScroll: 0,
      sideways: [],
      feature: true,
      beside: true,
      wordsInside: true,
    });
    expect(wide.mainScroll).toBeLessThanOrEqual(0);
    expect(whole(wide)).toBe(true);
    expect(wide.words).toBeTruthy();
    const narrow = await parentPage(390, 'dark');
    expect(narrow).toMatchObject({
      docScroll: 0,
      bentoScroll: 0,
      sideways: [],
      feature: true,
      wordsInside: true,
    });
    expect(narrow.mainScroll).toBeLessThanOrEqual(0);
    expect(whole(narrow)).toBe(true);
    await page.setViewport({ width: 1440, height: 1000 });
  }, 120_000);

  // -- 8. Sidebar hover intent ------------------------------------------------------------------
  test('8. sidebar: a row rested on plays; a quick sweep plays only the last', async () => {
    await page.goto(`${ORIGIN}/#/c/${p.parent}`);
    await waitFor(
      page,
      () => document.querySelector('nav li[data-place="collection"]') !== null,
      undefined,
    );
    await pause(1000);
    const ROWS =
      "nav :is([data-place='home'], [data-place='everything'], [data-place='auctions'], [data-place='later'], [data-place='collection']) > .sb-row";
    // The page's own clock, not the test's: when the pointer reached each row (a heading or a gap
    // is "") and when a row began to play. A loaded machine makes the test's pauses longer than
    // asked, so the rule is checked against how long the pointer really stayed on each row.
    type Mark = { kind: 'over' | 'play'; row: string; t: number };
    await page.evaluate((rows) => {
      const w = window as unknown as { marks: Mark[] };
      w.marks = [];
      const nav = document.querySelector('nav')!;
      const name = (el: Element | null) => el?.textContent?.trim().slice(0, 40) ?? '';
      let current: Element | null = null;
      nav.addEventListener(
        'pointerover',
        (e) => {
          const row = (e.target as Element).closest(rows);
          if (row === current) return;
          current = row;
          w.marks.push({ kind: 'over', row: name(row), t: performance.now() });
        },
        { capture: true },
      );
      nav.addEventListener('pointerleave', () => {
        current = null;
        w.marks.push({ kind: 'over', row: '', t: performance.now() });
      });
      new MutationObserver((list) => {
        for (const m of list) {
          const el = m.target as HTMLElement;
          if (m.attributeName === 'data-play' && el.hasAttribute('data-play') && el.matches(rows))
            w.marks.push({ kind: 'play', row: name(el), t: performance.now() });
        }
      }).observe(nav, { subtree: true, attributes: true, attributeFilter: ['data-play'] });
    }, ROWS);
    const rows = await page.evaluate((sel) => {
      return [...document.querySelectorAll<HTMLElement>(sel)]
        .filter(
          (e) => !e.closest('[aria-current="page"]') && !e.querySelector('[aria-current="page"]'),
        )
        .map((e) => {
          const r = e.getBoundingClientRect();
          return {
            x: r.left + Math.min(60, r.width / 2),
            y: r.top + r.height / 2,
            name: e.textContent?.trim().slice(0, 40) ?? '',
            collection: e.parentElement?.getAttribute('data-place') === 'collection',
          };
        })
        .filter((r) => r.y > 0 && r.y < innerHeight);
    }, ROWS);
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(
      await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches),
    ).toBe(true);
    const marks = () =>
      page.evaluate(() => {
        const w = window as unknown as { marks: Mark[] };
        const out = w.marks;
        w.marks = [];
        return { marks: out, now: performance.now() };
      });
    /** Each stay on a row: how long, and whether the row began to play while the pointer was on it. */
    const stays = ({ marks: list, now }: Awaited<ReturnType<typeof marks>>) => {
      const overs = list.filter((m) => m.kind === 'over');
      return overs
        .map((m, i) => {
          const end = overs[i + 1]?.t ?? now;
          const play = list.find(
            (x) => x.kind === 'play' && x.row === m.row && x.t >= m.t && x.t <= end + 20,
          );
          return { row: m.row, stay: end - m.t, after: play ? play.t - m.t : null };
        })
        .filter((s) => s.row);
    };
    /** The rule (useRowSettle): a row plays when the pointer stays HOVER_INTENT_MS, and not before. */
    const judge = (list: ReturnType<typeof stays>) => {
      for (const s of list) {
        // A timer never fires early; the stays near the threshold are left to the timer's jitter.
        if (s.after !== null) expect(s.after, s.row).toBeGreaterThanOrEqual(HOVER_INTENT_MS - 2);
        if (s.stay < HOVER_INTENT_MS - 15) expect(s.after, `${s.row} passed`).toBeNull();
        if (s.stay > HOVER_INTENT_MS + 40) expect(s.after, `${s.row} rested`).not.toBeNull();
      }
    };
    // Rest on one collection's row: it plays, after the hover intent and not before.
    const one = rows.filter((r) => r.collection)[3];
    await moveTo(page, 900, 500);
    await pause(300);
    await marks();
    await moveTo(page, one.x, one.y, 4);
    await pause(400);
    await shot('08a-rest-1440');
    const rest = stays(await marks());
    judge(rest);
    expect(rest.at(-1)).toMatchObject({ row: one.name });
    expect(rest.at(-1)!.after).not.toBeNull();
    // Away, let it finish, then a quick sweep down eight rows: one move a row, no pause.
    await moveTo(page, 900, 500);
    await pause(1500);
    await marks();
    const sweep = rows.slice(0, 8);
    for (const r of sweep) await page.mouse.move(r.x, r.y);
    await pause(400);
    const swept = stays(await marks());
    judge(swept);
    // It was a sweep (most rows passed quicker than the intent), and only the last row played.
    const quick = swept.filter((s) => s.stay < HOVER_INTENT_MS - 15).length;
    expect(quick, `rows passed quickly: ${JSON.stringify(swept)}`).toBeGreaterThanOrEqual(4);
    expect(swept.at(-1)).toMatchObject({ row: sweep.at(-1)!.name });
    expect(swept.at(-1)!.after).not.toBeNull();
    await moveTo(page, 900, 500);
  }, 60_000);

  // -- 9. Report a problem; make bugs; to Trash -------------------------------------------------
  test('9. ⌥⇧B opens Report a problem; saved; make bugs lists it; to Trash from its card', async () => {
    const TEXT = `Journey check ${Date.now()}: the notes paste`;
    const noteOf = async () =>
      (
        (await stack.select('items', {
          user_id: `eq.${owner}`,
          type: 'eq.note',
          deleted_at: 'is.null',
        })) as { id: string; body_md: string | null }[]
      ).find((r) => (r.body_md ?? '').includes(TEXT)) ?? null;
    const bugs = () =>
      execFileSync('node', ['tools/bugs.mjs', ...(PROD ? [] : ['--user', account.email])], {
        cwd: ROOT,
        encoding: 'utf8',
      });
    /** To Trash, from the card's own menu (a real right-click). */
    async function trashFromCard(id: string) {
      await page.goto(`${ORIGIN}/#/c/${feedbackId(owner)}`);
      const cardSel = `[data-item="${id}"]`;
      await waitFor(page, (s) => document.querySelector(s) !== null, cardSel, 30_000);
      await press(page, cardSel, { button: 'right' });
      await waitFor(
        page,
        () =>
          [...document.querySelectorAll('[role="menuitem"]')].some((e) =>
            e.textContent?.trim().startsWith('Move to Trash'),
          ),
        undefined,
      );
      await shot('09b-card-menu-1440');
      const trash = await page.evaluate(() =>
        [...document.querySelectorAll('[role="menuitem"]')]
          .find((e) => e.textContent?.trim().startsWith('Move to Trash'))!
          .textContent!.trim(),
      );
      await press(page, { selector: '[role="menuitem"]', text: trash });
      const deleted = await poll(
        async () =>
          ((await stack.select('items', { id: `eq.${id}` })) as { deleted_at: string | null }[])[0]
            ?.deleted_at ?? null,
        (d) => d !== null,
        20_000,
      );
      expect(deleted, 'the note in Trash').not.toBeNull();
    }
    /** The collection the report made, deleted from its sidebar row's menu, as a person does. */
    async function deleteCollection(id: string) {
      const name = String(
        ((await stack.select('collections', { id: `eq.${id}` })) as Row[])[0]?.name ?? '',
      );
      const row = `nav li[data-place="collection"]:has(> a[href="#/c/${id}"])`;
      await hover(page, `${row} > a`);
      await press(page, { selector: `${row} > .sb-menu button`, text: 'More' });
      await press(page, { selector: '[role="menuitem"]', text: 'Delete collection' });
      await waitFor(
        page,
        (n) =>
          document.querySelector('[role="dialog"]')?.textContent?.includes(`Delete “${n}”?`) ??
          false,
        name,
      );
      await press(page, { selector: '[role="dialog"] button', text: 'Delete collection' });
      const gone = await poll(
        () => stack.select('collections', { id: `eq.${id}`, deleted_at: 'is.null' }),
        (r) => r.length === 0,
      );
      expect(gone, `${name} deleted`).toEqual([]);
    }
    let saved: Awaited<ReturnType<typeof noteOf>> = null;
    let listed: boolean;
    const known = await itemIds();
    // Saver feedback: made by the first report (the seed has none; the prod copy may).
    const hadFeedback =
      (await stack.select('collections', { id: `eq.${feedbackId(owner)}`, deleted_at: 'is.null' }))
        .length > 0;
    try {
      await openPage();
      await moveTo(page, 900, 140);
      await page.mouse.click(900, 140);
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      await page.keyboard.press('KeyB');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Alt');
      await waitFor(
        page,
        () => document.activeElement?.matches('[data-report-field]') === true,
        undefined,
      );
      await page.keyboard.type(TEXT);
      await shot('09a-report-1440');
      // The Save button (its text is "Save" and its key hint).
      await press(page, '[data-report-sheet] button.capture-key');
      await waitFor(
        page,
        () => document.body.innerText.includes('Saved to Saver feedback'),
        undefined,
      );
      saved = await poll(noteOf, (r) => r !== null, 30_000);
      listed = bugs().includes(TEXT);
    } finally {
      // The note goes to Trash, whatever failed above: the prod copy's feedback is the user's.
      // Then it is deleted for good, and the collection the report made goes too.
      const left = saved ?? (await noteOf());
      if (left) await trashFromCard(left.id);
      await putAwayNew(known, left ? 1 : 0);
      const made = await stack.select('collections', {
        id: `eq.${feedbackId(owner)}`,
        deleted_at: 'is.null',
      });
      if (!hadFeedback && made.length > 0) {
        await page.goto(`${ORIGIN}/#/all`);
        await deleteCollection(feedbackId(owner));
      }
    }
    expect(saved).not.toBeNull();
    expect(listed, 'make bugs lists the note').toBe(true);
    expect(bugs()).not.toContain(TEXT);
  }, 120_000);

  // -- 10. Keyboard from page load; ⌘K finds a page line ----------------------------------------
  test('10. Tab from page load skips to the library; ⌘K finds a page line and opens it', async () => {
    await page.goto(`${ORIGIN}/#/c/${p.page}`);
    await page.reload();
    await waitFor(
      page,
      () => document.querySelector('[role="tablist"]') !== null,
      undefined,
      30_000,
    );
    await pause(1500);
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => document.activeElement?.hasAttribute('data-skip-link') ?? false),
    ).toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('library-main');
    let presses = 0;
    for (; presses < 5; presses++) {
      await page.keyboard.press('Tab');
      const inMain = await page.evaluate(() => {
        const a = document.activeElement;
        return !!a && a.id !== 'library-main' && !!a.closest('#library-main');
      });
      if (inMain) break;
    }
    expect(presses).toBeLessThan(5);
    await shot('10a-first-stop-1440');
    await chord(page, 'k');
    await waitFor(page, () => document.activeElement?.tagName === 'INPUT', undefined);
    await page.keyboard.type(p.searchLine.text);
    // The hit for the line's own block (the review: the first hit was pressed, whichever line it
    // held).
    const hit = `[data-page-hit="${p.searchLine.id}"]`;
    await waitFor(
      page,
      ([s, t]) => document.querySelector(s)?.textContent?.includes(t) ?? false,
      [hit, p.searchLine.text] as const,
      20_000,
    );
    await shot('10b-search-hit-1440');
    await press(page, hit);
    await waitFor(
      page,
      (n) => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === n,
      p.searchLine.tab,
      20_000,
    );
    await pause(800);
    expect(
      await page.evaluate(
        ([id, t]) => {
          const el = document.querySelector<HTMLElement>(`[data-text-block="${id}"]`);
          const r = el?.getBoundingClientRect();
          return el?.textContent === t && !!r && r.top >= 0 && r.bottom <= innerHeight;
        },
        [p.searchLine.id, p.searchLine.text] as const,
      ),
      'the line on screen',
    ).toBe(true);
  }, 120_000);

  // -- Light, 390 wide -------------------------------------------------------------------------
  test('light theme at 390: every tab and the parent page, no sideways scroll', async () => {
    const light = await launchFirefox({ extraPrefsFirefox: { 'ui.systemUsesDarkTheme': 0 } });
    try {
      const on = await light.browser.newPage();
      await on.setViewport({ width: 390, height: 844 });
      await on.goto(`${ORIGIN}/`);
      await signIn(on, account as never);
      await synced(on, 180_000);
      expect(await on.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
      for (const name of p.tabNames) {
        await pickTab(name, on);
        expect(
          await on.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
          name,
        ).toBe(0);
        await shot(`L-${name.replace(/\W+/g, '-')}-390-light`, on);
      }
      const look = await parentPage(390, 'light', on);
      expect(look).toMatchObject({ docScroll: 0, bentoScroll: 0, sideways: [] });
    } finally {
      await light.close();
    }
  }, 300_000);

  // -- Put back --------------------------------------------------------------------------------
  // Every journey puts back what it changed. On the prod copy (JOURNEYS_PROD=1) that is the user's
  // library: round 2's second review found one run left 2 notes, 8 items in Trash and a
  // collection, and nothing checked it.
  test('the library holds what it held before the journeys', async () => {
    const want = JSON.stringify(start);
    expect(await poll(library, (l) => JSON.stringify(l) === want, 30_000)).toEqual(start);
  }, 60_000);
});

// e2e:web_page_notebook (the user, 2026-11-29: "WHY IS EVERY LINE A NEW LINE. Why cant we have
// notebooks / GROUPED notes. Text box SINGLE where I can paste markdown have it formatted. Have
// pages. Name pages. Add images."): on a collection page, the dock adds a notebook; a real
// clipboard paste (⌘V / Ctrl+V of text the page put on the system clipboard) of multi-line
// Markdown arrives as one formatted document, which the Mac pulls as Markdown in the page's note;
// a second page is added and named in place, the first renamed by double-click, moved with ⌥←,
// deleted and brought back with Undo; a pasted picture shows in the page; the page's loose text
// lines move into a notebook page in one step and Undo puts them back; pages never show as loose
// cards. LOOK=1 also saves screenshots at 1440 and 390 px (LOOK_OUT, LOOK_THEME=dark).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { hover, poll, press, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let notebookId = '';

const env = process.env;
const SHOTS = env.LOOK
  ? (env.LOOK_OUT ?? '/private/tmp/claude-501/saver-e2e/notebook-shots')
  : null;
const ACCEL = process.platform === 'darwin' ? 'Meta' : 'Control';

const MD = [
  '# Lisbon days',
  '',
  'Pack **light**, walk _everywhere_, and check [the tram map](https://www.carris.pt).',
  'Trams fill up after ten.',
  '',
  '## Bring',
  '',
  '- Comfortable shoes',
  '  - Not the new ones',
  '- Rain jacket',
  '',
  '1. Alfama at sunrise',
  '2. Pastéis in Belém',
  '',
  '- [ ] Book the fado table',
  '- [x] Buy Viva Viagem card',
  '',
  '> Slow down; the city rewards it.',
  '',
  '```',
  'tram 28 → Graça',
  '```',
  '',
  '---',
  '',
  'Last line.',
].join('\n');

const LINES = [
  { style: 'heading', text: 'Ideas from the hostel' },
  { style: 'bullet', text: 'Wine bar on Rua da Rosa' },
  { style: 'bullet', text: 'Fado in Mouraria' },
];

const BLOCK = '[data-notebook-block]';
const EDITOR = `${BLOCK} [data-notebook="embed"] [data-notebook-editor]`;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-page-notebook');
  // Loose text lines on the trip's page, one block per line, as a page made before notebooks has.
  let key = 'a';
  for (const line of LINES) {
    await seeded.account.write('page_blocks', uuid7(), {
      collection_id: seeded.ids.trip,
      parent_id: null,
      kind: 'text',
      sort_key: (key = String.fromCharCode(key.charCodeAt(0) + 1)),
      block_props: {
        style: line.style,
        doc: { type: 'paragraph', content: [{ type: 'text', text: line.text }] },
      },
    });
  }
  await seeded.account.sync();
  web = await startWeb({
    // The page may write and read the system clipboard without a click first (the test's own
    // writeText); the paste itself is the browser's, from ⌘V.
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
      ...(env.LOOK_THEME ? { 'ui.systemUsesDarkTheme': env.LOOK_THEME === 'dark' ? 1 : 0 } : {}),
    },
  });
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function shot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await pause(400);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) as `${string}.png`, fullPage: false });
}

/** The tab names of the first notebook, in order. */
const tabNames = (sel = BLOCK) =>
  page.evaluate(
    (s) =>
      [...document.querySelectorAll(`${s} [role="tab"]`)].map(
        (t) =>
          (t.querySelector('input') as HTMLInputElement | null)?.value ?? t.textContent?.trim(),
      ),
    sel,
  );

/** An element's box on screen, rounded to the pixel. */
const boxOf = (sel: string) =>
  page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      left: Math.round(r.left),
      width: Math.round(r.width),
    };
  });

/** What a click at (x, y) would land on: the nearest element matching `sel`, or null. */
const hitAt = (x: number, y: number, sel: string) =>
  page.evaluate(
    (px, py, s) => {
      const el = document.elementFromPoint(px, py)?.closest(s);
      return el ? (el.getAttribute('data-page-tab') ?? el.tagName.toLowerCase()) : null;
    },
    x,
    y,
    sel,
  );

/** The toasts on show: [message, its action's label or null]. */
const toasts = () =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.toast-stack [role="status"]')].map((el) => [
      el.querySelector('span')?.textContent ?? '',
      el.querySelector('[data-toast-action]')?.textContent ?? null,
    ]),
  );

/** Where the pointer rests on "+" (round 2: it never moves under it). */
let plusAt = { x: 0, y: 0 };

/** The ids of the first notebook's pages, in order. */
const pageIds = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-notebook-block] [data-page-tab]')].map((t) =>
      t.getAttribute('data-page-tab'),
    ),
  );

/**
 * A real paste: the page puts `parts` on the system clipboard (text, HTML, a PNG), then ⌘V (Ctrl+V)
 * pastes them as a person does. No ClipboardEvent is built by hand (audit P9).
 */
async function realPaste(parts: { text?: string; html?: string; png?: boolean }) {
  await page.evaluate(async ({ text, html, png }) => {
    const items: Record<string, Blob> = {};
    if (text !== undefined) items['text/plain'] = new Blob([text], { type: 'text/plain' });
    if (html !== undefined) items['text/html'] = new Blob([html], { type: 'text/html' });
    if (png) {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 40;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#2f6db8';
      ctx.fillRect(0, 0, 64, 40);
      items['image/png'] = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
    }
    await navigator.clipboard.write([new ClipboardItem(items)]);
  }, parts);
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('v');
  await page.keyboard.up(ACCEL);
}

/**
 * Puts the caret right after `text` in the open page with a real click on its last letter's right
 * half (round 2 review: it was a DOM selection), and checks it landed there.
 */
async function caretAfterText(text: string) {
  const at = await page.evaluate(
    (sel, t) => {
      const root = document.querySelector<HTMLElement>(sel)!;
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.textContent!.indexOf(t);
        if (i < 0) continue;
        n.parentElement!.scrollIntoView({ block: 'center' });
        const range = document.createRange();
        range.setStart(n, i + t.length - 1);
        range.setEnd(n, i + t.length);
        const r = range.getBoundingClientRect();
        return { x: r.right - 1, y: r.top + r.height / 2 };
      }
      return null;
    },
    EDITOR,
    text,
  );
  if (!at) throw new Error(`no "${text}" in the page`);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.mouse.click(at.x, at.y);
  await pause(150);
  const before = await page.evaluate(() => {
    const s = getSelection();
    return s?.isCollapsed ? (s.anchorNode?.textContent ?? '').slice(0, s.anchorOffset) : null;
  });
  expect(before?.endsWith(text)).toBe(true);
}

/** The open page's blocks: a list as its items' lines, any other block as its text. */
const outline = () =>
  page.$eval(EDITOR, (el) =>
    [...el.children].map((c) => {
      const tag = c.tagName.toLowerCase();
      if (tag !== 'ul' && tag !== 'ol') return `${tag}:${c.textContent}`;
      const items = [...c.children].map((li) => li.querySelector('p')?.textContent ?? '');
      return `${tag}[${items.join(', ')}]`;
    }),
  );

/** The note as the Mac pulls it. */
async function onMac(itemId: string, done: (row: Record<string, unknown> | null) => boolean) {
  return poll(
    async () => {
      await seeded.account.sync();
      return (await seeded.account.store.row('items', itemId)) as Record<string, unknown> | null;
    },
    done,
    40_000,
  );
}

test('the dock adds a notebook with its first page, the caret in it', async () => {
  // A real pointer click (review 2026-11-29: a text block's "•••" no longer lies over the dock).
  await page.click('[data-dock-insert="notebook"]');
  await waitFor(page, (sel) => document.querySelector(sel) !== null, EDITOR, 20_000);
  await waitFor(
    page,
    (sel) => document.activeElement === document.querySelector(sel),
    EDITOR,
    10_000,
  );
  notebookId = await page.$eval(BLOCK, (el) => el.getAttribute('data-notebook-block') ?? '');
  expect(notebookId).not.toBe('');
  expect(await page.$eval(BLOCK, (el) => el.getAttribute('aria-label'))).toBe('Notebook, 1 page');
  expect(await tabNames()).toEqual(['Untitled']);
});

test('a real paste of multi-line Markdown arrives as one formatted document', async () => {
  // Round 2 (2026-11-29): the pointer rests on "+" while the page names itself after its heading
  // once the paste is saved. The "+" moved 24 px right then, and a click there hit the tab. (The
  // notebook goes to the top first, so the pasted page fits and the page need not scroll.)
  // A real click in the empty page puts the caret there (round 2 review: it was page.focus).
  await press(page, EDITOR);
  await waitFor(page, (sel) => document.activeElement === document.querySelector(sel), EDITOR);
  await page.$eval(BLOCK, (el) => el.scrollIntoView({ block: 'start' }));
  await pause(300);
  const plus = await boxOf('[data-notebook-add]');
  plusAt = { x: plus.x, y: plus.y };
  await page.mouse.move(plus.x - 60, plus.y + 40, { steps: 6 });
  await page.mouse.move(plus.x, plus.y, { steps: 8 });
  // The page puts the text on the system clipboard; ⌘V (Ctrl+V) pastes it as a person does.
  await page.evaluate((md) => navigator.clipboard.writeText(md), MD);
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('v');
  await page.keyboard.up(ACCEL);
  await waitFor(page, (sel) => document.querySelector(`${sel} h1`) !== null, EDITOR);
  const shape = await page.$eval(EDITOR, (el) => ({
    blocks: [...el.children].map(
      (c) =>
        c.tagName.toLowerCase() +
        (c.getAttribute('data-type') ? `:${c.getAttribute('data-type')}` : ''),
    ),
    h1: el.querySelector('h1')?.textContent,
    bold: el.querySelector('strong')?.textContent,
    italic: el.querySelector('em')?.textContent,
    link: el.querySelector('a')?.getAttribute('href'),
    breaks: el.querySelectorAll('p br').length,
    nested: el.querySelector('ul > li > ul > li')?.textContent,
    numbered: [...el.querySelectorAll('ol > li')].map((li) => li.textContent),
    checked: [...el.querySelectorAll('li[data-type="taskItem"]')].map((li) =>
      li.getAttribute('data-checked'),
    ),
    quote: el.querySelector('blockquote')?.textContent,
    code: el.querySelector('pre')?.textContent,
    rule: el.querySelector('hr') !== null,
  }));
  expect(shape.blocks).toEqual([
    'h1',
    'p',
    'h2',
    'ul',
    'ol',
    'ul:taskList',
    'blockquote',
    'pre',
    'hr',
    'p',
  ]);
  expect(shape).toMatchObject({
    h1: 'Lisbon days',
    bold: 'light',
    italic: 'everywhere',
    link: 'https://www.carris.pt',
    nested: 'Not the new ones',
    numbered: ['Alfama at sunrise', 'Pastéis in Belém'],
    checked: ['false', 'true'],
    quote: 'Slow down; the city rewards it.',
    code: 'tram 28 → Graça',
    rule: true,
  });
  // The paragraph's two lines are one paragraph with a line break, not a block per line.
  expect(shape.breaks).toBeGreaterThanOrEqual(1);
  // The tab takes the page's first line as its name until it has one of its own.
  await waitFor(
    page,
    () =>
      document.querySelector('[data-notebook-block] [role="tab"]')?.textContent === 'Lisbon days',
    undefined,
  );
  // The "+" stayed under the pointer, and a click there would land on it.
  const still = await boxOf('[data-notebook-add]');
  expect({ x: still.x, y: still.y }).toEqual(plusAt);
  expect(await hitAt(plusAt.x, plusAt.y, '[data-notebook-add], [role="tab"]')).toBe('button');
  await shot('notebook-1440');

  // The Mac pulls the page's note as Markdown, in the trip collection.
  const [pageId] = await pageIds();
  const row = await onMac(pageId!, (r) => String(r?.body_md ?? '').includes('Last line.'));
  const body = String(row?.body_md ?? '');
  for (const line of [
    '# Lisbon days',
    'Pack **light**, walk _everywhere_, and check [the tram map](https://www.carris.pt).\nTrams fill up after ten.',
    '- Comfortable shoes',
    '- Not the new ones',
    '1. Alfama at sunrise',
    '- [ ] Book the fado table',
    '- [x] Buy Viva Viagem card',
    '> Slow down; the city rewards it.',
    'tram 28 → Graça',
    '---',
  ]) {
    expect(body).toContain(line);
  }
  expect(row?.type).toBe('note');
  const adds = (await seeded.account.store.rows('item_collections')).filter(
    (r) => r.item_id === pageId && r.deleted_at == null,
  );
  expect(adds.map((r) => r.collection_id)).toEqual([seeded.ids.trip]);
  // A page is not also a loose card on the page.
  expect(await page.$(`[data-item="${pageId}"]`)).toBeNull();
});

test('pages are added, named in place, renamed, moved, deleted and brought back', async () => {
  // A click where the pointer has rested since the paste: it adds a page.
  await page.mouse.click(plusAt.x, plusAt.y);
  await waitFor(page, () => document.querySelector('[data-notebook-name]') !== null, undefined);
  await page.keyboard.type('Day two');
  await page.keyboard.press('Enter');
  await waitFor(
    page,
    (sel) => document.activeElement === document.querySelector(sel),
    EDITOR,
    10_000,
  );
  await page.keyboard.type('Ferry to Cacilhas at nine.');
  expect(await tabNames()).toEqual(['Lisbon days', 'Day two']);
  expect(await page.$eval(BLOCK, (el) => el.getAttribute('aria-label'))).toBe('Notebook, 2 pages');

  // Rename the first page by double-click.
  const first = '[data-notebook-block] [role="tab"]:first-child';
  await page.click(first, { count: 2 });
  await waitFor(page, () => document.querySelector('[data-notebook-name]') !== null, undefined);
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('a');
  await page.keyboard.up(ACCEL);
  await page.keyboard.type('Packing');
  await page.keyboard.press('Enter');
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll('[data-notebook-block] [role="tab"]')]
        .map((t) => t.textContent)
        .join('|') === 'Packing|Day two',
    undefined,
  );
  const [packingId, dayTwoId] = await pageIds();
  const renamed = await onMac(packingId!, (r) => r?.title === 'Packing');
  expect(renamed?.title).toBe('Packing');

  // ⌥← on the second tab moves it first (a real click on the tab: it was page.focus).
  await press(page, `[data-page-tab="${dayTwoId}"]`);
  await page.keyboard.down('Alt');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.up('Alt');
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll('[data-notebook-block] [role="tab"]')]
        .map((t) => t.textContent)
        .join('|') === 'Day two|Packing',
    undefined,
  );
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Day two');

  // Delete "Day two" from the page menu; Undo in the toast brings it back in its place.
  await page.click(`[data-page-tab="${dayTwoId}"]`);
  await page.click('[data-notebook-menu]');
  await page.waitForSelector('[data-notebook-delete]');
  await page.click('[data-notebook-delete]');
  await waitFor(page, () => document.body.innerText.includes('Deleted “Day two”'), undefined);
  expect(await tabNames()).toEqual(['Packing']);
  // The toast's Undo, a real click.
  await page.click('.toast-stack [data-toast-action]');
  const both = () =>
    [...document.querySelectorAll('[data-notebook-block] [role="tab"]')]
      .map((t) => t.textContent)
      .join('|') === 'Day two|Packing';
  await waitFor(page, both, undefined);
  expect(await poll(toasts, (l) => l.some(([m]) => m === 'Restored “Day two”'))).toContainEqual([
    'Restored “Day two”',
    null,
  ]);
  const back = await onMac(
    dayTwoId!,
    (r) => r?.deleted_at == null && String(r?.body_md ?? '').includes('Ferry'),
  );
  expect(back?.deleted_at ?? null).toBeNull();

  // Round 2 (2026-11-29): deleted again and brought back with ⌘Z, the toast says so too, in
  // place of its Undo.
  await page.click(`[data-page-tab="${dayTwoId}"]`);
  await page.click('[data-notebook-menu]');
  await page.waitForSelector('[data-notebook-delete]');
  await page.click('[data-notebook-delete]');
  expect(
    await poll(toasts, (l) => l.some(([m, a]) => m === 'Deleted “Day two”' && a === 'Undo')),
  ).toContainEqual(['Deleted “Day two”', 'Undo']);
  await poll(tabNames, (names) => names.join('|') === 'Packing');
  // ⌘Z where the focus is after the menu (round 2 review: a JS blur() ran first).
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('z');
  await page.keyboard.up(ACCEL);
  await waitFor(page, both, undefined);
  // (The old toast fades out first: it must be gone, not only covered.)
  const now = await poll(
    toasts,
    (l) =>
      l.some(([m]) => m === 'Restored “Day two”') && !l.some(([m]) => m === 'Deleted “Day two”'),
  );
  expect(now).toContainEqual(['Restored “Day two”', null]);
  expect(now.some(([m]) => m === 'Deleted “Day two”')).toBe(false);
});

test('a picture pasted into a page shows in it', async () => {
  await page.click('[data-notebook-block] [role="tab"]:first-child');
  await caretAfterText('nine.');
  await realPaste({ png: true });
  await waitFor(
    page,
    () => document.querySelector('[data-notebook-block] [data-note-image] img') !== null,
    undefined,
    20_000,
  );
  const [dayTwoId] = await pageIds();
  const row = await onMac(dayTwoId!, (r) => /saver-asset:/.test(String(r?.body_md ?? '')));
  expect(String(row?.body_md)).toMatch(/^Ferry to Cacilhas at nine\.\n\n!\[Photo\]\(saver-asset:/);
});

test('real pastes land among the blocks: HTML and plain Markdown into a list (AU-3)', async () => {
  await page.click('[data-notebook-add]');
  await waitFor(page, () => document.querySelector('[data-notebook-name]') !== null, undefined);
  await page.keyboard.type('Groceries');
  await page.keyboard.press('Enter');
  await waitFor(
    page,
    (sel) => document.activeElement === document.querySelector(sel),
    EDITOR,
    10_000,
  );
  await page.keyboard.type('- eggs');
  await page.keyboard.press('Enter');
  await page.keyboard.type('milk');
  expect(await outline()).toEqual(['ul[eggs, milk]']);

  // HTML from a web page, at the end of "eggs": the heading does not join the line, the list
  // does not nest under it, the table is readable, and "milk" carries on after.
  await caretAfterText('eggs');
  await realPaste({
    text: 'Sub heading\nbread\nbutter\na b\n1 2',
    html: '<h2>Sub heading</h2><ul><li>bread</li><li>butter</li></ul><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>',
  });
  await waitFor(page, (sel) => document.querySelector(`${sel} h2`) !== null, EDITOR);
  expect(await outline()).toEqual([
    'ul[eggs]',
    'h2:Sub heading',
    'ul[bread, butter]',
    'p:| a | b || --- | --- || 1 | 2 |',
    'ul[milk]',
  ]);
  // One ⌘Z takes the whole paste back.
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('z');
  await page.keyboard.up(ACCEL);
  await waitFor(page, (sel) => document.querySelector(`${sel} h2`) === null, EDITOR);
  expect(await outline()).toEqual(['ul[eggs, milk]']);

  // Markdown copied as plain text, starting on a new line: its lines join the list as items and
  // its heading is a heading.
  await caretAfterText('eggs');
  await realPaste({ text: '\nbread\nbutter\n# Not a heading?' });
  await waitFor(page, (sel) => document.querySelector(`${sel} h1`) !== null, EDITOR);
  expect(await outline()).toEqual(['ul[eggs, bread, butter]', 'h1:Not a heading?', 'ul[milk]']);
  await shot('notebook-paste-1440');

  const id = await page.$eval('[data-notebook-block] [role="tab"][aria-selected="true"]', (t) =>
    t.getAttribute('data-page-tab'),
  );
  const row = await onMac(id!, (r) => String(r?.body_md ?? '').includes('Not a heading?'));
  expect(String(row?.body_md)).toMatch(/^- eggs\n- bread\n- butter\n+# Not a heading\?\n+- milk$/);
});

test('loose text lines move into a notebook page in one step, and Undo puts them back', async () => {
  const lineIds = await page.evaluate(
    (texts) =>
      texts.map(
        (text) =>
          [...document.querySelectorAll<HTMLElement>('[data-block][data-kind="text"]')]
            .find((b) => b.textContent?.includes(text))
            ?.getAttribute('data-block') ?? null,
      ),
    LINES.map((l) => l.text),
  );
  expect(lineIds.every(Boolean)).toBe(true);
  // The block menu with the pointer, as the review did (round 2 review: it was page.focus and
  // Enter): a click on "•••", the pointer onto "Move 3 lines into a notebook", a click on "New
  // notebook".
  const last = `[data-block="${lineIds[2]}"]`;
  await hover(page, last);
  await press(page, `${last} .page-block-more`);
  await page.waitForSelector('[data-move-into-notebook]');
  expect(await page.$eval('[data-move-into-notebook]', (el) => el.textContent?.trim())).toBe(
    'Move 3 lines into a notebook',
  );
  await hover(page, '[data-move-into-notebook]');
  await page.waitForSelector('[data-move-into-notebook-new]');
  await press(page, '[data-move-into-notebook-new]');
  await waitFor(
    page,
    () => document.querySelectorAll('[data-notebook-block]').length === 2,
    undefined,
  );
  const ids = lineIds as string[];
  await waitFor(
    page,
    (gone) => gone.every((id) => !document.querySelector(`[data-block="${id}"]`)),
    ids,
  );
  const moved = await page.evaluate(() => {
    const block = [...document.querySelectorAll('[data-notebook-block]')].find(
      (b) => b.querySelector('[role="tab"]')?.textContent === 'Ideas from the hostel',
    );
    return {
      id: block?.querySelector('[data-page-tab]')?.getAttribute('data-page-tab') ?? null,
      heading: block?.querySelector('[data-notebook-editor] h3')?.textContent ?? null,
      name: block?.querySelector('[role="tab"]')?.textContent ?? null,
      items: [...(block?.querySelectorAll('[data-notebook-editor] li') ?? [])].map(
        (li) => li.textContent,
      ),
    };
  });
  // The heading names the page (its tab) and is not its first line too.
  expect(moved).toMatchObject({
    heading: null,
    name: 'Ideas from the hostel',
    items: ['Wine bar on Rua da Rosa', 'Fado in Mouraria'],
  });
  const note = await onMac(moved.id!, (r) => String(r?.body_md ?? '').includes('Mouraria'));
  expect(note?.body_md).toBe('- Wine bar on Rua da Rosa\n- Fado in Mouraria');
  expect(note?.title).toBe('Ideas from the hostel');
  await shot('notebook-moved-1440');

  // The toast says what moved (and offers Undo, checked last).
  const MOVED = 'Moved 3 lines into a new notebook';
  const offered = await poll(toasts, (list) => list.some(([m]) => m === MOVED));

  // ⌘Z right away, where the move left the focus: in the new page, whose own history has nothing
  // to undo (round 2 review: a JS blur() ran first, and a real ⌘Z there did nothing). It brings
  // the lines back and takes the page away.
  expect(
    await page.evaluate(() => document.activeElement?.closest('[data-notebook-editor]') !== null),
  ).toBe(true);
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('z');
  await page.keyboard.up(ACCEL);
  await waitFor(
    page,
    (back) =>
      back.every((text) => document.body.innerText.includes(text)) &&
      document.querySelectorAll('[data-notebook-block]').length === 1,
    LINES.map((l) => l.text),
  );
  // Round 2 (2026-11-29): the toast said "Moved…" with Undo after ⌘Z had undone it. It says it
  // was undone now, in its place, with no Undo left to press.
  const after = await poll(
    toasts,
    (list) => list.some(([m]) => m === `Undone: ${MOVED}`) && !list.some(([m]) => m === MOVED),
  );
  expect(after).toContainEqual([`Undone: ${MOVED}`, null]);
  expect(after.some(([m]) => m === MOVED)).toBe(false);
  const gone = await onMac(moved.id!, (r) => r?.deleted_at != null);
  expect(gone?.deleted_at).not.toBeNull();
  // The toast had offered the same step as ⌘Z.
  expect(offered).toContainEqual([MOVED, 'Undo']);
});

// Round 2 (2026-11-29): a page takes its first line's name once its save lands. The tabs after it
// moved under the pointer then, and a picked tab grew (bold). While the pointer is on the tabs the
// new name waits until it leaves, and a picked tab keeps its width.
test('tabs stay under the pointer while a page names itself, and when one is picked', async () => {
  // A new page, left untitled (Escape), moved first with ⌥←, then Enter goes into it. "+" is
  // found again: the pointer's moves in the tests before scrolled the page.
  await page.$eval(BLOCK, (el) => el.scrollIntoView({ block: 'start' }));
  await pause(300);
  plusAt = await boxOf('[data-notebook-add]');
  await page.mouse.move(plusAt.x, plusAt.y, { steps: 6 });
  await page.mouse.click(plusAt.x, plusAt.y);
  await waitFor(page, () => document.querySelector('[data-notebook-name]') !== null, undefined);
  await page.keyboard.press('Escape');
  const fresh = await poll(
    () => page.evaluate(() => document.activeElement?.getAttribute('data-page-tab') ?? null),
    (id) => id !== null,
  );
  expect(fresh).not.toBeNull();
  for (let at = (await pageIds()).indexOf(fresh); at > 0; at -= 1) {
    await page.keyboard.down('Alt');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Alt');
    await poll(pageIds, (ids) => ids.indexOf(fresh) === at - 1);
  }
  expect((await pageIds())[0]).toBe(fresh);
  await page.keyboard.press('Enter');
  await waitFor(
    page,
    (sel) => document.activeElement === document.querySelector(sel),
    EDITOR,
    10_000,
  );
  // The pointer rests on the second tab while the first page gets its text.
  const second = (await pageIds())[1]!;
  const tab = `[data-page-tab="${second}"]`;
  const before = await boxOf(tab);
  await page.mouse.move(before.x + 40, before.y + 60);
  await page.mouse.move(before.x, before.y, { steps: 8 });
  await realPaste({ text: '# Rossio square at night\n\nCrowded, but worth it.' });
  // The save lands (the Mac has it), and the page would now be named after its heading.
  await onMac(fresh!, (r) => String(r?.body_md ?? '').includes('worth it'));
  await pause(400);
  expect(await boxOf(tab)).toEqual(before);
  expect(await hitAt(before.x, before.y, '[role="tab"]')).toBe(second);
  // A click there opens that page, and the picked tab keeps its width.
  await page.mouse.click(before.x, before.y);
  await waitFor(
    page,
    (sel) => document.querySelector(sel)?.getAttribute('aria-selected') === 'true',
    tab,
  );
  expect(await boxOf(tab)).toEqual(before);
  // Off the tabs, the first page shows its new name.
  await page.mouse.move(before.x, before.y + 200, { steps: 6 });
  await waitFor(
    page,
    (id) =>
      document.querySelector(`[data-page-tab="${id}"]`)?.textContent === 'Rossio square at night',
    fresh,
  );
});

test('on a phone the notebook fits the width, its tabs scrolling', async () => {
  await page.setViewport({ width: 390, height: 844 });
  await pause(500);
  await page.$eval(BLOCK, (el) => el.scrollIntoView({ block: 'start' }));
  const fit = await page.$eval(BLOCK, (el) => {
    const box = el.getBoundingClientRect();
    return { left: box.left, right: box.right, page: document.documentElement.scrollWidth };
  });
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(390);
  expect(fit.page).toBeLessThanOrEqual(390);
  await shot('notebook-390');
  await page.setViewport({ width: 1440, height: 1000 });
});

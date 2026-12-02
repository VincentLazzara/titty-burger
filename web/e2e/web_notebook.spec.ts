// e2e:web_notebook (WP-10.25, R-29 to R-33, ADR-0017): a quick note opens as a notebook; a heading
// and a to-do typed with Markdown shortcuts, a pasted picture and a drawn sketch are kept after a
// reload, Expand fills the window and Escape brings the overlay back, and the item's `body_md`,
// as the Mac pulls it, holds the expected Markdown: the note's first lines byte for byte, then
// the new blocks, the sketch's line and the picture's line. The picture is pasted for real: the
// page puts a PNG on the system clipboard and ⌘V (Ctrl+V) pastes it (round 2, 2026-11-29; it was
// a hand-built ClipboardEvent). A note whose first line is a heading opens with that heading as
// its title, with no empty "Untitled" field above it (AU-9).
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  CARD_CONTROLS,
  hover,
  openCard,
  poll,
  press,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-notebook');
  // The page may write the system clipboard without a click first (the test's own write); the
  // paste itself is the browser's, from ⌘V.
  web = await startWeb({
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
    },
  });
  page = await web.open('#/all');
  // Desktop first (F16): the overlay's notebook with its details column, and room for the sketch.
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const EDITOR = '[role="dialog"] [data-notebook="sheet"] [data-notebook-editor]';
const ACCEL = process.platform === 'darwin' ? 'Meta' : 'Control';

/** A real click at (x, y), then waits for the caret to be in the note. */
async function clickIntoNote(p: Page, at: { x: number; y: number }) {
  await p.mouse.move(at.x, at.y, { steps: 4 });
  await p.mouse.click(at.x, at.y);
  await waitFor(p, (sel) => document.activeElement === document.querySelector(sel), EDITOR);
}

/** Puts the caret at the end of the note: a real click after the end of its last line. */
async function caretAtEnd(p: Page) {
  const at = await p.$eval(EDITOR, (el) => {
    // The last line of the last block (a paragraph's lines are one block, with line breaks).
    const range = document.createRange();
    range.selectNodeContents(el.lastElementChild!);
    const lines = range.getClientRects();
    const r = lines[lines.length - 1];
    return { x: el.getBoundingClientRect().right - 8, y: r.top + r.height / 2 };
  });
  await clickIntoNote(p, at);
}

/** The note's text as the Mac pulls it. */
async function onMac(done: (body: string) => boolean): Promise<string> {
  return poll(
    async () => {
      await seeded.account.sync();
      const row = await seeded.account.store.row('items', seeded.ids.note);
      return String(row?.body_md ?? '');
    },
    done,
    40_000,
  );
}

test('a quick note opens as a notebook and keeps its blocks, picture and sketch', async () => {
  await openCard(page, 'Packing list');
  await waitFor(page, (sel) => document.querySelector(sel) !== null, EDITOR);
  await waitFor(
    page,
    () => document.querySelector('[data-overlay-notebook="open"]') !== null,
    undefined,
  );

  // A heading and a to-do with Markdown shortcuts.
  await caretAtEnd(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Shoes');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] boots');
  await waitFor(
    page,
    (sel) =>
      document.querySelector(`${sel} h2`)?.textContent === 'Shoes' &&
      document.querySelector(`${sel} li[data-type="taskItem"]`)?.textContent?.includes('boots') ===
        true,
    EDITOR,
  );

  // A sketch on a line of its own: the slash menu, two strokes, Done.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/sketch');
  await waitFor(page, () => document.querySelector('[role="listbox"]') !== null, undefined);
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('.nb-pad-surface') !== null, undefined);
  const box = await page.evaluate(() => {
    const r = document.querySelector('.nb-pad-surface')!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  for (const [a, b] of [
    [0.2, 0.3],
    [0.5, 0.6],
  ]) {
    await page.mouse.move(box.x + box.w * a, box.y + box.h * a);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++)
      await page.mouse.move(box.x + box.w * (a + ((b - a) * i) / 8), box.y + box.h * b);
    await page.mouse.up();
  }
  await waitFor(
    page,
    () => document.querySelector('.nb-pad-surface')?.getAttribute('data-strokes') === '2',
    undefined,
  );
  await page.click('[data-sketch-done]');
  await waitFor(page, () => document.querySelector('[data-sketch] img') !== null, undefined);

  // A pasted picture, after the sketch: a real click in the note below the sketch, a PNG on the
  // system clipboard and a real ⌘V (Ctrl+V).
  const below = await page.evaluate((sel) => {
    const sketch = document.querySelector('[data-sketch]')!.getBoundingClientRect();
    const note = document.querySelector(sel)!.getBoundingClientRect();
    return {
      x: sketch.left + sketch.width / 2,
      y: Math.min(note.bottom - 6, sketch.bottom + 14),
    };
  }, EDITOR);
  await clickIntoNote(page, below);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ec5b2a';
    ctx.fillRect(0, 0, 48, 32);
    const png = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  });
  await page.keyboard.down(ACCEL);
  await page.keyboard.press('v');
  await page.keyboard.up(ACCEL);
  await waitFor(page, () => document.querySelector('[data-note-image] img') !== null, undefined);

  // Expand fills the window with the sheet; Escape (outside the text) brings the overlay back.
  await page.click('[data-notebook-expand]');
  await waitFor(
    page,
    () => document.querySelector('[data-overlay-notebook="expanded"]') !== null,
    undefined,
  );
  // Out of the text with a real click on the sheet's label (round 2 review: it was a JS blur()).
  await press(page, '[data-overlay-notebook="expanded"] .nb-head-label');
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.querySelector('[data-overlay-notebook="open"]') !== null,
    undefined,
  );

  // The Mac pulls the note: the old lines byte for byte, then the new blocks and references.
  const expected = new RegExp(
    '^socks\\nchargers\\nthe good camera\\n\\n## Shoes\\n\\n- \\[ \\] boots\\n\\n' +
      `!\\[Sketch\\]\\(saver-asset:${UUID} "saver-sketch:${UUID}"\\)\\n\\n` +
      `!\\[Photo\\]\\(saver-asset:${UUID}\\)$`,
  );
  const body = await onMac((b) => expected.test(b));
  expect(body).toMatch(expected);

  // A reload keeps it all. (Escape closes the overlay first, a real key, so the card is there to
  // open again.)
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') === null,
    undefined,
  );
  await page.reload();
  await openCard(page, 'Packing list');
  await waitFor(
    page,
    (sel) => {
      const ed = document.querySelector(sel);
      return (
        ed?.querySelector('h2')?.textContent === 'Shoes' &&
        ed.querySelector('li[data-type="taskItem"]') !== null &&
        ed.querySelector('[data-note-image] img') !== null &&
        ed.querySelector('[data-sketch] img') !== null
      );
    },
    EDITOR,
    40_000,
  );
});

// AU-9 (audit 2026-11-29, round 2): a note whose first line is a heading opened with an empty
// "Untitled" title above that heading. The heading is its title, at 1440 and at 390 px.
test('a note whose first line is a heading opens with that heading as its title (AU-9)', async () => {
  const id = uuid7();
  // A quick note as saveNoteDraft makes one: the item, then its body as its first revision.
  await seeded.account.write('items', id, { type: 'note' });
  await seeded.account.editNote(id, '# Groceries\n\n- eggs\n- milk');
  await seeded.account.sync();
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: width < 600 ? 844 : 1000 });
    // The pointer comes back inside the narrower window first.
    await page.mouse.move(8, 8);
    await page.goto(page.url().replace(/#.*$/, '#/all'));
    await page.reload();
    const sel = `[data-item="${id}"]`;
    await waitFor(page, (s) => document.querySelector(s) !== null, sel, 40_000);
    // A real double-click on the card opens it. Aimed as openCard aims (round 2 review: the test
    // was flaky): at the card once it stops moving, and not on its hover bar, which shows under
    // the pointer a moment after it arrives and covers a small card's centre.
    await hover(page, sel);
    await press(page, { selector: sel, avoid: CARD_CONTROLS }, { count: 2 });
    await waitFor(
      page,
      (s) => document.querySelector(s)?.querySelector('h1')?.textContent === 'Groceries',
      EDITOR,
      20_000,
    );
    const shown = await page.$eval(EDITOR, (el) => ({
      title: document.querySelector('[role="dialog"] [data-notebook-title]') !== null,
      first: [el.firstElementChild?.tagName, el.firstElementChild?.textContent],
      untitled: [...document.querySelectorAll('[role="dialog"] textarea')].some(
        (t) => (t as HTMLTextAreaElement).placeholder === 'Untitled',
      ),
    }));
    expect(shown).toEqual({ title: false, first: ['H1', 'Groceries'], untitled: false });
    if (process.env.LOOK) {
      await new Promise((r) => setTimeout(r, 800));
      await page.screenshot({
        path: `/private/tmp/claude-501/saver-e2e/r2-notes-shots/au9-${width}.png`,
      });
    }
  }
  await page.setViewport({ width: 1280, height: 1000 });
});

// Round 2 review (2026-11-29): a card opens on its first click, so the second click of a
// double-click landed in the note just opened under the pointer. It selected the word there
// ("milk"), and the next key replaced it, saved. The rest of the click that opened the overlay
// now reaches nothing in it.
test('the double-click that opens a note selects nothing in it, and the next key loses nothing', async () => {
  const id = uuid7();
  const body = '# Hardware\n\n- screws\n- hinges\n- wood glue';
  await seeded.account.write('items', id, { type: 'note' });
  await seeded.account.editNote(id, body);
  await seeded.account.sync();
  await page.setViewport({ width: 1440, height: 1000 });
  await page.mouse.move(8, 8);
  await page.goto(page.url().replace(/#.*$/, '#/all'));
  await page.reload();
  const sel = `[data-item="${id}"]`;
  await waitFor(page, (s) => document.querySelector(s) !== null, sel, 40_000);
  // What the overlay hears of the presses (a listener of the page's own, after the app's).
  await page.evaluate(() => {
    const w = window as unknown as { heard: string[] };
    w.heard = [];
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'])
      document.addEventListener(
        type,
        (e) => {
          if ((e.target as Element).closest?.('[role="dialog"]'))
            w.heard.push(`${type}:${(e as MouseEvent).detail}`);
        },
        true,
      );
  });
  await hover(page, sel);
  await press(page, { selector: sel, avoid: CARD_CONTROLS }, { count: 2 });
  await waitFor(
    page,
    (s) => document.querySelector(s)?.querySelector('h1')?.textContent === 'Hardware',
    EDITOR,
    20_000,
  );
  await new Promise((r) => setTimeout(r, 300));
  const after = await page.evaluate(() => ({
    selected: getSelection()?.toString() ?? '',
    heard: (window as unknown as { heard: string[] }).heard,
  }));
  expect(after.selected).toBe('');
  expect(after.heard).toEqual([]);
  // A key now replaces nothing: the note keeps every word, on screen and as the Mac pulls it.
  await page.keyboard.type('X');
  await new Promise((r) => setTimeout(r, 1500));
  const shown = await page.$eval(EDITOR, (el) => el.textContent ?? '');
  expect(shown.replace('X', '')).toBe('Hardwarescrewshingeswood glue');
  await seeded.account.sync();
  const row = await seeded.account.store.row('items', id);
  expect(String(row?.body_md).replace('X', '')).toBe(body);
  await page.keyboard.press('Escape');
  await page.setViewport({ width: 1280, height: 1000 });
});

// e2e:web_harness (round 2 of 2026-11-29): the harness's pointer helpers do what a person does.
// `click()` called el.click() in the page until round 2's review: no pointer moved, so a covered
// button was clicked through its cover, the focus stayed where it was and nothing on the
// pointer's path happened (audit H3). Now `click()` and `press()` are the real thing: the
// pointer travels to the element in steps and presses it, a covered element fails by name, a
// Radix submenu item takes the press after its sub-trigger (a jump straight onto it, as
// Puppeteer's page.click does, closes the submenu first), and `hover()` waits for a card that is
// still sliding into place (web_living_cards' lost hover: the grid slid the card away from a
// pointer that had landed on it mid-slide). `openCard()` is one real click on the card itself.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  aimAt,
  click,
  findCard,
  hover,
  openCard,
  poll,
  press,
  signIn,
  startWeb,
  synced,
  waitFor,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-harness');
  web = await startWeb();
  page = await web.open('#/all');
  await page.setViewport({ width: 1280, height: 900 });
  await signIn(page, seeded.user);
  await synced(page);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

type Probe = { moves: number; path: [number, number][]; events: string[] };

/** A button of the test's own, at a known place over the app, that records the pointer. */
async function probeButton(label: string, at: { x: number; y: number }) {
  await page.evaluate(
    (name, x, y) => {
      document.querySelectorAll('[data-e2e-probe]').forEach((e) => e.remove());
      const b = document.createElement('button');
      b.dataset.e2eProbe = '';
      b.textContent = name;
      Object.assign(b.style, {
        position: 'fixed',
        left: `${x}px`,
        top: `${y}px`,
        width: '120px',
        height: '40px',
        zIndex: '2147483646',
      });
      document.body.append(b);
      const w = window as unknown as { probe: Probe; probing?: boolean };
      w.probe = { moves: 0, path: [], events: [] };
      // One listener for the page, whichever probe it serves: one more a call counted each move
      // twice by the second test and three times by the third (round 2's second review).
      if (!w.probing) {
        w.probing = true;
        document.addEventListener(
          'pointermove',
          (e) => {
            w.probe.moves++;
            w.probe.path.push([e.clientX, e.clientY]);
          },
          { capture: true },
        );
      }
      for (const type of ['pointerdown', 'pointerup', 'click'])
        b.addEventListener(type, (e) =>
          w.probe.events.push(`${type}:${(e as MouseEvent).isTrusted}`),
        );
    },
    label,
    at.x,
    at.y,
  );
}
const probe = () => page.evaluate(() => (window as unknown as { probe: Probe }).probe);

test('press() moves a real pointer to the button in steps, then presses it', async () => {
  await page.mouse.move(40, 40);
  await probeButton('Probe', { x: 700, y: 500 });
  await press(page, { selector: '[data-e2e-probe]', text: 'Probe' });
  const p = await probe();
  // A trusted press on the button, after a path: not one jump, and not el.click().
  expect(p.events).toEqual(['pointerdown:true', 'pointerup:true', 'click:true']);
  expect(p.moves).toBeGreaterThanOrEqual(5);
  const [x, y] = p.path.at(-1)!;
  expect(x).toBeGreaterThan(700);
  expect(x).toBeLessThan(820);
  expect(y).toBeGreaterThan(500);
  expect(y).toBeLessThan(540);
  // The steps lie between where the pointer was and the button.
  for (const [px, py] of p.path) {
    expect(px).toBeGreaterThanOrEqual(39);
    expect(py).toBeGreaterThanOrEqual(39);
  }
});

// Puppeteer's BiDi mouse.click() (so page.click and ElementHandle.click too) moves the pointer
// without recording where, and its stepped move() starts from the last move(): a press after any
// such click first jumped the pointer back to where it was before that click, firing pointerover
// and pointerenter there, and only then stepped (round 2's second review).
test('press() after a page.click elsewhere starts its path where the pointer is', async () => {
  await page.mouse.move(40, 40);
  await probeButton('Target', { x: 300, y: 600 });
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.dataset.e2eProbe = '';
    b.dataset.e2eElsewhere = '';
    b.textContent = 'Elsewhere';
    Object.assign(b.style, {
      position: 'fixed',
      left: '1000px',
      top: '150px',
      width: '120px',
      height: '40px',
      zIndex: '2147483646',
    });
    document.body.append(b);
  });
  await page.click('[data-e2e-elsewhere]');
  await page.evaluate(() => {
    (window as unknown as { probe: Probe }).probe.path = [];
  });
  await press(page, { selector: '[data-e2e-probe]', text: 'Target' });
  const p = await probe();
  expect(p.events).toEqual(['pointerdown:true', 'pointerup:true', 'click:true']);
  // Every step lies between the click (1060, 170) and the target (360, 620): none back at (40, 40).
  const off = p.path.filter(([x, y]) => x < 350 || x > 1070 || y < 160 || y > 630);
  expect(off, JSON.stringify(p.path)).toEqual([]);
  expect(p.path.length).toBeGreaterThanOrEqual(5);
  await page.evaluate(() =>
    document.querySelectorAll('[data-e2e-probe]').forEach((e) => e.remove()),
  );
});

// The first sync's end is "Synced …" in the sidebar, nothing else: "Not synced yet", "Sync
// failed: last synced …" and "Offline: last synced …" matched /Synced/i too (the second review).
test('synced() waits for "Synced …" and not for a line that only mentions it', async () => {
  const blank = await web!.firefox.browser.newPage();
  try {
    const line = (html: string) => blank.setContent(`<nav aria-label="Library">${html}</nav>`);
    for (const text of [
      'Not synced yet',
      'Sync failed: last synced 2 min ago',
      'Offline: last synced 5 min ago',
      'Getting your library',
      'Syncing',
    ]) {
      await line(`<span aria-live="polite">${text}</span>`);
      await expect(synced(blank, 600), text).rejects.toThrow(/timed out/);
      await line(`<button aria-label="${text}"></button>`);
      await expect(synced(blank, 600), `${text} (narrow)`).rejects.toThrow(/timed out/);
    }
    await line('<span aria-live="polite">Synced now</span>');
    await expect(synced(blank, 2000)).resolves.toBeUndefined();
    // The narrow sidebar says it in the sync button's label.
    await line('<button aria-label="Synced 2 min ago"></button>');
    await expect(synced(blank, 2000)).resolves.toBeUndefined();
  } finally {
    await blank.close();
  }
});

test('press() fails by name on a covered button instead of clicking through the cover', async () => {
  await probeButton('Covered', { x: 700, y: 500 });
  await page.evaluate(() => {
    const cover = document.createElement('div');
    cover.dataset.e2eProbe = '';
    cover.className = 'e2e-cover';
    Object.assign(cover.style, {
      position: 'fixed',
      left: '680px',
      top: '480px',
      width: '200px',
      height: '100px',
      zIndex: '2147483647',
      background: 'rgb(0 0 0 / 0.2)',
    });
    document.body.append(cover);
  });
  await expect(press(page, { selector: '[data-e2e-probe]', text: 'Covered' })).rejects.toThrow(
    /covered by .*e2e-cover/,
  );
  expect((await probe()).events).toEqual([]);
  await page.evaluate(() =>
    document.querySelectorAll('[data-e2e-probe]').forEach((e) => e.remove()),
  );
});

test('click() is a real press: the pointer travels, presses, and takes the focus away', async () => {
  await page.mouse.move(40, 40);
  await probeButton('By name', { x: 300, y: 600 });
  // A field of the test's own has the focus, as the editor has it when a toast's Undo is pressed.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.dataset.e2eProbe = '';
    input.setAttribute('aria-label', 'Field');
    Object.assign(input.style, { position: 'fixed', left: '40px', top: '600px', zIndex: '9999' });
    document.body.append(input);
  });
  await press(page, { selector: 'input[data-e2e-probe]', text: 'Field' });
  await waitFor(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'Field',
    undefined,
  );
  await page.evaluate(() => {
    const w = window as unknown as { probe: Probe };
    w.probe = { moves: 0, path: [], events: [] };
    document
      .querySelector('input[data-e2e-probe]')!
      .addEventListener('blur', () => w.probe.events.push('blur'));
  });
  await click(page, 'By name', '[data-e2e-probe]');
  const p = await probe();
  // el.click() gave one untrusted click, no pointerdown, no path, and the field kept the focus.
  expect(p.events).toEqual(['pointerdown:true', 'blur', 'pointerup:true', 'click:true']);
  expect(p.moves).toBeGreaterThanOrEqual(5);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT');
  await page.evaluate(() =>
    document.querySelectorAll('[data-e2e-probe]').forEach((e) => e.remove()),
  );
});

test('click() fails by name on a covered button instead of clicking through the cover', async () => {
  await probeButton('Under', { x: 300, y: 600 });
  await page.evaluate(() => {
    const cover = document.createElement('div');
    cover.dataset.e2eProbe = '';
    cover.className = 'e2e-cover';
    Object.assign(cover.style, {
      position: 'fixed',
      left: '280px',
      top: '580px',
      width: '200px',
      height: '100px',
      zIndex: '2147483647',
    });
    document.body.append(cover);
  });
  await expect(click(page, 'Under', '[data-e2e-probe]')).rejects.toThrow(/covered by .*e2e-cover/);
  expect((await probe()).events).toEqual([]);
  await page.evaluate(() =>
    document.querySelectorAll('[data-e2e-probe]').forEach((e) => e.remove()),
  );
});

// A pointer that jumps from a sub-trigger onto its submenu's item can lose the click. The second
// review tried one case (the chair's card, "Lisbon trip"), where the jump took it: this test, then
// on that case, passed with a jumping pointer too. A probe found a case that loses it (the note's
// card at the grid's right edge, its menu opened leftwards and the submenu rightwards, "Home" the
// submenu's first item, level with the sub-trigger): the jump lost it in 4 runs of 4 and the
// stepped path took it. The test does both, the jump first: if the jump ever takes it, the test
// no longer guards the path, and it says so.
test('a Radix submenu item that a jump loses takes press() after its sub-trigger', async () => {
  const note = seeded.ids.note;
  const inHome = () =>
    stack.select('item_collections', {
      item_id: `eq.${note}`,
      collection_id: `eq.${seeded.ids.home}`,
      deleted_at: 'is.null',
    });
  const added = () => document.body.innerText.includes('Added 1 item to Home');
  /** The note's menu, then its submenu: the pointer rests on the sub-trigger. */
  const openSubmenu = async () => {
    await page.keyboard.press('Escape');
    await findCard(page, 'Packing list');
    await press(page, `[data-item="${note}"]`, { button: 'right' });
    await waitFor(page, () => document.querySelector('[role="menu"]') !== null, undefined);
    await hover(page, { selector: '[role="menuitem"]', text: 'Add to collection' });
    await waitFor(page, () => document.querySelectorAll('[role="menu"]').length === 2, undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  await openSubmenu();
  // The jump, as page.click makes it: one move straight onto the item, and the click.
  const item = await aimAt(page, { selector: '[role="menuitem"]', text: 'Home' });
  await page.mouse.click(item.x, item.y);
  await waitFor(page, () => document.querySelector('[role="menu"]') === null, undefined);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(
    { toast: await page.evaluate(added), rows: (await inHome()).length },
    'a jump onto the item lost the click here; if it takes it now, find a case that loses it',
  ).toEqual({ toast: false, rows: 0 });
  // The same with the pointer travelling from the sub-trigger to the item, as a hand does.
  await openSubmenu();
  await press(page, { selector: '[role="menuitem"]', text: 'Home' });
  await waitFor(page, added, undefined);
  expect(await poll(inHome, (rows) => rows.length === 1)).toHaveLength(1);
});

// Round 2's review made click() a real press, and web_read_later's "Mark as read" from a card's
// menu then failed 1 run in 5: the press landed on the toast stack (z-70), which sat over the open
// menu (z-50). A person who marks one card read and picks the next card's item from its menu, where
// the last toast still shows, hits the toast and the menu closes. el.click() clicked through it.
test('a menu opens above the toasts: its item under a toast takes the press', async () => {
  const lamp = `[data-item="${seeded.ids.lamp}"]`;
  await page.keyboard.press('Escape');
  // At phone height a menu opened low on a card is pushed up into the toasts' band. The pointer
  // goes to the corner first: the window shrinks around it, and a path from outside it is refused.
  await page.mouse.move(5, 5, { steps: 4 });
  // Only this test's toast: the test before left one up for 8 s.
  await waitFor(
    page,
    () => document.querySelector('.toast-stack [role="status"]') === null,
    undefined,
    15_000,
  );
  await page.setViewport({ width: 390, height: 560 });
  try {
    await findCard(page, 'Brass reading lamp');
    await press(page, lamp, { button: 'right' });
    await hover(page, { selector: '[role="menuitem"]', text: 'Add to collection' });
    await waitFor(page, () => document.querySelectorAll('[role="menu"]').length === 2, undefined);
    await press(page, { selector: '[role="menuitem"]', text: 'Lisbon trip' });
    await waitFor(
      page,
      () => document.querySelector('.toast-stack [data-toast-action]') !== null,
      undefined,
    );
    // The toast's Undo is up for 8 s: the same card's menu again, from as low on the card as the
    // toast leaves it (the menu, too tall to open below that, is pushed up over the toast).
    const at = await page.evaluate((s) => {
      const c = document.querySelector(s)!.getBoundingClientRect();
      const t = document.querySelector('.toast-stack [role="status"]')!.getBoundingClientRect();
      return { x: 0.5, y: (Math.min(c.bottom - 4, t.top - 12) - c.top) / c.height };
    }, lamp);
    expect(at.y).toBeGreaterThan(0);
    await press(page, { selector: lamp, at }, { button: 'right' });
    await waitFor(page, () => document.querySelector('[role="menu"]') !== null, undefined);
    const under = await page.evaluate(() => {
      const t = document.querySelector('.toast-stack [role="status"]')!.getBoundingClientRect();
      const item = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')]
        .map((e) => ({ e, r: e.getBoundingClientRect() }))
        .find(({ r }) => {
          const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
          return x > t.left && x < t.right && y > t.top && y < t.bottom;
        });
      return item?.e.textContent?.trim() ?? null;
    });
    expect(under, 'a menu item in the band the toast covers').not.toBeNull();
    // The browser's own hit test at the item's centre (`at`: no other point of the item is
    // tried, so a toast over the centre alone fails too): the item, not the toast over it.
    await expect(
      aimAt(page, { selector: '[role="menuitem"]', text: under!, at: { x: 0.5, y: 0.5 } }, 2000),
    ).resolves.toBeDefined();
  } finally {
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 1280, height: 900 });
  }
});

// The same layer order for the Display panel, a popover a person opens from the pill at the
// window's foot: its own CSS kept it at z-index 50, under the toasts (55), so an Undo toast up
// when the panel opened covered its lower tiles and took their presses (round 2's second review).
test('the Display panel opens above the toasts: where they overlap, the panel takes the press', async () => {
  const curtain = `[data-item="${seeded.ids.product}"]`;
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5, { steps: 4 });
  await waitFor(
    page,
    () => document.querySelector('.toast-stack [role="status"]') === null,
    undefined,
    15_000,
  );
  try {
    await findCard(page, 'Linen curtain, oat');
    await press(page, curtain, { button: 'right' });
    await hover(page, { selector: '[role="menuitem"]', text: 'Add to collection' });
    await waitFor(page, () => document.querySelectorAll('[role="menu"]').length === 2, undefined);
    await press(page, { selector: '[role="menuitem"]', text: 'Home' });
    await waitFor(
      page,
      () => document.querySelector('.toast-stack [data-toast-action]') !== null,
      undefined,
    );
    // The right click selected the card, and the Display pill steps aside for the selection bar:
    // Escape lets the card go, and the pill comes back.
    await page.keyboard.press('Escape');
    await waitFor(page, () => document.querySelector('.batch-bar') === null, undefined, 5000);
    await press(page, { selector: '[data-display-bar] button', text: 'Layout' });
    await waitFor(
      page,
      () => document.querySelector('[data-display-panel-root]') !== null,
      undefined,
    );
    // Where the toast and the panel overlap, once the panel has risen into place.
    await aimAt(page, { selector: '[data-display-panel-root]' });
    const hit = await page.evaluate(() => {
      const t = document.querySelector('.toast-stack [role="status"]')!.getBoundingClientRect();
      const p = document.querySelector('[data-display-panel-root]')!.getBoundingClientRect();
      const [l, r] = [Math.max(t.left, p.left), Math.min(t.right, p.right)];
      const [top, b] = [Math.max(t.top, p.top), Math.min(t.bottom, p.bottom)];
      if (l >= r || top >= b) return null;
      const el = document.elementFromPoint((l + r) / 2, (top + b) / 2);
      return el?.closest('[data-display-panel-root]') ? 'panel' : (el?.className ?? 'nothing');
    });
    expect(hit, 'the panel and the toast overlap').not.toBeNull();
    expect(hit).toBe('panel');
  } finally {
    await page.keyboard.press('Escape');
  }
});

test('hover() waits for a card that is still sliding to its new place', async () => {
  const lamp = `[data-item="${seeded.ids.lamp}"]`;
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await findCard(page, 'Brass reading lamp');
  // A narrower window re-lays the grid: every card slides to its new place for 360 ms.
  const before = await page.$eval(lamp, (e) => e.getBoundingClientRect().left);
  await page.setViewport({ width: 900, height: 900 });
  await hover(page, lamp);
  const after = await page.$eval(lamp, (e) => e.getBoundingClientRect().left);
  expect(after).not.toBe(before);
  // The pointer rests on the card where it landed, and the card lifts under it.
  await waitFor(
    page,
    (s) => {
      const frame = document.querySelector<HTMLElement>(`${s} .card-frame`);
      const t = frame ? getComputedStyle(frame).transform : 'none';
      return (
        document.querySelector(s)!.matches(':hover') &&
        t !== 'none' &&
        new DOMMatrixReadOnly(t).m42 < -2
      );
    },
    lamp,
    5000,
  );
  await page.setViewport({ width: 1280, height: 900 });
});

/** Opens the card with openCard() and says which trusted clicks reached it. */
async function openTrusted(title: string) {
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') === null,
    undefined,
  );
  await page.mouse.move(2, 2, { steps: 3 });
  await page.evaluate(() => {
    const w = window as unknown as { clicks: string[]; listening?: boolean };
    w.clicks = [];
    if (w.listening) return;
    w.listening = true;
    document.addEventListener(
      'click',
      (e) =>
        w.clicks.push(
          `${e.isTrusted}:${(e.target as Element).closest('[data-card-bar]') ? 'bar' : 'card'}`,
        ),
      { capture: true },
    );
  });
  await openCard(page, title);
  return page.evaluate(() => (window as unknown as { clicks: string[] }).clicks);
}

test('openCard() opens the overlay with one real click on the card', async () => {
  expect(await openTrusted('Bent plywood chair')).toEqual(['true:card']);
});

test('openCard() clicks a small card beside its hover bar, which covers its centre', async () => {
  // The article's card is short: once the pointer is on it, its bar sits over the centre, and a
  // click there flips the card or lands between the bar's buttons (round 2's probe).
  expect(await openTrusted('How to light a small room')).toEqual(['true:card']);
  await page.keyboard.press('Escape');
});

// e2e:hud_note_focus_trap (WP-10.11, ADR-0013 §1; user 2026-11-07): on a page with a modal image
// viewer that traps focus and swallows keys, as Amazon's product image viewer does, "Add to image
// board" then Add note in the HUD reaches the server. The viewer is page script added to the
// cross-origin fixture page: one built from a <div> with document-level focus and key traps, and
// one in a modal <dialog>, where the rest of the page is inert and the HUD mounts in the dialog.
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import {
  addToImageBoard,
  answerPrompt,
  clickHud,
  extensionLog,
  poll,
  settledHud,
  signIn,
} from './acquire_helpers';
import { ACQUIRE_PREFS, startAcquireServer, type AcquireServer } from './fixtures/acquire_server';
import { startHarness, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: AcquireServer;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('hud-trap');
  server = await startAcquireServer();
  harness = await startHarness({ prefs: ACQUIRE_PREFS });
  const options = await signIn(harness, user.email, user.password);
  await options.close();
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) console.log(await extensionLog(harness));
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const pageUrl = () => server.url('page.test', '/page/cross.html');

/**
 * Moves #target into an image viewer that holds the page: keys anywhere go to the gallery (and are
 * swallowed), and focus that lands outside the viewer is pulled back to its close button, both by
 * document capture listeners and by a focusout guard on the viewer. Keys the page saw are logged.
 */
async function openDivViewer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const viewer = document.createElement('div');
    viewer.id = 'viewer';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');
    viewer.style.cssText =
      'position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.85);display:grid;place-items:center';
    const close = document.createElement('button');
    close.id = 'viewer-close';
    close.textContent = 'Close';
    close.style.cssText = 'position:absolute;top:8px;left:8px';
    viewer.append(close, document.getElementById('target')!);
    document.body.append(viewer);
    const seen: string[] = [];
    (window as unknown as { seenKeys: string[] }).seenKeys = seen;
    const inside = (node: EventTarget | null) => node instanceof Node && viewer.contains(node);
    for (const type of ['keydown', 'keypress', 'keyup']) {
      document.addEventListener(
        type,
        (e) => {
          seen.push(`${type}:${(e as KeyboardEvent).key}`);
          e.preventDefault();
          e.stopPropagation();
        },
        true,
      );
    }
    document.addEventListener(
      'focusin',
      (e) => {
        if (!inside(e.target)) close.focus();
      },
      true,
    );
    viewer.addEventListener('focusout', (e) => {
      if (!inside(e.relatedTarget)) setTimeout(() => close.focus(), 0);
    });
    close.focus();
  });
}

/** Moves #target into a <dialog> opened with showModal(); the rest of the page is inert. */
async function openDialogViewer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'viewer';
    const close = document.createElement('button');
    close.id = 'viewer-close';
    close.textContent = 'Close';
    dialog.append(close, document.getElementById('target')!);
    document.body.append(dialog);
    const seen: string[] = [];
    (window as unknown as { seenKeys: string[] }).seenKeys = seen;
    dialog.addEventListener('keydown', (e) => {
      seen.push(`keydown:${e.key}`);
      if (e.key !== 'Escape') e.preventDefault();
    });
    dialog.showModal();
  });
}

const seenKeys = (page: Page) =>
  page.evaluate(() => (window as unknown as { seenKeys: string[] }).seenKeys);

/** Where the HUD host lives: 'viewer' (in the dialog), 'html' or null. */
const hudParent = (page: Page) =>
  page.evaluate(() => {
    const parent = document.getElementById('saver-hud-host')?.parentElement;
    return parent ? (parent.id === 'viewer' ? 'viewer' : parent.localName) : null;
  });

/**
 * "Add to image board" on #target. The image is on another site without CORS headers, as a CDN
 * image is, so the first save asks for its host (route 2); Allow is answered. Later saves have it.
 */
async function saveImage(page: Page): Promise<void> {
  await addToImageBoard(harness, page);
  await answerPrompt(harness.browser, true, 4000);
}

/** Saves #target, adds `note` in the HUD and returns the server item once it holds the note. */
async function saveWithNote(page: Page, note: string): Promise<Row> {
  await saveImage(page);
  const card = await settledHud(page);
  expect(card.phase).toBe('saved');
  await clickHud(page, 'add-note');
  // The note box holds focus although the viewer pulls focus back to itself.
  await new Promise((resolve) => setTimeout(resolve, 200));
  const focused = await page.evaluate(
    () => document.getElementById('saver-hud-host')?.shadowRoot?.activeElement?.localName ?? null,
  );
  expect(focused).toBe('textarea');
  await page.keyboard.type(note);
  await clickHud(page, 'save-note');
  const items = await poll(
    () => stack.select('items', { id: `eq.${card.item}` }) as Promise<Row[]>,
    (rows) => rows[0]?.body_md === note,
  );
  expect(items[0]).toMatchObject({ type: 'image', source_url: pageUrl() });
  return items[0];
}

describe('HUD note on a page that traps focus and keys', () => {
  test('a viewer with document focus and key traps: the note reaches the server', async () => {
    const page = await harness.browser.newPage();
    await page.goto(pageUrl());
    await openDivViewer(page);
    await saveWithNote(page, 'For the hallway');
    // The viewer never saw the keys typed in the note box, and it is still open.
    expect(await seenKeys(page)).toEqual([]);
    expect(await page.$('#viewer')).not.toBeNull();
    expect(await hudParent(page)).toBe('html');
    await page.close();
  });

  test('a viewer in a modal dialog: the card mounts in it and the note reaches the server', async () => {
    const page = await harness.browser.newPage();
    await page.goto(pageUrl());
    await openDialogViewer(page);
    await saveImage(page);
    await settledHud(page);
    expect(await hudParent(page)).toBe('viewer');
    await clickHud(page, 'add-note');
    await page.keyboard.type('Measure the frame');
    await clickHud(page, 'save-note');
    const card = await settledHud(page);
    await poll(
      () => stack.select('items', { id: `eq.${card.item}` }) as Promise<Row[]>,
      (rows) => rows[0]?.body_md === 'Measure the frame',
    );
    expect(await seenKeys(page)).toEqual([]);
    // Closing the viewer moves the card back to the page.
    await page.evaluate(() => (document.getElementById('viewer') as HTMLDialogElement).close());
    await poll(
      () => hudParent(page),
      (parent) => parent !== 'viewer',
      5_000,
    );
    await page.close();
  });

  test('an empty note says so and sends nothing', async () => {
    const page = await harness.browser.newPage();
    await page.goto(pageUrl());
    await openDivViewer(page);
    await saveImage(page);
    const card = await settledHud(page);
    await clickHud(page, 'add-note');
    await clickHud(page, 'save-note');
    const message = await page.evaluate(
      () =>
        document.getElementById('saver-hud-host')?.shadowRoot?.querySelector('.panel .small')
          ?.textContent ?? null,
    );
    expect(message).toBe('Type a note first');
    const rows = (await stack.select('items', { id: `eq.${card.item}` })) as Row[];
    expect(rows[0]?.body_md ?? null).toBeNull();
    await page.close();
  });
});

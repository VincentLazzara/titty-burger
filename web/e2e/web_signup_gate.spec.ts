// e2e:web_signup_gate (WP-10.41): the signed-out landing is the Salty Spitoon's door. The bouncer
// types "Welcome to the Salty Spitoon. How tough are you?" while glaring and talking by turns (one
// picture, cropped by background-position); "balls" + Enter shows the impressed panel, then starts
// Google sign-in; anything else goes to the video. When Supabase Auth's before-user-created hook
// refuses a new account (0034) it redirects back with error_description=not_a_cool_guy, and that
// goes to the video too (simulated here: the local stack keeps the hook off). Any other redirect
// error still shows the sign-in error.
import { loadStack } from '@saver/extension/blob/test-stack';
import type { HTTPRequest, Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { atTheDoor, click, hasText, ORIGIN, startWeb, waitFor, type WebHarness } from './harness';

const LINE = 'Welcome to the Salty Spitoon. How tough are you?';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const SHOTS = process.env.SHOTS;
let web: WebHarness;

beforeAll(async () => {
  web = await startWeb();
});

afterAll(async () => {
  await web?.close();
});

/** The first request the page makes to a URL starting with `prefix` (the page may then leave). */
function requestTo(page: Page, prefix: string): Promise<string> {
  return new Promise((resolve) => {
    const seen = (request: HTTPRequest) => {
      if (!request.url().startsWith(prefix)) return;
      page.off('request', seen);
      resolve(request.url());
    };
    page.on('request', seen);
  });
}

const panel = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>('[data-panel]')!.dataset.panel ?? '');

async function answer(page: Page, text: string): Promise<void> {
  await page.focus('input[aria-label="Your answer"]');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

test('the bouncer types his line, glaring and talking by turns, cropped from one picture', async () => {
  const page = await web.open();
  await atTheDoor(page);
  const panels = new Set<string>();
  const deadline = Date.now() + 15_000;
  let typed = '';
  while (typed !== LINE && Date.now() < deadline) {
    panels.add(await panel(page));
    typed = await page.evaluate(() => document.querySelector('[data-line]')!.textContent ?? '');
  }
  expect(typed).toBe(LINE);
  expect(panels).toEqual(new Set(['glare', 'talk']));
  await waitFor(
    page,
    () => document.querySelector<HTMLElement>('[data-panel]')!.dataset.panel === 'glare',
    undefined,
  );

  const scene = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-panel]')!;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      image: style.backgroundImage,
      size: style.backgroundSize,
      position: style.backgroundPosition,
      covers: box.left <= 0 && box.top <= 0 && box.right >= innerWidth && box.bottom >= innerHeight,
      label: el.getAttribute('aria-label'),
    };
  });
  expect(scene.image).toMatch(/salty-spitoon-bouncer.*\.png/);
  expect(scene.size).toBe('200% 200%');
  // Firefox computes the top-left panel's 0% 0% as 0px 0px.
  expect(scene.position).toMatch(/^0(%|px) 0(%|px)$/);
  expect(scene.covers).toBe(true);
  expect(scene.label).toMatch(/bouncer/i);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/door-desktop.png` });
  await page.setViewport({ width: 390, height: 844 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/door-phone.png` });
  await page.close();
});

test('"balls" gets the impressed panel, then Google sign-in', async () => {
  const page = await web.open();
  await atTheDoor(page);
  const authorize = requestTo(page, `${loadStack().url}/auth/v1/authorize`);
  await answer(page, '  BALLS ');
  expect(await panel(page)).toBe('impressed');
  const position = await page.evaluate(
    () => getComputedStyle(document.querySelector('[data-panel]')!).backgroundPosition,
  );
  expect(position).toBe('100% 100%');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/door-impressed.png` });
  const url = new URL(await authorize);
  expect(url.searchParams.get('provider')).toBe('google');
  expect(url.searchParams.get('redirect_to')).toBe(`${ORIGIN}/`);
  await page.close();
});

test('any other answer goes to the video', async () => {
  const page = await web.open();
  await atTheDoor(page);
  const video = requestTo(page, VIDEO);
  await answer(page, 'pretty tough');
  expect(await video).toBe(VIDEO);
  await page.close();
});

test('an account the signup hook refused goes to the video', async () => {
  const page = await web.firefox.browser.newPage();
  const video = requestTo(page, VIDEO);
  await page.goto(
    `${ORIGIN}/?error=access_denied&error_code=&error_description=not_a_cool_guy` +
      '#error=access_denied&error_code=&error_description=not_a_cool_guy&sb=',
  );
  expect(await video).toBe(VIDEO);
  await page.close();
});

test('any other redirect error still shows the sign-in error', async () => {
  const page = await web.open('?error=server_error&error_description=Something+broke');
  await hasText(page, 'Sign-in did not finish: Something broke');
  expect(await page.evaluate(() => document.querySelector('[data-panel]'))).toBeNull();
  await page.close();
});

test('the local stack keeps a way in for the test account', async () => {
  const page = await web.open();
  await click(page, 'Local test account');
  await hasText(page, 'Everything you saved, in one quiet place.');
  await page.waitForSelector('input[type="email"]');
  await page.close();
});

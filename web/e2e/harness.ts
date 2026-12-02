// Web e2e harness: builds the web library against the local stack (once per run; SKIP_BUILD=1 uses
// the dist/ that is there), serves it with `vite preview` under the same headers as the host
// (dist/_headers, so the CSP applies), and opens it in Firefox over WebDriver BiDi
// (@saver/extension/e2e/firefox). Test code only.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStack } from '@saver/extension/blob/test-stack';
import { launchFirefox, type Firefox } from '@saver/extension/e2e/firefox';
import type { ScenarioUser } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { preview, type PreviewServer } from 'vite';
import { builtHeaders } from './built';
import { E2E_PORT as PORT, FUNCTIONS_URL, ORIGIN } from './ports';

const WEB = fileURLToPath(new URL('..', import.meta.url));
// E2E_PORT and E2E_OUT let runs side by side (parallel fix agents, 2026-11-29) each serve their own
// build on their own port; by default one run builds web/dist and serves it on 5175. Every other
// port of a run derives from E2E_PORT (ports.ts).
const OUT = process.env.E2E_OUT;
export { ORIGIN };

let built = false;

export function buildWeb(): void {
  if (built || process.env.SKIP_BUILD === '1') return;
  const stack = loadStack();
  execFileSync(
    process.execPath,
    [
      `${WEB}node_modules/vite/bin/vite.js`,
      'build',
      '--mode',
      'e2e',
      ...(OUT ? ['--outDir', OUT, '--emptyOutDir'] : []),
    ],
    {
      cwd: WEB,
      // vitest sets NODE_ENV=test; the build must be the production one the host serves.
      env: {
        ...process.env,
        NODE_ENV: 'production',
        SAVER_SUPABASE_URL: stack.url,
        SAVER_SUPABASE_ANON_KEY: stack.anonKey,
        // The cutout function runs on this machine in e2e (cutout_function.ts, WP-10.63).
        SAVER_FUNCTIONS_URL: FUNCTIONS_URL,
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
  built = true;
}

export interface WebHarness {
  firefox: Firefox;
  server: PreviewServer;
  /** A new tab on the web library (same profile, so it shares storage and the tab lock). */
  open(hash?: string): Promise<Page>;
  close(): Promise<void>;
}

/**
 * Why the build in `dir` can't serve this run, or null when it can. A build bakes the functions
 * URL into its code and its CSP, so a build made for another E2E_PORT (SKIP_BUILD=1 over it) would
 * have every cutout call refused: say so by name instead (round 2, 2026-11-29).
 */
export function wrongBuild(dir: string, functionsUrl = FUNCTIONS_URL): string | null {
  const csp = (builtHeaders(dir)['Content-Security-Policy'] ?? '').split(/[\s;]+/);
  const origin = new URL(functionsUrl).origin;
  return csp.includes(origin)
    ? null
    : `the build in ${dir} calls its Edge Functions elsewhere than ${origin} (this run's ` +
        'E2E_PORT): build again without SKIP_BUILD=1, or give E2E_OUT a folder of its own';
}

/** `prefs`: Firefox prefs for this run, as `ui.prefersReducedMotion` (WP-10.13). */
export async function startWeb(
  options: { prefs?: Record<string, unknown> } = {},
): Promise<WebHarness> {
  buildWeb();
  const wrong = wrongBuild(OUT ?? join(WEB, 'dist'));
  if (wrong) throw new Error(wrong);
  const stack = loadStack();
  // The config computes headers from these; the built dist/_headers wins anyway (with E2E_OUT,
  // that build's own _headers).
  process.env.SAVER_SUPABASE_URL = stack.url;
  process.env.SAVER_SUPABASE_ANON_KEY = stack.anonKey;
  process.env.SAVER_FUNCTIONS_URL = FUNCTIONS_URL;
  const server = await preview({
    root: WEB,
    mode: 'e2e',
    logLevel: 'error',
    preview: {
      port: PORT,
      strictPort: true,
      host: 'localhost',
      ...(OUT ? { headers: builtHeaders(OUT) } : {}),
    },
    ...(OUT ? { build: { outDir: OUT } } : {}),
  });
  const firefox = await launchFirefox(options.prefs ? { extraPrefsFirefox: options.prefs } : {});
  return {
    firefox,
    server,
    async open(hash = '') {
      const page = await firefox.browser.newPage();
      // From its first click on, a stepped move starts where the pointer is (moveTo).
      trackPointer(page);
      await page.goto(`${ORIGIN}/${hash}`);
      return page;
    },
    async close() {
      await firefox.close();
      await server.close();
    },
  };
}

/** Polls `predicate` in the page until it returns true; survives navigations. */
export async function waitFor<A>(
  page: Page,
  predicate: (arg: A) => boolean,
  arg: A,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(predicate as (arg: unknown) => boolean, arg)) return;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `timed out waiting for ${predicate.toString()}${last ? `: ${String(last)}` : ''}`,
  );
}

export const hasText = (page: Page, text: string, timeoutMs?: number) =>
  waitFor(page, (s) => document.body.innerText.includes(s), text, timeoutMs);

/**
 * Waits until the first sync of a new browser is over: the sidebar's footer says Synced. Before
 * that, rows still arrive (an item's assets after the item), the grid slides its cards to new
 * places, and a card under a still pointer slides away from it (round 2, 2026-11-29: the cause
 * of `web_living_cards`' lost hover).
 *
 * The sync line (SyncStatus.tsx) must start with "Synced" (sync.last): /Synced/i anywhere in the
 * sidebar also took "Not synced yet", "Sync failed: last synced …" and "Offline: last synced …"
 * (round 2's second review). The wide sidebar shows the line as text, the narrow one as its sync
 * button's label.
 */
export async function synced(page: Page, timeoutMs = 120_000): Promise<void> {
  await waitFor(
    page,
    () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          'nav [aria-live="polite"], nav button[aria-label]',
        ),
      ].some((e) =>
        /^Synced\b/.test(
          (e.hasAttribute('aria-live') ? e.textContent : e.getAttribute('aria-label'))?.trim() ??
            '',
        ),
      ),
    undefined,
    timeoutMs,
  );
}

/** What a pointer gesture aims at: elements matching `selector`, with `text` as text or label. */
export interface Aim {
  selector: string;
  /** The element's trimmed text or its aria-label (any element of `selector` when undefined). */
  text?: string;
  /** A point in the element's box, as fractions of its size (its centre by default). */
  at?: { x: number; y: number };
  /**
   * Parts of the element a person would not press for this gesture (a card's hover bar, which
   * shows under the pointer as it arrives, covers a small card's centre): a point on one of them
   * doesn't count, and more of the box is tried.
   */
  avoid?: string;
}

/**
 * Where a person would put the pointer on `aim`: the first element that takes the pointer, once
 * it has stopped moving (the same box for three frames and no finite animation on it or an
 * ancestor). The point is checked with elementFromPoint, so a covered element fails by name
 * instead of being clicked through what covers it.
 */
export async function aimAt(page: Page, aim: Aim, timeoutMs = 15_000) {
  const found = await page.evaluate(
    async (sel, text, at, avoid, ms) => {
      const matches = (e: HTMLElement) => {
        if (
          text !== null &&
          e.textContent?.trim() !== text &&
          e.getAttribute('aria-label') !== text
        )
          return false;
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return (
          s.pointerEvents !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0
        );
      };
      const animating = (el: Element) => {
        for (let a: Element | null = el; a; a = a.parentElement)
          for (const anim of a.getAnimations()) {
            if (anim.playState !== 'running') continue;
            const end = anim.effect?.getComputedTiming().endTime;
            if (typeof end === 'number' && Number.isFinite(end)) return true;
          }
        return false;
      };
      const name = (e: Element | null) =>
        e
          ? `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.className).slice(0, 60)}`
          : 'nothing';
      const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
      const deadline = performance.now() + ms;
      let scrolled: Element | null = null;
      let last = '';
      let still = 0;
      let why = `no ${sel}${text !== null ? ` with "${text}"` : ''} takes the pointer`;
      for (;;) {
        const el = [...document.querySelectorAll<HTMLElement>(sel)].find(matches);
        if (el) {
          if (scrolled !== el) {
            el.scrollIntoView({ block: 'center', inline: 'nearest' });
            scrolled = el;
          }
          const r = el.getBoundingClientRect();
          const box = [r.left, r.top, r.width, r.height].map((n) => Math.round(n)).join();
          still = box === last && !animating(el) ? still + 1 : 0;
          last = box;
          why = `${name(el)} is still moving`;
          if (still >= 3) {
            const grid = [0.5, 0.3, 0.7, 0.15, 0.85];
            const points = at
              ? [[at.x, at.y]]
              : avoid
                ? grid.flatMap((fy) => grid.map((fx) => [fx, fy]))
                : [
                    [0.5, 0.5],
                    [0.3, 0.5],
                    [0.7, 0.5],
                    [0.5, 0.3],
                    [0.5, 0.7],
                  ];
            for (const [fx, fy] of points) {
              const x = r.left + r.width * fx;
              const y = r.top + r.height * fy;
              const hit = document.elementFromPoint(x, y);
              const part = avoid ? hit?.closest(avoid) : null;
              if (hit && (hit === el || el.contains(hit)) && !(part && el.contains(part)))
                return { x, y };
            }
            const [fx, fy] = points[0];
            why = `${name(el)} is covered by ${name(document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy))}`;
          }
        }
        if (performance.now() > deadline) return { error: why };
        await frame();
      }
    },
    aim.selector,
    aim.text ?? null,
    aim.at ?? null,
    aim.avoid ?? null,
    timeoutMs,
  );
  if ('error' in found) throw new Error(`can't point at it: ${found.error}`);
  return found;
}

/**
 * Moves the pointer to (x, y) along a hand's path, in steps from where it is: a jump from one
 * place to another skips the moves in between, so a Radix submenu closes before its item takes
 * the click, and hover intent never sees the pointer travel (round 2, 2026-11-29).
 */
export async function moveTo(page: Page, x: number, y: number, steps = 10): Promise<void> {
  trackPointer(page);
  const at = pointerAt.get(page.mouse);
  // After a click, Puppeteer's point is where the pointer was before it: put it where it is (a
  // move onto the pointer's own place), so the path starts there.
  if (at?.clicked) await page.mouse.move(at.x, at.y);
  await page.mouse.move(x, y, { steps });
}

/**
 * Where each Puppeteer mouse left the pointer, and whether a click put it there. Puppeteer's BiDi
 * mouse.move() starts its steps from the last move() (#lastMovePoint), and mouse.click() (so
 * page.click() and ElementHandle.click() too) moves the pointer without setting it: a stepped
 * move after any click first jumped back to where the pointer had been, firing pointerover and
 * pointerenter there (round 2's second review; puppeteer-core 25.12 bidi/Input.js).
 */
const pointerAt = new WeakMap<object, { x: number; y: number; clicked: boolean }>();
const watched = new WeakSet<object>();

/** Records every move and click of the page's mouse (its class's, so every page's), once. */
function trackPointer(page: Page): void {
  type Point = (this: object, x: number, y: number, options?: unknown) => Promise<void>;
  const proto = Object.getPrototypeOf(page.mouse) as Record<string, Point>;
  if (watched.has(proto)) return;
  watched.add(proto);
  for (const name of ['move', 'click'] as const) {
    const original = proto[name];
    proto[name] = async function (this: object, x, y, options) {
      await original.call(this, x, y, options);
      pointerAt.set(this, { x: Math.round(x), y: Math.round(y), clicked: name === 'click' });
    };
  }
  const reset = proto.reset as unknown as (this: object) => Promise<void>;
  (proto as unknown as { reset: typeof reset }).reset = async function (this: object) {
    await reset.call(this);
    pointerAt.delete(this);
  };
}

/** Moves the pointer onto `aim` in steps, as a person does, and leaves it there. */
export async function hover(page: Page, aim: Aim | string): Promise<{ x: number; y: number }> {
  const at = await aimAt(page, typeof aim === 'string' ? { selector: aim } : aim);
  await moveTo(page, at.x, at.y);
  return at;
}

export interface PressOptions {
  button?: 'left' | 'right' | 'middle';
  /** 2 for a double click. */
  count?: number;
}

/**
 * A real click on `aim`: the pointer travels to it in steps, then the button goes down and up
 * (with `count`, a double click). Modifier keys are the caller's (keyboard.down before).
 */
export async function press(page: Page, aim: Aim | string, options: PressOptions = {}) {
  const at = await hover(page, aim);
  await page.mouse.click(at.x, at.y, { button: options.button ?? 'left', count: options.count });
  return at;
}

/** Resolves once the page has drawn a frame since now. */
export const nextFrame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

/**
 * A real drag: the button goes down at `from`, the pointer moves to `to` in `steps`, one move a
 * frame, and the button comes up. One move a frame because the browser hands a person's moves
 * over once a frame, and Excalidraw keeps only the first move of a frame: two moves in one frame
 * end a marquee a step short (round 2, 2026-11-29, e2e:web_board_tools).
 */
export async function pointerDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 12,
): Promise<void> {
  await moveTo(page, from.x, from.y);
  await page.mouse.down();
  try {
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * i) / steps,
        from.y + ((to.y - from.y) * i) / steps,
      );
      await nextFrame(page);
    }
  } finally {
    await page.mouse.up();
  }
}

/** The platform's command key (⌘ on macOS). */
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/** A key with ⌘ (Control elsewhere) held, as a person presses it. */
export async function chord(page: Page, key: string): Promise<void> {
  await page.keyboard.down(MOD);
  await page.keyboard.press(key as never);
  await page.keyboard.up(MOD);
}

/** Firefox prefs that let a test set the system clipboard for a real ⌘V (web_page_text). */
export const CLIPBOARD_PREFS = {
  'dom.events.testing.asyncClipboard': true,
  'dom.events.asyncClipboard.clipboardItem': true,
};

/**
 * A real paste: `text` (and `html`) on the system clipboard, then ⌘V into what has the focus.
 * Needs CLIPBOARD_PREFS on the browser (startWeb's prefs).
 */
export async function realPaste(page: Page, text: string, html?: string): Promise<void> {
  await page.evaluate(
    async (t, h) => {
      const parts: Record<string, Blob> = { 'text/plain': new Blob([t], { type: 'text/plain' }) };
      if (h) parts['text/html'] = new Blob([h], { type: 'text/html' });
      await navigator.clipboard.write([new ClipboardItem(parts)]);
    },
    text,
    html ?? '',
  );
  await chord(page, 'v');
}

/**
 * Clicks, as a person does, the first element matching `selector` whose text or label is `text`
 * among those a user could click (a card's hidden hover bar, WP-10.13, has the overlay's labels
 * but no pointer): press() on it, so the pointer travels there in steps, a covered element fails
 * by name, and the button goes down and up where the pointer is, which moves the focus.
 *
 * It called el.click() in the page until round 2's review: no pointerdown, no pointer path and no
 * focus change, so a covered button was clicked through its cover, a menu that needs the
 * pointer's path still "worked" (audit H3), and a spec that pressed a toast's Undo passed without
 * the fix it was for (docs/quality/2026-11-29/round2-harness.md, "Review fixes").
 */
export async function click(page: Page, text: string, selector = 'button, a'): Promise<void> {
  await waitFor(
    page,
    ([s, sel]) =>
      [...document.querySelectorAll<HTMLElement>(sel)].some(
        (e) =>
          (e.textContent?.trim() === s || e.getAttribute('aria-label') === s) &&
          getComputedStyle(e).pointerEvents !== 'none',
      ),
    [text, selector] as const,
  );
  await press(page, { selector, text });
}

/** What a person doesn't press to open a card: its hover bar and the controls on it. */
export const CARD_CONTROLS =
  '[data-card-bar], button, a, input, textarea, select, [role="button"], [role="checkbox"]';

/** The grid's card for an item, by its title (cards are labelled by title; image cards show no text). */
export const card = (title: string) =>
  `[data-item][aria-label="${title.replaceAll('"', '\\"')}"], [data-item] [aria-label="${title.replaceAll('"', '\\"')}"]`;

/** Scrolls the virtualized grid until the card is rendered. */
export async function findCard(page: Page, title: string): Promise<void> {
  await reveal(page, card(title), title);
}

/** Scrolls the virtualized grid until the item's card is rendered; its selector. */
export async function findItem(page: Page, id: string): Promise<string> {
  const sel = `[role="listbox"] [data-item="${id}"]`;
  await reveal(page, sel, id);
  return sel;
}

async function reveal(page: Page, sel: string, name: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = await page.evaluate((s) => {
      const scroller = document
        .querySelector('[role="listbox"]')
        ?.closest<HTMLElement>('.overflow-y-auto');
      if (document.querySelector(s)) return 'found';
      if (!scroller) return 'loading';
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      scroller.scrollTop = atEnd ? 0 : scroller.scrollTop + scroller.clientHeight * 0.8;
      return 'scrolled';
    }, sel);
    if (state === 'found') return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`no card for ${name}`);
}

/**
 * Opens an item's overlay from its card in the grid, as a person does: the pointer on the card,
 * then one real click on the card itself, not on its hover bar (which shows under the pointer and
 * covers a small card's centre). It dispatched a synthetic dblclick until round 2. A real double
 * click is not used: the first click already opens the overlay, and the second can land on it.
 */
export async function openCard(page: Page, title: string): Promise<void> {
  await findCard(page, title);
  const sel = await page.evaluate((s) => {
    const el = document.querySelector(s)!.closest('[data-item]')!;
    return `[data-item="${el.getAttribute('data-item')}"]`;
  }, card(title));
  await hover(page, sel);
  await press(page, { selector: sel, avoid: CARD_CONTROLS });
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') !== null,
    undefined,
  );
}

/** Opens the account menu with a real click (Radix opens it on pointerdown) and picks `item`. */
export async function accountMenu(page: Page, item: string): Promise<void> {
  await waitFor(
    page,
    () => document.querySelector('button[aria-label="Account"]') !== null,
    undefined,
  );
  await press(page, 'button[aria-label="Account"]');
  await click(page, item, '[role="menuitem"]');
}

/** Signs in with the local stack's email and password form and waits for the library. */
/** The Salty Spitoon's door (WP-10.41), the signed-out landing: its local-stack way in. */
export const LOCAL_SIGN_IN = 'Local test account';

/** Waits for the signed-out landing: the Salty Spitoon's door. */
export const atTheDoor = (page: Page, timeoutMs?: number) =>
  waitFor(
    page,
    (label) =>
      [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === label),
    LOCAL_SIGN_IN,
    timeoutMs,
  );

/** Signs in with the test account: from the door, through its local-stack button. */
export async function signIn(page: Page, user: ScenarioUser): Promise<void> {
  await waitFor(
    page,
    (label) =>
      document.querySelector('input[type="email"]') !== null ||
      [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === label),
    LOCAL_SIGN_IN,
  );
  if (!(await page.$('input[type="email"]'))) await click(page, LOCAL_SIGN_IN);
  await page.waitForSelector('input[type="email"]');
  // Into each field with a real press, as a person does (page.type() put the focus there with
  // el.focus() first: round 2's second review, the gesture rule's page.type()).
  await press(page, 'input[type="email"]');
  await page.keyboard.type(user.email);
  await press(page, 'input[type="password"]');
  await page.keyboard.type(user.password);
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('nav[aria-label]') !== null, undefined, 30_000);
}

export async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read();
  }
  return value;
}

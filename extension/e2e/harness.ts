// e2e harness: builds the dev extension (local stack, password sign-in), starts the fixture
// server, launches Firefox over WebDriver BiDi (firefox.ts) and installs the extension as a
// temporary add-on.
// The extension's internal UUID is fixed with the pref extensions.webextensions.uuids, so tests
// can open moz-extension:// pages.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'puppeteer-core';
import { loadStack } from '../src/blob/test-stack';
import { launchFirefox, type Firefox } from './firefox';
import { startFixtureServer, type FixtureServer } from './fixtures/server';

const EXTENSION = fileURLToPath(new URL('..', import.meta.url));
/** SAVER_E2E_DIST: a copy of a build, so a parallel `vite build` cannot change it during a run. */
export const DIST = process.env.SAVER_E2E_DIST || `${EXTENSION}dist`;

let built = false;

/** `vite build` (dev mode) once per test run; SKIP_BUILD=1 uses the dist/ that is there. The
 * build's default server is the stack the tests use, also when `.env.local` names another one. */
export function buildExtension(): void {
  if (built || process.env.SKIP_BUILD === '1') return;
  const stack = loadStack();
  execFileSync(process.execPath, [`${EXTENSION}node_modules/vite/bin/vite.js`, 'build'], {
    cwd: EXTENSION,
    env: { ...process.env, SAVER_SUPABASE_URL: stack.url, SAVER_SUPABASE_ANON_KEY: stack.anonKey },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  built = true;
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

export interface HarnessOptions {
  /** Extra Firefox prefs (for example network.dns.localDomains for fixture host names). */
  prefs?: Record<string, unknown>;
}

export interface RestartOptions {
  /** End Firefox with SIGKILL (a crash) instead of closing it. */
  kill?: boolean;
  /** Runs after Firefox started again and before the extension is installed again. */
  beforeInstall?: (browser: Browser) => Promise<void>;
}

export interface Harness {
  /** The current browser; restart() replaces it. */
  readonly browser: Browser;
  fixtures: FixtureServer;
  /** browser_specific_settings.gecko.id of the build. */
  extensionId: string;
  /** The moz-extension:// host of the installed extension. */
  extensionUuid: string;
  extensionUrl(path: string): string;
  fixtureUrl(path: string): string;
  /** Opens an extension page in a new tab and waits for it to load. */
  openExtensionPage(path: string): Promise<Page>;
  /**
   * Ends Firefox and starts it again on the same profile, then installs the extension again with
   * the same id and internal UUID. The extension's storage (IndexedDB, storage.local) stays.
   */
  restart(options?: RestartOptions): Promise<void>;
  close(): Promise<void>;
}

// A temporary add-on is uninstalled when Firefox exits; these keep its storage and UUID.
const KEEP_STORAGE_PREFS = {
  'extensions.webextensions.keepStorageOnUninstall': true,
  'extensions.webextensions.keepUuidOnUninstall': true,
};

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  buildExtension();
  const manifest = JSON.parse(readFileSync(`${DIST}/manifest.json`, 'utf8')) as {
    browser_specific_settings: { gecko: { id: string } };
  };
  const extensionId = manifest.browser_specific_settings.gecko.id;
  const extensionUuid = randomUUID();
  const fixtures = await startFixtureServer();
  const profile = mkdtempSync(join(tmpdir(), 'saver-firefox-'));
  const removeProfile = () => rmSync(profile, { recursive: true, force: true });
  const launchOptions = {
    systemAccess: true,
    profile,
    extraPrefsFirefox: {
      ...KEEP_STORAGE_PREFS,
      ...options.prefs,
      'extensions.webextensions.uuids': JSON.stringify({ [extensionId]: extensionUuid }),
    },
  };
  let firefox: Firefox;
  try {
    firefox = await launchFirefox(launchOptions);
  } catch (error) {
    await fixtures.close();
    removeProfile();
    throw error;
  }
  try {
    await firefox.browser.installExtension(DIST);
  } catch (error) {
    await firefox.close();
    await fixtures.close();
    removeProfile();
    throw error;
  }
  const extensionUrl = (path: string) => `moz-extension://${extensionUuid}/${path}`;
  return {
    get browser() {
      return firefox.browser;
    },
    fixtures,
    extensionId,
    extensionUuid,
    extensionUrl,
    fixtureUrl: (path) => `${fixtures.url}/${path.replace(/^\//, '')}`,
    async openExtensionPage(path) {
      const page = await firefox.browser.newPage();
      const url = extensionUrl(path);
      // Firefox loads extension pages in another process and Puppeteer gets no load event for
      // them, so the harness starts the navigation and polls the document instead.
      void page.goto(url, { timeout: 60_000 }).catch(() => undefined);
      await waitFor(
        page,
        (target) => location.href === target && document.readyState === 'complete',
        url,
      );
      // onInstalled opens the options page. When this tab shows it already, Firefox loads it
      // again about 50 ms later (seen 2 runs in 8), so wait until one document stays.
      let origin = -1;
      for (let same = 0, tries = 0; same < 3; tries++) {
        if (tries > 100) throw new Error(`${url} kept loading again`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        const now = await page
          .evaluate(() => (document.readyState === 'complete' ? performance.timeOrigin : -1))
          .catch(() => -1);
        same = now !== -1 && now === origin ? same + 1 : 0;
        origin = now;
      }
      return page;
    },
    async restart(restart: RestartOptions = {}) {
      if (restart.kill) await firefox.kill();
      else await firefox.close();
      firefox = await launchFirefox(launchOptions);
      await restart.beforeInstall?.(firefox.browser);
      await firefox.browser.installExtension(DIST);
    },
    async close() {
      await firefox.close();
      await fixtures.close();
      removeProfile();
    },
  };
}

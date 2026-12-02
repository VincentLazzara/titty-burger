// `LOOK=1 pnpm --filter @saver/web test:e2e e2e/look-prod-copy.spec.ts`: screenshots of the web
// library on the local copy of the hosted library (`make prod-copy`, then `make web-local` serving
// http://localhost:5185, its own port since round 2: it held 5175, the default e2e port), for
// looking at real data (user, 2026-11-29). Not part of the suite.
//
// LOOK=1 takes a LOOK=1 place on the copy (global_setup.ts, prod_lock.ts): it is refused while a
// run that writes the copy holds .prod-copy/LOCK, and a writer is refused while it looks.
//
//   LOOK_ORIGIN  the server to shoot (default `make web-local`'s, WEB_LOCAL_PORT in ports.ts)
//   LOOK_ROUTES  comma-separated hash routes (default "#/,#/auctions")
//   LOOK_WIDTHS  comma-separated widths in px (default "1440,390")
//   LOOK_OUT     where the PNGs go (default ../.prod-copy/shots)
//   LOOK_THEME   dark (default) or light
//   LOOK_HOVER   a selector to hover (with LOOK_HOVER_WAIT ms) before the shot, optional
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { launchFirefox } from '@saver/extension/e2e/firefox';
import type { Page } from 'puppeteer-core';
import { signIn, waitFor } from './harness';
import { WEB_LOCAL_ORIGIN } from './ports';
import { prodAccount } from './prod_lock';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const env = process.env;
const ORIGIN = env.LOOK_ORIGIN ?? WEB_LOCAL_ORIGIN;

/**
 * Waits until the pictures on screen have decoded or failed (2026-11-29: shots taken while they
 * still loaded looked blank), and no new one has appeared for a second; says how many of each.
 */
async function settlePictures(page: Page, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let last = -1;
  let since = Date.now();
  for (;;) {
    const s = await page.evaluate(() => {
      const onScreen = (e: Element) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.bottom > 0 && r.top < innerHeight;
      };
      // A picture still waiting for its URL has no <img> yet (media.tsx data-picture).
      const waiting = [...document.querySelectorAll('[data-picture="waiting"]')].filter(onScreen);
      const unavailable = [...document.querySelectorAll('[data-picture="failed"]')].filter(
        onScreen,
      ).length;
      const shown = [...document.images].filter(onScreen);
      const loaded = shown.filter((i) => i.complete && i.naturalWidth > 0).length;
      const failed = shown
        .filter((i) => i.complete && i.naturalWidth === 0)
        .map((i) => (i.currentSrc || i.src).slice(0, 80));
      const pending = shown.length - loaded - failed.length + waiting.length;
      return { total: shown.length + waiting.length, loaded, failed, unavailable, pending };
    });
    if (s.total !== last) {
      last = s.total;
      since = Date.now();
    }
    if ((s.pending === 0 && Date.now() - since > 1000) || Date.now() > deadline) return s;
    await new Promise((r) => setTimeout(r, 250));
  }
}

it('screenshots the local prod copy', async () => {
  const { email, password } = prodAccount();
  const routes = (env.LOOK_ROUTES ?? '#/,#/auctions').split(',');
  const widths = (env.LOOK_WIDTHS ?? '1440,390').split(',').map(Number);
  const out = env.LOOK_OUT ?? join(ROOT, '.prod-copy/shots');
  mkdirSync(out, { recursive: true });
  const firefox = await launchFirefox({
    extraPrefsFirefox: { 'ui.systemUsesDarkTheme': env.LOOK_THEME === 'light' ? 0 : 1 },
  });
  try {
    const page = await firefox.browser.newPage();
    await page.setViewport({ width: widths[0], height: 1000 });
    await page.goto(`${ORIGIN}/`);
    await signIn(page, { email, password } as never);
    // The first sync pulls the whole library; then the pictures load.
    await waitFor(
      page,
      () => {
        // The first sync is over when the footer says so (it says nothing for a moment first).
        const nav = document.querySelector('nav')?.textContent ?? '';
        return /Synced/i.test(nav) && !/Getting your library|Syncing/i.test(nav);
      },
      undefined,
      120_000,
    );
    await new Promise((r) => setTimeout(r, 4000));
    for (const width of widths) {
      await page.setViewport({ width, height: width < 600 ? 844 : 1000 });
      for (const route of routes) {
        await page.goto(`${ORIGIN}/${route}`);
        await new Promise((r) => setTimeout(r, 2500));
        const name = `${route.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home'}-${width}.png`;
        // The pictures first: a hover shot is taken mid-motion, after them.
        const pictures = await settlePictures(page);
        writeFileSync(
          join(out, name.replace(/\.png$/, '.pictures.json')),
          JSON.stringify(pictures),
        );
        if (env.LOOK_HOVER) {
          await page.hover(env.LOOK_HOVER);
          await new Promise((r) => setTimeout(r, Number(env.LOOK_HOVER_WAIT ?? 300)));
        }
        await page.screenshot({ path: join(out, name) as `${string}.png`, fullPage: true });
      }
    }
  } finally {
    await firefox.close();
  }
}, 300_000);

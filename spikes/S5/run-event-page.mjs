// S5 event-page run: starts Firefox through the e2e launcher (LaunchServices on macOS), installs
// firefox-ext as a temporary add-on and runs its checks twice:
//   A: new profile, no visit to the sites;
//   B: after one home-page visit per site in a tab (first-party cookies under Total Cookie Protection).
// About 9 top-level requests in total, a few seconds apart, no retries. Output: out/event-page-<time>.json
// Usage (repo root): node spikes/S5/run-event-page.mjs   (HEADFUL=1 shows the window; DRY=1 checks setup only)
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchFirefox } from '../../extension/e2e/firefox.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const EXT_ID = 's5-spike@saver.invalid';
const HOMES = ['https://hibid.com/', 'https://www.liveauctioneers.com/', 'https://www.proxibid.com/'];
const uuid = randomUUID();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const firefox = await launchFirefox({
  systemAccess: true,
  extraPrefsFirefox: {
    'extensions.webextensions.uuids': JSON.stringify({ [EXT_ID]: uuid }),
    // The Puppeteer profile sets cookieBehavior0 (no Total Cookie Protection). Use Firefox's default, 5.
    'browser.contentblocking.features.standard': '-tp,tpPrivate,cookieBehavior5,cookieBehaviorPBM5,-cryptoTP,-fp',
    'network.cookie.cookieBehavior': 5,
  },
});
const out = { startedAt: new Date().toISOString(), headless: process.env.HEADFUL !== '1' };
try {
  const { browser } = firefox;
  await browser.installExtension(`${HERE}firefox-ext`);
  out.firefoxVersion = await browser.version();

  const page = await browser.newPage();
  const url = `moz-extension://${uuid}/results.html`;
  void page.goto(url, { timeout: 60_000 }).catch(() => undefined);
  for (let i = 0; ; i++) {
    const ready = await page
      .evaluate((u) => location.href === u && document.readyState === 'complete', url)
      .catch(() => false);
    if (ready) break;
    if (i > 100) throw new Error('extension page did not load');
    await sleep(200);
  }
  await sleep(1000);
  const send = (msg) => page.evaluate((m) => browser.runtime.sendMessage(m), msg);

  out.env = await send({ cmd: 'env' });
  console.log('env', JSON.stringify(out.env));
  if (process.env.DRY === '1') throw new Error('DRY=1: stopped before any site request');
  out.runA = await send({ cmd: 'run', label: 'A' });
  console.log('run A done');

  await send({ cmd: 'phase', phase: 'visit' });
  out.visits = [];
  for (const home of HOMES) {
    await sleep(5000);
    const tab = await browser.newPage();
    const v = { url: home };
    try {
      const res = await tab.goto(home, { waitUntil: 'load', timeout: 45_000 });
      v.status = res ? res.status() : null;
      await sleep(8000);
      Object.assign(v, await tab.evaluate(() => ({
        finalUrl: location.href,
        title: document.title,
        webdriver: navigator.webdriver,
        challenge: /Just a moment|cf-chl|Incapsula incident|Request unsuccessful|captcha|Access Denied/i
          .test(document.documentElement.outerHTML.slice(0, 20000)),
      })));
    } catch (e) {
      v.error = String(e);
    }
    out.visits.push(v);
    console.log('visit', JSON.stringify(v));
  }
  out.visitNet = await send({ cmd: 'net', phase: 'visit' });
  out.cookiesAfterVisits = await send({ cmd: 'cookies' });
  await sleep(5000);
  out.runB = await send({ cmd: 'run', label: 'B' });
  console.log('run B done');
} catch (e) {
  out.error = String(e && e.stack ? e.stack : e);
} finally {
  await firefox.close();
}
out.endedAt = new Date().toISOString();
mkdirSync(`${HERE}out`, { recursive: true });
const file = `${HERE}out/event-page-${out.startedAt.replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify(out, null, 1));
console.log(file);
if (out.error) {
  console.error(out.error);
  process.exitCode = 1;
}

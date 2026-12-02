// S2 runner (throwaway): fixture x route x outcome in Firefox, with byte-equality checks.
// Usage (repo root): node spikes/S2/run.ts      REAL=0 skips the three real sites; HEADFUL=1 shows Firefox.
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'puppeteer-core';
import { launchFirefox } from '../../extension/e2e/firefox.ts';
import { Chrome, EXT_ID, openExtensionPage, sleep, waitFor } from './lib.ts';
import { imageBytes, imageSha, startServer, type LogEntry } from './server.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CSP_ID = 's2-spike-csp@saver.invalid';

interface Row {
  id: string;
  fixture: string;
  route: string;
  condition: string;
  outcome: string;
  bytesEqual: boolean | null;
  notes?: string;
}
const rows: Row[] = [];
const raw: Record<string, unknown> = {};

type R = { status?: number; sha256?: string; error?: string; bytes?: number; [k: string]: unknown } | null | undefined;
function outcome(r: R, expectSha?: string): [string, boolean | null] {
  if (!r) return ['no result', null];
  if (r.error) return [`error: ${r.error}`, null];
  if (r.status !== undefined && r.status !== 200) return [`HTTP ${r.status}`, null];
  if (r.sha256 && expectSha) return [r.sha256 === expectSha ? 'bytes' : 'different bytes', r.sha256 === expectSha];
  return ['ok', null];
}
function row(id: string, fixture: string, route: string, condition: string, r: R, expectSha?: string, notes?: string) {
  const [o, eq] = outcome(r, expectSha);
  rows.push({ id, fixture, route, condition, outcome: o, bytesEqual: eq, notes });
  raw[id] = r;
  console.log(`${id} | ${fixture} | ${route} | ${condition} | ${o}${notes ? ` | ${notes}` : ''}`);
}
function note(id: string, fixture: string, route: string, condition: string, text: string, value?: unknown) {
  rows.push({ id, fixture, route, condition, outcome: text, bytesEqual: null });
  raw[id] = value ?? text;
  console.log(`${id} | ${fixture} | ${route} | ${condition} | ${text}`);
}

const srv = await startServer();
const uuid = randomUUID();
const cspUuid = randomUUID();
// CSP variant: same code, extension_pages CSP without upgrade-insecure-requests, host
// permission in host_permissions (checks whether a temporary install grants it).
const cspDir = mkdtempSync(join(tmpdir(), 's2-csp-'));
cpSync(join(HERE, 'ext'), cspDir, { recursive: true });
{
  const m = JSON.parse(readFileSync(join(cspDir, 'manifest.json'), 'utf8'));
  m.name = 'S2 spike CSP variant';
  m.browser_specific_settings.gecko.id = CSP_ID;
  m.host_permissions = ['<all_urls>'];
  m.optional_host_permissions = [];
  m.content_security_policy = { extension_pages: "script-src 'self'" };
  writeFileSync(join(cspDir, 'manifest.json'), JSON.stringify(m, null, 2));
}

const prefs = {
  'extensions.webextensions.uuids': JSON.stringify({ [EXT_ID]: uuid, [CSP_ID]: cspUuid }),
  'network.dns.localDomains': 'page.test,cdn.test,img.page.test',
  // The Puppeteer profile template sets cookieBehavior 0; Firefox's default is 5 (TCP).
  'network.cookie.cookieBehavior': 5,
  'browser.contentblocking.category': 'custom',
  'widget.macos.native-context-menus': false,
};
const ff = await launchFirefox({ systemAccess: true, extraPrefsFirefox: prefs });
const { browser } = ff;
const chrome = new Chrome(browser);
let failed = false;

try {
  await chrome.acceptInsecureCerts();
  await browser.installExtension(join(HERE, 'ext'));
  const runner = await openExtensionPage(browser, `moz-extension://${uuid}/runner.html`);
  const bg = <T = any>(msg: object): Promise<T> =>
    runner.evaluate((m) => (globalThis as any).browser.runtime.sendMessage(m), msg as any) as Promise<T>;
  const ver = await browser.version();
  const env = {
    date: new Date().toISOString(),
    firefox: ver,
    headless: process.env.HEADFUL !== '1',
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    prefs: Object.fromEntries(
      await Promise.all(
        [
          'network.cookie.cookieBehavior',
          'browser.contentblocking.category',
          'extensions.webextOptionalPermissionPrompts',
          'network.cookie.sameSite.laxByDefault',
          'network.cookie.sameSite.noneRequiresSecure',
          'privacy.userContext.enabled',
          'privacy.partition.network_state',
          'extensions.background.idle.timeout',
        ].map(async (p) => [p, await chrome.pref(p)]),
      ),
    ),
  };
  raw.env = env;
  console.log(JSON.stringify(env, null, 1));

  const tab = await browser.newPage();
  const open = async (page: Page, url: string, selector = '#target') => {
    await page.goto(url);
    await page.waitForFunction(
      (s) => {
        const i = document.querySelector(s) as HTMLImageElement | null;
        return !!i && i.complete;
      },
      {},
      selector,
    );
  };
  const tabIdOf = async (url: string): Promise<{ id: number; windowId: number; cookieStoreId: string }> => {
    const tabs: any[] = await bg({ op: 'tabs' });
    const t = tabs.find((x) => x.url === url);
    if (!t) throw new Error(`no tab for ${url}: ${JSON.stringify(tabs)}`);
    return t;
  };
  const logSince = (t: number, path: string) => srv.log.filter((e: LogEntry) => e.t >= t && e.path.startsWith(path));
  let menuSeq = 0;
  /** Right-click + menu item, optional prompt answer, then the event page's record. */
  const menu = async (page: Page, selector: string, item: string, prompt?: 'accept' | 'deny') => {
    const before = Date.now();
    const click = await chrome.menuClick(page, selector, item);
    const promptInfo = prompt ? await chrome.answerPrompt(prompt === 'accept') : undefined;
    const rec: any = await waitFor(
      () => bg({ op: 'menuResults' }),
      (r: any) => Object.entries(r).some(([k, v]: any) => k.startsWith(`menu:${item}:`) && v.clickedAt >= before),
      20_000,
    ).then((r: any) =>
      Object.entries(r)
        .filter(([k, v]: any) => k.startsWith(`menu:${item}:`) && v.clickedAt >= before)
        .map(([, v]) => v)[0],
    );
    raw[`menu${++menuSeq}:${item}`] = { click, promptInfo, rec };
    return { click, promptInfo, rec };
  };

  const plainSha = imageSha('plain');

  // ---------- B. Fresh install: no host permission ----------
  await open(tab, srv.page('/plain.html'));
  row('B1', 'cross-origin, no CORS', '2 fetch include', 'no host permission', await bg({ op: 'fetch', url: srv.cdn('/img/plain.png') }), plainSha);
  row('B2', 'cross-origin, no CORS', '2 fetch omit', 'no host permission', await bg({ op: 'fetch', url: srv.cdn('/img/plain.png'), credentials: 'omit' }), plainSha);
  row('B3', 'cross-origin, ACAO *', '2 fetch omit', 'no host permission', await bg({ op: 'fetch', url: srv.cdn('/img/cors.png'), credentials: 'omit' }), imageSha('cors'));
  row('B4', 'cross-origin, ACAO *', '2 fetch include', 'no host permission', await bg({ op: 'fetch', url: srv.cdn('/img/cors.png') }), imageSha('cors'));
  const t0 = await tabIdOf(srv.page('/plain.html'));
  row('B5', 'page tab', '1 executeScript', 'no host permission, no click', await bg({ op: 'exec', tabId: t0.id, world: 'MAIN', fn: 'fetchBytes', args: [srv.cdn('/img/plain.png')] }));
  row('B6', 'page tab', '4 captureVisibleTab', 'no host permission, no click', await bg({ op: 'capture', windowId: t0.windowId }));
  row('B7', '-', 'permissions.request', 'from runtime.onMessage (no gesture)', await bg({ op: 'requestNoGesture' }));

  // Menu click with no host permission: activeTab only.
  {
    const { rec } = await menu(tab, '#target', 'acquire');
    const v = rec.value;
    row('B8a', 'cross-origin, no CORS', '1 MAIN fetch', 'activeTab from the menu click', v.route1Main, plainSha);
    row('B8b', 'cross-origin, no CORS', '2 fetch include', 'activeTab from the menu click', v.route2Include, plainSha);
    row('B8c', 'cross-origin, no CORS', '4 screenshot (rect, scale=dpr)', 'activeTab from the menu click', v.screenshot, undefined,
      v.screenshot && !v.screenshot.error ? `${v.screenshot.width}x${v.screenshot.height} for a ${v.rect.width}x${v.rect.height} CSS px element at dpr ${v.rect.dpr}` : undefined);
    await sleep(3000);
    row('B9', 'cross-origin, no CORS', '4 captureVisibleTab', '3 s after the click, no gesture (HUD "Save a screenshot instead")', await bg({ op: 'capture', windowId: t0.windowId }));
    row('B10', 'cross-origin, no CORS', '1 executeScript', '3 s after the click, no gesture', await bg({ op: 'exec', tabId: t0.id, world: 'MAIN', fn: 'rect', args: ['#target'] }));
  }
  await open(tab, srv.page('/same.html'));
  {
    const { rec } = await menu(tab, '#target', 'acquire');
    row('B11a', 'same-origin image', '1 MAIN fetch', 'activeTab only', rec.value.route1Main, imageSha('same'));
    row('B11b', 'same-origin image', '2 fetch include', 'activeTab only (page origin)', rec.value.route2Include, imageSha('same'));
    await open(tab, srv.page('/plain.html'));
    const t = await tabIdOf(srv.page('/plain.html'));
    row('B12', 'same tab after navigation', '4 captureVisibleTab', 'activeTab after the tab navigated', await bg({ op: 'capture', windowId: t.windowId }));
  }

  // ---------- C. permissions.request from the menu click ----------
  await open(tab, srv.page('/plain.html'));
  {
    const r1 = await menu(tab, '#target', 'req-after-await');
    note('C1', '-', 'permissions.request', 'menu click, after one await', r1.rec.ok ? `resolved ${r1.rec.value}` : `rejected: ${r1.rec.error}`, r1);
    const r2 = await menu(tab, '#target', 'req-origin', 'deny');
    note('C2', '-', 'permissions.request (image origin)', 'menu click, sync; user denies', `prompt ${r2.promptInfo.shown ? 'shown' : 'not shown'}: "${r2.promptInfo.header}" / ${JSON.stringify(r2.promptInfo.msgs)}; resolved ${r2.rec.value}`, r2);
    const r3 = await menu(tab, '#target', 'req-origin', 'accept');
    note('C3', '-', 'permissions.request (image origin)', 'menu click, sync; user allows', `prompt shown ${r3.promptInfo.shown}; resolved ${r3.rec.value}`, r3);
    row('C3b', 'cross-origin, no CORS', '2 fetch include', 'after per-origin grant', await bg({ op: 'fetch', url: srv.cdn('/img/plain.png') }), plainSha);
    await bg({ op: 'permsRemove', origins: [`https://cdn.test/*`] });
    const state = await chrome.terminateBackground();
    const r4 = await menu(tab, '#target', 'req-all', 'accept');
    note('C4', '-', 'permissions.request (<all_urls>)', `menu click while the event page was ${state}; user allows`,
      `prompt ${r4.promptInfo.shown ? 'shown' : 'not shown'}: ${JSON.stringify(r4.promptInfo.msgs)}; resolved ${r4.rec.value}; event page started ${r4.rec.clickedAt - r4.rec.startedAt} ms before the listener ran`, r4);
    const r5 = await menu(tab, '#target', 'req-all', 'accept');
    note('C5', '-', 'permissions.request (<all_urls>)', 'menu click, already granted', `prompt ${r5.promptInfo.shown ? 'shown' : 'not shown'}; resolved ${r5.rec.value}`, r5);
  }

  // ---------- D. Routes with <all_urls> ----------
  {
    const t = Date.now();
    const d1: any = await bg({ op: 'fetch', url: srv.cdn('/img/plain.png') });
    const e = logSince(t, '/img/plain.png')[0];
    row('D1', 'cross-origin, no CORS', '2 fetch include', '<all_urls>', d1, plainSha,
      e ? `server saw Origin ${e.origin ?? 'none'}, Referer ${e.referer ?? 'none'}, Sec-Fetch-Site ${e.secFetchSite}, Sec-Fetch-Mode ${e.secFetchMode}, Sec-Fetch-Dest ${e.secFetchDest}, Accept ${e.accept}` : undefined);
  }
  row('D1b', 'cross-origin, ACAO *', '2 fetch include', '<all_urls>', await bg({ op: 'fetch', url: srv.cdn('/img/cors.png') }), imageSha('cors'));

  await open(tab, srv.page('/blob.html'));
  await tab.waitForFunction(() => document.body.dataset.ready === '1' && document.body.dataset.revoked === '1');
  {
    const { rec } = await menu(tab, '#target', 'acquire');
    const v = rec.value;
    raw.blobUrl = rec.srcUrl;
    row('D2a', 'blob: image', '1 MAIN fetch', '<all_urls>, menu click', v.route1Main, imageSha('blobsrc'), `srcUrl ${String(rec.srcUrl).slice(0, 12)}...`);
    row('D2b', 'blob: image', '1 ISOLATED (content script) fetch', '<all_urls>, menu click', v.route1Isolated, imageSha('blobsrc'));
    row('D2c', 'blob: image', '2 fetch in event page', '<all_urls>, menu click', v.route2Include, imageSha('blobsrc'));
    const t = await tabIdOf(srv.page('/blob.html'));
    const revokedSrc = await tab.evaluate(() => (document.getElementById('revoked') as HTMLImageElement).src);
    row('D2d', 'revoked blob: image', '1 MAIN fetch', '<all_urls>', await bg({ op: 'exec', tabId: t.id, world: 'MAIN', fn: 'fetchBytes', args: [revokedSrc] }), imageSha('blobsrc'));
    const canvas: any = await bg({ op: 'exec', tabId: t.id, world: 'MAIN', fn: 'canvasBytes', args: ['#revoked'] });
    row('D2e', 'revoked blob: image', '1 canvas re-encode (page_local_reencoded)', '<all_urls>', canvas, imageSha('blobsrc'),
      canvas && !canvas.error ? `${canvas.width}x${canvas.height} PNG, ${canvas.bytes} bytes vs ${imageBytes('blobsrc').length} served` : undefined);
    const d = await menu(tab, '#data', 'acquire');
    row('D2f', 'data: image', '2 fetch in event page', '<all_urls>, menu click', d.rec.value.route2Include, imageSha('blobsrc'));
    row('D2g', 'data: image', '1 MAIN fetch', '<all_urls>, menu click', d.rec.value.route1Main, imageSha('blobsrc'));
  }

  await open(tab, srv.page('/same.html'));
  {
    const { rec } = await menu(tab, '#target', 'acquire');
    row('D3', 'same-origin image', '1 MAIN fetch', '<all_urls>, menu click', rec.value.route1Main, imageSha('same'));
  }

  await open(tab, srv.page('/signed.html?ttl=30'));
  {
    const { rec } = await menu(tab, '#target', 'acquire');
    row('D4a', 'signed URL, expires 30 s after load', '2 fetch include', 'at the click', rec.value.route2Include, imageSha('signed'));
    await open(tab, srv.page('/signed.html?ttl=3'));
    const src = await tab.evaluate(() => (document.getElementById('target') as HTMLImageElement).src);
    await sleep(4000);
    row('D4b', 'signed URL, expires 3 s after load', '2 fetch include', '4 s after load (late fetch)', await bg({ op: 'fetch', url: src }), imageSha('signed'));
  }

  await tab.goto(srv.page('/lazy.html'));
  {
    const t = await tabIdOf(srv.page('/lazy.html'));
    const s: any = await bg({ op: 'exec', tabId: t.id, fn: 'srcset', args: ['#target'] });
    raw.D5srcset = s;
    row('D5', 'lazy image with srcset (not loaded)', '2 fetch of the largest candidate', '<all_urls>', await bg({ op: 'fetch', url: s.largest }), imageSha('w1600'),
      `currentSrc before load: "${s.currentSrc}", complete ${s.complete}; picked ${String(s.largest).split('/').pop()}`);
  }

  await open(tab, srv.page('/hotlink.html'));
  {
    let t = Date.now();
    const d6a: any = await bg({ op: 'fetch', url: srv.cdn('/img/hotlink.png') });
    const seenRef = logSince(t, '/img/hotlink.png')[0]?.referer ?? null;
    row('D6a', 'hotlink-protected (Referer must be the page)', '2 fetch include', 'no Referer change', d6a, imageSha('hotlink'), `server saw Referer ${seenRef ?? 'none'}`);
    t = Date.now();
    const d6b: any = await bg({ op: 'fetch', url: srv.cdn('/img/hotlink.png'), referer: srv.page('/hotlink.html') });
    const seen = logSince(t, '/img/hotlink.png')[0];
    row('D6b', 'hotlink-protected', '2 fetch + blocking webRequest sets Referer', 'one request (x-s2-id marker)', d6b, imageSha('hotlink'),
      `server saw Referer ${seen?.referer ?? 'none'}, marker header ${seen?.marker ?? 'removed'}; webRequest saw ${JSON.stringify(d6b.webRequest?.seen)}`);
    t = Date.now();
    const d6c: any = await bg({ op: 'fetch', url: srv.cdn('/img/hotlink.png'), referrerOption: srv.page('/hotlink.html') });
    row('D6c', 'hotlink-protected', '2 fetch with init.referrer = page URL', '<all_urls>', d6c, imageSha('hotlink'),
      `server saw Referer ${logSince(t, '/img/hotlink.png')[0]?.referer ?? 'none'}`);
    t = Date.now();
    t = Date.now();
    const d6f: any = await bg({ op: 'fetch', url: srv.cdn('/img/hotlink.png'), referrerOption: srv.page('/hotlink.html'), referrerPolicy: 'unsafe-url' });
    row('D6f', 'hotlink-protected', '2 fetch with init.referrer + referrerPolicy unsafe-url', '<all_urls>', d6f, imageSha('hotlink'),
      `server saw Referer ${logSince(t, '/img/hotlink.png')[0]?.referer ?? 'none'}`);
    t = Date.now();
    const d6e: any = await bg({ op: 'fetch', url: srv.cdn('/img/hotlink.png'), referrerOption: 'https://elsewhere.example/page' });
    row('D6e', 'hotlink-protected', '2 fetch with init.referrer = another site', '<all_urls>', d6e, imageSha('hotlink'),
      `server saw Referer ${logSince(t, '/img/hotlink.png')[0]?.referer ?? 'none'}`);
    row('D6d', 'hotlink, empty Referer allowed', '2 fetch include', 'no Referer change', await bg({ op: 'fetch', url: srv.cdn('/img/hotlink-lenient.png') }), imageSha('hotlink-lenient'));
  }

  await open(tab, srv.page('/shot.html'));
  {
    const t = await tabIdOf(srv.page('/shot.html'));
    const r: any = await bg({ op: 'exec', tabId: t.id, fn: 'rect', args: ['#box'] });
    const rect = { x: r.x, y: r.y, width: r.width, height: r.height };
    const c1: any = await bg({ op: 'capture', windowId: t.windowId, rect, scale: r.dpr, probe: { fx: 0.5, fy: 0.5 } });
    row('D7a', 'element screenshot (#box rgb(10,200,30))', '4 captureVisibleTab rect, scale=dpr', '<all_urls>', c1, undefined,
      c1.error ? undefined : `${c1.width}x${c1.height} for ${r.width}x${r.height} at dpr ${r.dpr}; centre pixel ${JSON.stringify(c1.pixel)}`);
    const c2: any = await bg({ op: 'capture', windowId: t.windowId, rect, scale: 2, probe: { fx: 0.5, fy: 0.5 } });
    row('D7b', 'element screenshot', '4 captureVisibleTab rect, scale=2', '<all_urls>', c2, undefined,
      c2.error ? undefined : `${c2.width}x${c2.height}; centre pixel ${JSON.stringify(c2.pixel)}`);
    // devicePixelRatio 2 through layout.css.devPixelsPerPx (the test display is 1x).
    await chrome.eval(`Services.prefs.setStringPref('layout.css.devPixelsPerPx', '2'); return true;`);
    await sleep(500);
    const r2: any = await bg({ op: 'exec', tabId: t.id, fn: 'rect', args: ['#box'] });
    const rect2 = { x: r2.x, y: r2.y, width: r2.width, height: r2.height };
    const c3: any = await bg({ op: 'capture', windowId: t.windowId, rect: rect2, scale: r2.dpr, probe: { fx: 0.5, fy: 0.5 } });
    row('D7c', 'element screenshot', '4 captureVisibleTab rect, scale=dpr', 'devicePixelRatio 2 (emulated)', c3, undefined,
      c3.error ? undefined : `${c3.width}x${c3.height} for ${r2.width}x${r2.height} at dpr ${r2.dpr}; centre pixel ${JSON.stringify(c3.pixel)}`);
    const c4: any = await bg({ op: 'capture', windowId: t.windowId, rect: rect2 });
    row('D7d', 'element screenshot', '4 captureVisibleTab rect, no scale', 'devicePixelRatio 2 (emulated)', c4, undefined,
      c4.error ? undefined : `${c4.width}x${c4.height}`);
    await chrome.eval(`Services.prefs.clearUserPref('layout.css.devPixelsPerPx'); return true;`);
    await sleep(500);
  }

  // http:// image from the event page: the default MV3 CSP has upgrade-insecure-requests.
  {
    const t = Date.now();
    const r: any = await bg({ op: 'fetch', url: srv.httpCdn('/img/plain.png') });
    const hits = logSince(t, '/img/plain.png').map((e) => e.scheme);
    row('D8a', 'http:// image (host has no https)', '2 fetch include', 'default MV3 CSP', r, plainSha,
      `requests reached the server: ${JSON.stringify(hits)}; console: ${JSON.stringify(await chrome.consoleMessages('Upgrading insecure request'))}`);
    await browser.installExtension(cspDir);
    const cspRunner = await openExtensionPage(browser, `moz-extension://${cspUuid}/runner.html`);
    const cbg = (m: object) => cspRunner.evaluate((x) => (globalThis as any).browser.runtime.sendMessage(x), m as any);
    raw.cspPerms = await cbg({ op: 'perms' });
    row('D8b', 'http:// image', '2 fetch include', 'extension_pages CSP without upgrade-insecure-requests', (await cbg({ op: 'fetch', url: srv.httpCdn('/img/plain.png') })) as R, plainSha);
    note('D8c', '-', 'install', 'temporary install with host_permissions <all_urls>', `granted at install: ${JSON.stringify((raw.cspPerms as any).origins)}`);
    await cspRunner.close();
    await open(tab, srv.httpPage('/plain.html'));
    const { rec } = await menu(tab, '#target', 'acquire');
    row('D8d', 'http:// page, http:// cross-origin image', '1 MAIN fetch', 'menu click', rec.value.route1Main, plainSha);
    row('D8e', 'http:// page, http:// cross-origin image', '4 screenshot', 'menu click', rec.value.screenshot);
  }

  // ---------- E. Cookies under Total Cookie Protection (cookieBehavior 5) ----------
  {
    for (const q of ['name=c1p', 'name=clax&samesite=Lax', 'name=cstrict&samesite=Strict']) await tab.goto(srv.cdn(`/set-cookie?${q}`));
    await open(tab, srv.page('/embed-set.html'), '#setter');
    const jar: any = await bg({ op: 'cookies', url: srv.cdn('/'), filter: { partitionKey: {} } });
    note('E0', 'cookie jar for cdn.test', '-', 'after first-party visits and one third-party image', JSON.stringify(jar.map((c: any) => `${c.name}${c.partitionKey ? ` partitioned(${c.partitionKey.topLevelSite})` : ' unpartitioned'} sameSite=${c.sameSite}`)), jar);
    let t = Date.now();
    const e1: any = await bg({ op: 'fetch', url: srv.cdn('/img/cookie-1p.png') });
    row('E1', 'cookie-gated, cookie set first-party on cdn.test', '2 fetch include', '<all_urls>', e1, imageSha('cookie-1p'), `Cookie header: ${logSince(t, '/img/cookie-1p')[0]?.cookie ?? 'none'}`);
    row('E1b', 'cookie-gated, first-party cookie', '2 fetch omit', '<all_urls>', await bg({ op: 'fetch', url: srv.cdn('/img/cookie-1p.png'), credentials: 'omit' }), imageSha('cookie-1p'));
    row('E2', 'cookie-gated, SameSite=Lax first-party cookie', '2 fetch include', '<all_urls>', await bg({ op: 'fetch', url: srv.cdn('/img/cookie-lax.png') }), imageSha('cookie-lax'));
    row('E3', 'cookie-gated, SameSite=Strict first-party cookie', '2 fetch include', '<all_urls>', await bg({ op: 'fetch', url: srv.cdn('/img/cookie-strict.png') }), imageSha('cookie-strict'));
    await open(tab, srv.page('/cookie.html?img=cookie-3p'));
    const inPage = await tab.evaluate(() => (document.getElementById('target') as HTMLImageElement).naturalWidth);
    note('E4a', 'cookie-gated, cookie set third-party under page.test', 'page <img>', 'same partition', inPage > 0 ? 'image loads in the page' : 'image fails in the page');
    t = Date.now();
    const e4: any = await bg({ op: 'fetch', url: srv.cdn('/img/cookie-3p.png') });
    row('E4b', 'cookie-gated, partitioned cookie (page.test)', '2 fetch include', '<all_urls>', e4, imageSha('cookie-3p'), `Cookie header: ${logSince(t, '/img/cookie-3p')[0]?.cookie ?? 'none'}`);
    const e4c: any = await bg({ op: 'fetch', url: srv.cdn('/img/cookie-3p.png'), cookieFrom: { partitionKey: { topLevelSite: srv.page('').replace(/:\d+$/, '') } } });
    row('E4c', 'cookie-gated, partitioned cookie', '2 fetch + Cookie from cookies.getAll({partitionKey}) via webRequest', '<all_urls>', e4c, imageSha('cookie-3p'), `cookies injected: ${JSON.stringify(e4c.webRequest?.cookieNames)}`);
    const { rec } = await menu(tab, '#target', 'acquire');
    row('E4d', 'cookie-gated, partitioned cookie', '1 MAIN fetch', 'menu click', rec.value.route1Main, imageSha('cookie-3p'));
    row('E4e', 'cookie-gated, partitioned cookie', '2 fetch include', 'menu click', rec.value.route2Include, imageSha('cookie-3p'));
    await open(tab, srv.page('/same-cookie.html'));
    const s = await menu(tab, '#target', 'acquire');
    row('E5a', 'same-origin image, cookie set by page script', '1 MAIN fetch', 'menu click', s.rec.value.route1Main, imageSha('same-gated'));
    row('E5b', 'same-origin image, cookie set by page script', '2 fetch include', 'menu click', s.rec.value.route2Include, imageSha('same-gated'));
    await open(tab, srv.page('/samesite-cookie.html'));
    const sub = await menu(tab, '#target', 'acquire');
    row('E6a', 'same-site subdomain image, cookie set by page script (Domain=page.test)', '1 MAIN fetch', 'menu click', sub.rec.value.route1Main, imageSha('sub-gated'));
    row('E6b', 'same-site subdomain image, cookie set by page script (Domain=page.test)', '2 fetch include', 'menu click', sub.rec.value.route2Include, imageSha('sub-gated'));
  }

  // ---------- F. Container tab (BiDi user context) ----------
  {
    const ctx = await browser.createBrowserContext();
    const cp = await ctx.newPage();
    const url = srv.page('/samesite-cookie.html?name=pctr&img=ctr-gated');
    await open(cp, url);
    const t = await tabIdOf(url);
    const loads = await cp.evaluate(() => (document.getElementById('target') as HTMLImageElement).naturalWidth);
    note('F0', 'container tab', '-', 'BiDi user context', `cookieStoreId ${t.cookieStoreId}; same-site image ${loads > 0 ? 'loads' : 'fails'} in the container tab`);
    const { rec } = await menu(cp, '#target', 'acquire');
    row('F1a', 'same-site image, cookie only in the container', '2 fetch include', 'menu click in the container tab', rec.value.route2Include, imageSha('ctr-gated'));
    row('F1b', 'same-site image, cookie only in the container', '1 MAIN fetch', 'menu click in the container tab', rec.value.route1Main, imageSha('ctr-gated'));
    row('F1c', 'same-site image, cookie only in the container', '4 screenshot', 'menu click in the container tab', rec.value.screenshot);
    const src = rec.srcUrl as string;
    const f2: any = await bg({ op: 'fetch', url: src, cookieFrom: { storeId: t.cookieStoreId } });
    row('F2', 'same-site image, cookie only in the container', '2 fetch + Cookie from cookies.getAll({storeId}) via webRequest', '<all_urls>', f2, imageSha('ctr-gated'), `cookies injected: ${JSON.stringify(f2.webRequest?.cookieNames)}`);
    await ctx.close();
  }

  // ---------- G. Real sites (CDN-hosted images) ----------
  if (process.env.REAL !== '0') {
    const sites = [
      {
        id: 'wikipedia',
        url: 'https://en.wikipedia.org/wiki/Firefox',
        pick: () => [...document.querySelectorAll('.mw-parser-output img')].map((i) => (i as HTMLImageElement).currentSrc).find((u) => /wikimedia\.org/.test(u)),
      },
      {
        id: 'flickr',
        url: 'https://www.flickr.com/explore',
        pick: () => [...document.images].map((i) => i.currentSrc).find((u) => /staticflickr\.com/.test(u)),
      },
      {
        id: 'pixiv',
        url: 'https://www.pixiv.net/ranking.php',
        referer: 'https://www.pixiv.net/',
        pick: () =>
          [...document.images].map((i) => i.dataset.src || i.currentSrc).find((u) => /i\.pximg\.net/.test(u || '')) ??
          /https:\/\/i\.pximg\.net\/[^"'\s]+?\.(?:jpg|png)/.exec(document.documentElement.outerHTML)?.[0],
      },
    ];
    const found: { id: string; img: string; page: string; referer?: string; ref?: string }[] = [];
    for (const s of sites) {
      try {
        // Some sites never finish loading in time; the image URL is all this needs.
        await tab.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => null);
        const img = await waitFor(() => tab.evaluate(s.pick), (u) => !!u, 20_000);
        // Reference bytes from Node (no cookies; the same request route 3 would make).
        const res = await fetch(img as string, { headers: s.referer ? { referer: s.referer } : {} });
        const ref = createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
        found.push({ id: s.id, img: img as string, page: s.url, referer: s.referer, ref: res.ok ? ref : undefined });
        raw[`G-${s.id}-url`] = { img, nodeStatus: res.status, nodeType: res.headers.get('content-type'), acao: res.headers.get('access-control-allow-origin') };
        row(`G-${s.id}-a`, `${s.id} (${new URL(img as string).host})`, '2 fetch include', '<all_urls>', await bg({ op: 'fetch', url: img }), ref,
          `Node fetch: HTTP ${res.status}, ACAO ${res.headers.get('access-control-allow-origin') ?? 'none'}`);
        if (s.referer) {
          row(`G-${s.id}-b`, `${s.id} (hotlink)`, '2 fetch + blocking webRequest sets Referer', '<all_urls>', await bg({ op: 'fetch', url: img, referer: s.referer }), ref);
          row(`G-${s.id}-d`, `${s.id} (hotlink)`, '2 fetch with init.referrer', '<all_urls>', await bg({ op: 'fetch', url: img, referrerOption: s.referer }), ref);
        }
      } catch (e) {
        note(`G-${s.id}`, s.id, '-', '-', `site check failed: ${String(e).slice(0, 200)}`);
      }
    }
    await bg({ op: 'permsRemove', origins: ['<all_urls>'] });
    for (const f of found) {
      row(`G-${f.id}-c`, `${f.id} (${new URL(f.img).host})`, '2 fetch omit', 'no host permission', await bg({ op: 'fetch', url: f.img, credentials: 'omit' }), f.ref);
    }
  }

  // Requests the event page sent, as the server saw them (fixture hosts only).
  raw.serverLog = srv.log;
} catch (e) {
  failed = true;
  console.error('RUN FAILED', e);
  raw.failure = String(e);
} finally {
  await ff.close();
  await srv.close();
  rmSync(cspDir, { recursive: true, force: true });
  mkdirSync(join(HERE, 'results'), { recursive: true });
  const mode = process.env.HEADFUL === '1' ? 'headful' : 'headless';
  const file = join(HERE, 'results', `run-${new Date().toISOString().slice(0, 10)}-${mode}.json`);
  // data: URLs are long; keep the start of every long string.
  const clip = (_k: string, v: unknown) => (typeof v === 'string' && v.length > 300 ? `${v.slice(0, 120)}... (${v.length} chars)` : v);
  writeFileSync(file, JSON.stringify({ rows, raw }, clip, 1));
  console.log(`\nwrote ${file}`);
}
process.exit(failed ? 1 : 0);

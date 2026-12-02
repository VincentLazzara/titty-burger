// S2 spike event page (throwaway). Menu items test permissions.request and the routes at a
// real click; runtime messages from runner.html run single route checks for the runner.
'use strict';

const STARTED = Date.now();
// x-s2-id marker -> header changes for that one request (applied by the webRequest listener).
const pending = new Map();

const ITEMS = [
  ['req-all', 'S2 request all sites (sync)', ['image', 'page']],
  ['req-origin', 'S2 request image origin (sync)', ['image']],
  ['req-after-await', 'S2 request after await', ['image', 'page']],
  ['acquire', 'S2 acquire image', ['image']],
];

browser.runtime.onInstalled.addListener(() => {
  for (const [id, title, contexts] of ITEMS) browser.menus.create({ id, title, contexts });
});

browser.action.onClicked.addListener(() => browser.tabs.create({ url: 'runner.html' }));

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (buf) => hex(await crypto.subtle.digest('SHA-256', buf));
const errText = (e) => String(e && e.message ? e.message : e);

function originPattern(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}

async function record(base, promise) {
  let out;
  try {
    out = { ok: true, value: await promise };
  } catch (e) {
    out = { ok: false, error: errText(e) };
  }
  const key = `menu:${base.item}:${base.clickedAt}`;
  await browser.storage.local.set({ [key]: { ...base, ...out, doneAt: Date.now() } });
}

browser.menus.onClicked.addListener((info, tab) => {
  const base = {
    item: info.menuItemId,
    clickedAt: Date.now(),
    startedAt: STARTED,
    srcUrl: info.srcUrl,
    pageUrl: info.pageUrl,
    tabId: tab && tab.id,
    frameId: info.frameId,
    cookieStoreId: tab && tab.cookieStoreId,
  };
  // permissions.request must be the first call: the user-input flag covers only this
  // synchronous part of the listener.
  switch (info.menuItemId) {
    case 'req-all':
      record(base, browser.permissions.request({ origins: ['<all_urls>'] }));
      break;
    case 'req-origin':
      record(base, browser.permissions.request({ origins: [originPattern(info.srcUrl)] }));
      break;
    case 'req-after-await':
      record(
        base,
        (async () => {
          await browser.storage.local.get('nothing');
          return browser.permissions.request({ origins: ['<all_urls>'] });
        })(),
      );
      break;
    case 'acquire':
      record(base, acquire(info, tab));
      break;
  }
});

// Adds Referer or Cookie to the one request that carries the x-s2-id marker.
browser.webRequest.onBeforeSendHeaders.addListener(
  (d) => {
    const marker = d.requestHeaders.find((h) => h.name.toLowerCase() === 'x-s2-id');
    const mod = marker && pending.get(marker.value);
    if (!mod) return {};
    const lower = (n) => n.toLowerCase();
    mod.seen = {
      tabId: d.tabId,
      type: d.type,
      originUrl: d.originUrl,
      thirdParty: d.thirdParty,
      cookieStoreId: d.cookieStoreId,
      cookieBefore: (d.requestHeaders.find((h) => lower(h.name) === 'cookie') || {}).value || null,
      refererBefore: (d.requestHeaders.find((h) => lower(h.name) === 'referer') || {}).value || null,
    };
    let headers = d.requestHeaders.filter((h) => lower(h.name) !== 'x-s2-id');
    if (mod.referer) {
      headers = headers.filter((h) => lower(h.name) !== 'referer');
      headers.push({ name: 'Referer', value: mod.referer });
    }
    if (mod.cookie != null) {
      headers = headers.filter((h) => lower(h.name) !== 'cookie');
      if (mod.cookie) headers.push({ name: 'Cookie', value: mod.cookie });
    }
    return { requestHeaders: headers };
  },
  { urls: ['<all_urls>'] },
  ['blocking', 'requestHeaders'],
);

/** Route 2: fetch in the event page. Optional Referer or cookies from a store or partition. */
async function doFetch({ url, credentials = 'include', referer, cookieFrom, referrerOption, referrerPolicy }) {
  const init = { credentials, cache: 'no-store' };
  if (referrerOption) init.referrer = referrerOption;
  if (referrerPolicy) init.referrerPolicy = referrerPolicy;
  let mod = null;
  if (referer || cookieFrom) {
    mod = { referer };
    if (cookieFrom) {
      const list = await browser.cookies.getAll({ url, ...cookieFrom });
      mod.cookie = list.map((c) => `${c.name}=${c.value}`).join('; ');
      mod.cookieNames = list.map((c) => c.name);
    }
    const id = crypto.randomUUID();
    pending.set(id, mod);
    init.headers = { 'x-s2-id': id };
  }
  try {
    const res = await fetch(url, init);
    const buf = await res.arrayBuffer();
    return {
      status: res.status,
      type: res.type,
      contentType: res.headers.get('content-type'),
      bytes: buf.byteLength,
      sha256: await sha(buf),
      webRequest: mod && { seen: mod.seen || null, cookieNames: mod.cookieNames },
    };
  } catch (e) {
    return { error: errText(e), webRequest: mod && { seen: mod.seen || null } };
  }
}

// Functions injected with scripting.executeScript. They must be self-contained.
const FNS = {
  fetchBytes: async function (url) {
    try {
      const r = await fetch(url);
      return { status: r.status, type: r.type, buf: await r.arrayBuffer() };
    } catch (e) {
      return { error: String(e) };
    }
  },
  canvasBytes: async function (selector) {
    const img = document.querySelector(selector);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    try {
      const blob = await new Promise((resolve, reject) =>
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob gave null'))), 'image/png'),
      );
      return { buf: await blob.arrayBuffer(), width: c.width, height: c.height };
    } catch (e) {
      return { error: String(e) };
    }
  },
  srcset: function (selector) {
    const img = document.querySelector(selector);
    const candidates = img.srcset
      .split(',')
      .map((s) => s.trim().split(/\s+/))
      .map(([url, d]) => ({ url: new URL(url, location.href).href, w: parseInt(d, 10) || 0 }));
    candidates.sort((a, b) => b.w - a.w);
    return { currentSrc: img.currentSrc, complete: img.complete, largest: candidates[0].url, candidates };
  },
  rect: function (selector) {
    const el = document.querySelector(selector);
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return {
      x: r.x + scrollX,
      y: r.y + scrollY,
      width: r.width,
      height: r.height,
      dpr: devicePixelRatio,
      selector,
    };
  },
  rectBySrc: function (src) {
    const el = [...document.images].find((i) => i.currentSrc === src || i.src === src);
    if (!el) return { error: 'no element for src' };
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, dpr: devicePixelRatio };
  },
};

async function runFn({ tabId, frameIds, world = 'ISOLATED', fn, args = [] }) {
  try {
    const [res] = await browser.scripting.executeScript({
      target: frameIds ? { tabId, frameIds } : { tabId },
      world,
      func: FNS[fn],
      args,
    });
    if (res.error) return { error: errText(res.error) };
    const value = res.result;
    if (value && value.buf instanceof ArrayBuffer) {
      const { buf, ...rest } = value;
      return { ...rest, bytes: buf.byteLength, sha256: await sha(buf) };
    }
    return value;
  } catch (e) {
    return { error: errText(e) };
  }
}

/** Route 4: captureVisibleTab, optionally a page rect at a scale; samples one pixel. */
async function capture({ windowId, rect, scale, probe }) {
  try {
    const opts = { format: 'png' };
    if (rect) opts.rect = rect;
    if (scale) opts.scale = scale;
    const url =
      windowId === undefined
        ? await browser.tabs.captureVisibleTab(opts)
        : await browser.tabs.captureVisibleTab(windowId, opts);
    const blob = await (await fetch(url)).blob();
    const bmp = await createImageBitmap(blob);
    let pixel = null;
    if (probe) {
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      const px = g.getImageData(Math.floor(bmp.width * probe.fx), Math.floor(bmp.height * probe.fy), 1, 1);
      pixel = Array.from(px.data);
    }
    return { width: bmp.width, height: bmp.height, bytes: blob.size, pixel };
  } catch (e) {
    return { error: errText(e) };
  }
}

/** All routes for the clicked image, run inside the menu click (activeTab is granted). */
async function acquire(info, tab) {
  const url = info.srcUrl;
  const frameIds = [info.frameId || 0];
  const out = { url, perms: await browser.permissions.getAll() };
  out.route1Main = await runFn({ tabId: tab.id, frameIds, world: 'MAIN', fn: 'fetchBytes', args: [url] });
  out.route1Isolated = await runFn({ tabId: tab.id, frameIds, fn: 'fetchBytes', args: [url] });
  out.route2Include = await doFetch({ url, credentials: 'include' });
  out.route2Omit = await doFetch({ url, credentials: 'omit' });
  const r = await runFn({ tabId: tab.id, frameIds, fn: 'rectBySrc', args: [url] });
  out.rect = r;
  if (r && !r.error) {
    const rect = { x: r.x, y: r.y, width: r.width, height: r.height };
    out.screenshot = await capture({ windowId: tab.windowId, rect, scale: r.dpr });
  }
  return out;
}

browser.runtime.onMessage.addListener((msg) => {
  switch (msg.op) {
    case 'ping':
      return Promise.resolve({ startedAt: STARTED });
    case 'fetch':
      return doFetch(msg);
    case 'exec':
      return runFn(msg);
    case 'capture':
      return capture(msg);
    case 'perms':
      return browser.permissions.getAll();
    case 'permsRemove':
      return browser.permissions.remove({ origins: msg.origins });
    case 'requestNoGesture':
      return browser.permissions.request({ origins: ['<all_urls>'] }).then(
        (v) => ({ value: v }),
        (e) => ({ error: errText(e) }),
      );
    case 'cookies':
      return browser.cookies
        .getAll({ url: msg.url, ...(msg.filter || {}) })
        .then((list) =>
          list.map((c) => ({ name: c.name, storeId: c.storeId, partitionKey: c.partitionKey || null, sameSite: c.sameSite })),
        );
    case 'tabs':
      return browser.tabs
        .query({})
        .then((t) => t.map((x) => ({ id: x.id, url: x.url, windowId: x.windowId, active: x.active, cookieStoreId: x.cookieStoreId })));
    case 'menuResults':
      return browser.storage.local.get(null);
    case 'clearResults':
      return browser.storage.local.clear();
  }
  return undefined;
});

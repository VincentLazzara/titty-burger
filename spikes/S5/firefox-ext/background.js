// S5 event-page checks: one request per site, sent as the production runner would
// (event-page fetch, user's cookies, no header changes). Edit LOTS to use current lots.
// run.mjs drives it through the e2e Firefox launcher; results.html is the manual path.
const LOTS = {
  hibid: { lotId: '321754869', url: 'https://hibid.com/lot/321754869/quilt' },
  liveauctioneers: {
    itemId: '241113952',
    url: 'https://www.liveauctioneers.com/item/241113952_rookwood-standard-glaze-pitcher-native-american-by-artus-van-briggle-1889-cincinnati-oh',
  },
  proxibid: {
    url: 'https://www.proxibid.com/Heavy-Construction-Equipment/Other-Construction-Equipment/Lot-Of-Approx-20-Assorted-Ceiling-Fans/lotInformation/103142036',
  },
};

const blockedMarkers = /Incapsula incident|Request unsuccessful|cf-chl|Just a moment|Access Denied|captcha/i;

async function head(res) {
  const text = await res.text();
  return { status: res.status, contentType: res.headers.get('content-type'), bytes: text.length, text };
}

async function hibid() {
  const body = await (await fetch(browser.runtime.getURL('hibid-getlotdetails.json'))).json();
  body.variables.lotId = LOTS.hibid.lotId;
  const r = await head(await fetch('https://hibid.com/graphql', {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  let fields = null;
  try {
    const lot = JSON.parse(r.text).data.lot.lot;
    const s = lot.lotState;
    fields = { lotNumber: lot.lotNumber, highBid: s.highBid, bidCount: s.bidCount, status: s.status, isClosed: s.isClosed,
      timeLeftSeconds: s.timeLeftSeconds, timeLeftTitle: s.timeLeftTitle, house: lot.auction.auctioneer.name,
      buyerPremium: lot.auction.buyerPremium, eventName: lot.auction.eventName };
  } catch (e) { fields = { parseError: String(e) }; }
  return { site: 'hibid', url: 'https://hibid.com/graphql', status: r.status, contentType: r.contentType, bytes: r.bytes,
    blocked: r.status >= 400 || blockedMarkers.test(r.text.slice(0, 3000)), fields };
}

function pageState(html) {
  const i = html.indexOf('window.__data=');
  if (i < 0) return null;
  const end = html.indexOf('</script>', i);
  const src = html.slice(i + 'window.__data='.length, end).replace(/;\s*window\.[\s\S]*$/, '').replace(/;\s*$/, '');
  return JSON.parse(src.replace(/([:[,])undefined(?=[,\]}])/g, '$1null'));
}

async function liveauctioneers() {
  const r = await head(await fetch(LOTS.liveauctioneers.url, { credentials: 'include' }));
  let fields = null;
  try {
    const doc = new DOMParser().parseFromString(r.text, 'text/html');
    const s = pageState(r.text);
    const item = s && s.itemSummary.byId[LOTS.liveauctioneers.itemId];
    fields = { title: doc.title, hasPageState: !!s, ldJson: doc.querySelectorAll('script[type="application/ld+json"]').length,
      item: item && { lotNumber: item.lotNumber, leadingBid: item.leadingBid, bidCount: item.bidCount, startPrice: item.startPrice,
        lowBidEstimate: item.lowBidEstimate, highBidEstimate: item.highBidEstimate, saleStartTs: item.saleStartTs,
        lotEndTimeEstimatedTs: item.lotEndTimeEstimatedTs, isLiveAuction: item.isLiveAuction, isSold: item.isSold,
        sellerName: item.sellerName, catalogTitle: item.catalogTitle } };
  } catch (e) { fields = { parseError: String(e) }; }
  return { site: 'liveauctioneers', url: LOTS.liveauctioneers.url, status: r.status, contentType: r.contentType, bytes: r.bytes,
    blocked: r.status >= 400 || /Incapsula incident|Request unsuccessful/i.test(r.text.slice(0, 3000)), fields };
}

async function proxibid() {
  const r = await head(await fetch(LOTS.proxibid.url, { credentials: 'include' }));
  const doc = new DOMParser().parseFromString(r.text, 'text/html');
  const num = (name) => { const m = r.text.match(new RegExp(name + '\\s*=\\s*(\\d+)')); return m ? Number(m[1]) : null; };
  const text = (sel) => { const el = doc.querySelector(sel); return el ? el.textContent.trim().slice(0, 90) : null; };
  return { site: 'proxibid', url: LOTS.proxibid.url, status: r.status, contentType: r.contentType, bytes: r.bytes,
    blocked: r.status >= 400 || /Incapsula incident|Request unsuccessful/i.test(r.text.slice(0, 3000)),
    fields: { title: text('h1.lotHeaderDescription'), lotNumber: text('#lotNumber'), bidWidget: !!doc.getElementById('BidWidget'),
      countdown: { days: num('MainDays'), hours: num('MainHours'), mins: num('MainMins'), secs: num('MainSecs') } } };
}

// Request and response headers of every request to the three sites: header values that a WAF
// can see (Origin, Sec-Fetch-*, User-Agent) and cookie names only (no values).
const SITE_URLS = ['https://hibid.com/*', 'https://www.liveauctioneers.com/*', 'https://www.proxibid.com/*'];
const COOKIE_DOMAINS = ['hibid.com', 'liveauctioneers.com', 'proxibid.com'];
const net = [];
let phase = 'idle';
const cookieNames = (value) => (value || '').split(/;\s*/).filter(Boolean).map((c) => c.split('=')[0]);
const header = (headers, name) => {
  const h = (headers || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : null;
};
const keep = (d) => d.tabId === -1 || d.type === 'main_frame';
const entry = (d) => {
  let e = net.find((x) => x.requestId === d.requestId && !x.done);
  if (!e) { e = { requestId: d.requestId, phase, tabId: d.tabId, type: d.type, method: d.method }; net.push(e); }
  e.url = d.url.slice(0, 120);
  return e;
};
browser.webRequest.onSendHeaders.addListener((d) => {
  if (!keep(d)) return;
  const h = d.requestHeaders;
  Object.assign(entry(d), {
    origin: header(h, 'origin'), referer: header(h, 'referer'), userAgent: header(h, 'user-agent'),
    secFetch: { site: header(h, 'sec-fetch-site'), mode: header(h, 'sec-fetch-mode'), dest: header(h, 'sec-fetch-dest') },
    cookieSent: cookieNames(header(h, 'cookie')),
  });
}, { urls: SITE_URLS }, ['requestHeaders']);
browser.webRequest.onHeadersReceived.addListener((d) => {
  if (!keep(d)) return;
  const h = d.responseHeaders;
  Object.assign(entry(d), {
    status: d.statusCode, server: header(h, 'server'), cfRay: !!header(h, 'cf-ray'), imperva: !!header(h, 'x-iinfo'),
    cdn: header(h, 'x-cdn'), setCookie: h.filter((x) => x.name.toLowerCase() === 'set-cookie')
      .flatMap((x) => x.value.split('\n')).map((v) => v.split('=')[0]),
  });
}, { urls: SITE_URLS }, ['responseHeaders']);
for (const ev of ['onCompleted', 'onErrorOccurred', 'onBeforeRedirect']) {
  browser.webRequest[ev].addListener((d) => {
    if (!keep(d)) return;
    const e = entry(d);
    if (d.redirectUrl) e.redirectTo = d.redirectUrl.slice(0, 120);
    if (d.error) e.error = d.error;
    e.done = true;
  }, { urls: SITE_URLS });
}

async function cookieJar() {
  const out = {};
  for (const domain of COOKIE_DOMAINS) {
    const all = await browser.cookies.getAll({ domain, partitionKey: {} });
    out[domain] = all.map((c) => `${c.name}${c.partitionKey ? ` [partition ${c.partitionKey.topLevelSite}]` : ''}`);
  }
  return out;
}

async function env() {
  return { ua: navigator.userAgent, permissions: await browser.permissions.getAll(),
    cookieConfig: (await browser.privacy.websites.cookieConfig.get({})).value };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function runAll(label = 'manual') {
  phase = `run ${label}`;
  const out = { label, at: new Date().toISOString(), ua: navigator.userAgent, cookiesBefore: await cookieJar(), results: [] };
  for (const check of [hibid, liveauctioneers, proxibid]) {
    try { out.results.push(await check()); } catch (e) { out.results.push({ site: check.name, error: String(e) }); }
    await pause(5000);
  }
  out.cookiesAfter = await cookieJar();
  out.net = net.filter((e) => e.phase === phase);
  phase = 'idle';
  await browser.storage.local.set({ last: out });
  console.log('S5 results', JSON.stringify(out, null, 1));
  return out;
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg === 'run') return runAll();
  if (msg && msg.cmd === 'run') return runAll(msg.label);
  if (msg && msg.cmd === 'env') return env();
  if (msg && msg.cmd === 'cookies') return cookieJar();
  if (msg && msg.cmd === 'phase') { phase = msg.phase; return Promise.resolve(phase); }
  if (msg && msg.cmd === 'net') return Promise.resolve(net.filter((e) => e.phase === msg.phase));
  return undefined;
});
browser.action.onClicked.addListener(() => browser.tabs.create({ url: browser.runtime.getURL('results.html') }));

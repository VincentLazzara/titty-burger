// vitest:adapter_proxibid (WP-4.6). Fixtures in fixtures/proxibid/ were recorded on 2026-10-12 in a
// hidden WKWebView: `page` cases are the rendered DOM (open-page capture), `refresh` cases are the
// server HTML that fetch() returned (unattended check). See each case.json description.

import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdapterError, canRefresh, ids, match, parse, refresh, type Fetcher } from './index';
import type { ListingResult } from './listing';
import { lotIdFromUrl } from './proxibid';
import { validateListing } from './validate';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);
const FIXTURES = new URL('./fixtures/proxibid/', import.meta.url);

type Case = {
  name: string;
  html: string;
  url: string;
  time_zone: string;
  mode: 'page' | 'refresh';
  now: string;
  response_at?: string | null;
  response_url?: string;
  status?: number;
  expected?: ListingResult;
  expected_error?: { code: string; adapter: string };
};
const CASES: Case[] = readdirSync(FIXTURES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => ({
    ...JSON.parse(readFileSync(new URL(`${d.name}/case.json`, FIXTURES), 'utf8')),
    name: d.name,
    html: readFileSync(new URL(`${d.name}/page.html`, FIXTURES), 'utf8'),
  }));
const byName = (name: string) => CASES.find((c) => c.name === name)!;
const PAGES = CASES.filter((c) => c.mode === 'page');
const FETCHED = CASES.filter((c) => c.mode === 'refresh' && c.expected);

/** A live document as a content script or WKWebView sees it; `responseAt` sets its navigation. */
function liveDoc(html: string, url: string, responseAt?: string | null): Document {
  const window = new JSDOM(html, { url }).window;
  if (responseAt) {
    const at = Date.parse(responseAt);
    const nav = [{ responseStart: 480 }];
    Object.defineProperty(window, 'performance', {
      value: {
        timeOrigin: at - 480,
        getEntriesByType: (t: string) => (t === 'navigation' ? nav : []),
      },
    });
  }
  return window.document;
}

const opts = (c: Case, now = c.now) => ({ now: new Date(now), timeZone: c.time_zone });

function served(html: string, status = 200, url = ''): Fetcher {
  return vi.fn(async (u: string) => ({
    ok: status < 300,
    status,
    url: url || u,
    text: async () => html,
  }));
}

/** Every reported text, amount and image appears in the recorded page: nothing is invented. */
function assertFromPage(r: ListingResult, html: string): void {
  const doc = new JSDOM(html).window.document;
  const hay = [html, doc.documentElement.textContent ?? '']
    .join('\n')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const has = (s: string) => expect(hay.includes(s.toLowerCase()), s).toBe(true);
  const a = r.auction!;
  for (const s of [r.title, r.listing_id, a.house, a.auction_title, a.lot_number]) if (s) has(s);
  // The Next.js page gives the address in parts (street, city, state, postal code).
  a.pickup_location?.split(/,? /).forEach(has);
  for (const m of [a.current_bid, a.starting_bid])
    if (m) expect([m.amount.toFixed(2), String(m.amount)].some((f) => hay.includes(f))).toBe(true);
  r.images.forEach((u) => expect(html.includes(u), u).toBe(true));
  if (a.buyers_premium_pct !== null) has(`${a.buyers_premium_pct}%`);
}

beforeAll(() => vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser));
afterAll(() => vi.unstubAllGlobals());

describe('adapter_proxibid: registry', () => {
  it('is registered and matches lot pages in all URL forms', () => {
    expect(ids).toContain('proxibid');
    for (const c of CASES) expect(match(c.url), c.name).toBe('proxibid');
    for (const url of [
      'https://www.proxibid.com/asp/LotDetail.asp?lid=103133704',
      'https://proxibid.com/lotinformation/103142036/lot-of-approx-20-assorted-ceiling-fans',
    ])
      expect(match(url), url).toBe('proxibid');
    expect(canRefresh(byName('fetch_timed_open').url)).toBe(true);
    expect(lotIdFromUrl(new URL(byName('fetch_live_high_bid').url))).toBe('103133704');
  });

  it('leaves other Proxibid pages to the generic parser', () => {
    for (const url of [
      'https://www.proxibid.com/',
      'https://www.proxibid.com/asp/catalog.asp?aid=301854',
      'https://www.proxibid.com/Kiko-Auctioneers/x/event-catalog/301460',
      'https://www.proxibid.com/asp/LotDetail.asp?lid=abc',
      'https://proxibid.com.evil.test/lotinformation/1/x',
    ])
      expect(match(url), url).toBeNull();
  });
});

describe('adapter_proxibid: open page', () => {
  it.each(PAGES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const onFallback = vi.fn();
    const r = parse(liveDoc(c.html, c.url, c.response_at), c.url, { ...opts(c), onFallback });
    expect(onFallback).not.toHaveBeenCalled();
    expect(r).toEqual(c.expected);
    expect(ajv(r), JSON.stringify(ajv.errors)).toBe(true);
    expect(validateListing(r)).toEqual([]);
    assertFromPage(r, c.html);
  });

  it('counts from the page load, not from capture time, on a tab left open', () => {
    const c = byName('page_live_high_bid');
    const later = new Date(Date.parse(c.now) + 3 * 3600_000).toISOString();
    const r = parse(liveDoc(c.html, c.url, c.response_at), c.url, opts(c, later));
    expect(r.auction!.starts_at).toBe('2026-10-14T14:00:00Z');
  });

  it('a live page and a fetch of the same lot agree (two loads, 15 min apart)', () => {
    expect(byName('page_live_high_bid').expected!.auction).toEqual(
      byName('fetch_live_high_bid').expected!.auction,
    );
  });

  it('reports an opening bid as the starting bid, never as the current bid', () => {
    const a = byName('page_live_opening_bid').expected!.auction!;
    expect(a.current_bid).toBeNull();
    expect(a.starting_bid).toEqual({ amount: 5, currency: 'USD' });
  });

  it('does not turn a display with days into an end time', () => {
    expect(byName('page_timed_days_left').expected!.auction!.ends_at).toBeNull();
  });

  it('uses the shown hours and minutes as a lower bound on the end', () => {
    // The fetch of this lot 23 s later gave LotTimeRem 10115 s: the end is 2026-10-13T00:18:00Z.
    const ends = Date.parse(byName('page_timed_hours_left').expected!.auction!.ends_at!);
    expect(Date.parse('2026-10-13T00:18:00Z') - ends).toBeGreaterThanOrEqual(0);
    expect(Date.parse('2026-10-13T00:18:00Z') - ends).toBeLessThan(60_000);
  });

  it('ignores the hidden "PASSED" and "Reserve Not Met" templates of open lots', () => {
    for (const c of PAGES.filter((p) => p.html.includes('This lot was not sold')))
      expect(c.expected!.auction!.status, c.name).not.toBe('closed');
  });

  it('reads the currency the page states, not a default', () => {
    const c = byName('fetch_timed_open');
    const cad = c.html.replace(/>USD</g, '>CAD<').replace(/value="USD"/g, 'value="CAD"');
    const doc = new JSDOM(cad, { url: c.url }).window.document;
    expect(parse(doc, c.url, opts(c)).auction!.current_bid).toEqual({
      amount: 1.25,
      currency: 'CAD',
    });
  });
});

describe('adapter_proxibid: refresh(url, fetcher)', () => {
  it.each(FETCHED.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const fetcher = served(c.html, c.status, c.response_url);
    const r = await refresh(c.url, fetcher, opts(c));
    expect(fetcher).toHaveBeenCalledWith(c.url);
    expect(r).toEqual(c.expected);
    expect(validateListing(r)).toEqual([]);
    assertFromPage(r, c.html);
  });

  it('takes the lot end from the lot countdown, not the auction countdown', async () => {
    // The same lot in the Next.js page states lotEndDate 22:33Z; MainDays... ends at 22:57Z.
    const fetched = byName('fetch_timed_open').expected!.auction!;
    expect(fetched.ends_at).toBe('2026-10-13T22:33:00Z');
    expect(byName('page_next_open').expected!.auction!.ends_at).toBe(fetched.ends_at);
  });

  it('reports a closed lot after the redirect to the closed-lot page', () => {
    const a = byName('fetch_closed_redirect').expected!.auction!;
    expect(a.status).toBe('closed');
    expect(a.current_bid).toEqual({ amount: 30, currency: 'USD' });
  });
});

describe('adapter_proxibid: challenge and block pages', () => {
  const challenge = byName('challenge_imperva_synthetic');
  const BLOCK = `<html><head><title>Access Denied</title></head><body><h1>Access denied</h1>
    <p>Error 16. This request was blocked by our security service.</p></body></html>`;
  const SCRIPT_CHECK = `<html><head><title>Pardon Our Interruption</title>
    <script src="/_Incapsula_Resource?SWJIYLWA=719d34d31c8e3a6e6fffd425f7e032f3"></script></head>
    <body><p>Please enable JavaScript and cookies</p></body></html>`;

  it('capture throws the challenge and never falls back to an empty generic listing', () => {
    const onFallback = vi.fn();
    const doc = liveDoc(challenge.html, challenge.url);
    let error: unknown;
    try {
      parse(doc, challenge.url, { ...opts(challenge), onFallback });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).toJSON()).toMatchObject(challenge.expected_error!);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('refresh reports challenge or blocked at any HTTP status', async () => {
    const url = challenge.url;
    await expect(refresh(url, served(challenge.html), opts(challenge))).rejects.toMatchObject({
      code: 'challenge',
      adapter: 'proxibid',
    });
    await expect(refresh(url, served(challenge.html, 403))).rejects.toMatchObject({
      code: 'challenge',
      status: 403,
    });
    await expect(refresh(url, served(SCRIPT_CHECK))).rejects.toMatchObject({ code: 'challenge' });
    await expect(refresh(url, served(BLOCK, 403))).rejects.toMatchObject({
      code: 'blocked',
      status: 403,
    });
    await expect(refresh(url, served(BLOCK))).rejects.toMatchObject({ code: 'blocked' });
  });

  it('keeps other failures apart: HTTP, network, and a page that is not a lot', async () => {
    const url = challenge.url;
    await expect(refresh(url, served('', 503))).rejects.toMatchObject({
      code: 'http',
      status: 503,
    });
    const offline: Fetcher = async () => {
      throw new TypeError('NetworkError');
    };
    await expect(refresh(url, offline)).rejects.toMatchObject({ code: 'network' });
    await expect(refresh(url, served('<html><h1>Oops</h1></html>'))).rejects.toMatchObject({
      code: 'adapter',
    });
  });

  it('does not take the Imperva script that every page loads, or a sign-in captcha, for a check', async () => {
    // Recorded pages carry this script; a page that is not a lot is `adapter` (generic fallback).
    const page = `<html><head><title>Lot not found | Proxibid</title>
      <script src="/_Incapsula_Resource?SWJIYLWA=719d34d31c8e3a6e6fffd425f7e032f3&ns=2"></script></head>
      <body><noscript>Please enable JavaScript and cookies</noscript><h1>Lot not found</h1>
      <form><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x"></iframe></form>
      <p>${'Browse live and timed auctions. '.repeat(80)}</p></body></html>`;
    await expect(refresh(challenge.url, served(page))).rejects.toMatchObject({ code: 'adapter' });
    for (const c of CASES.filter(
      (x) => x.mode === 'page' && x.html.includes('_Incapsula_Resource'),
    ))
      expect(c.expected, c.name).toBeTruthy();
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { GET_LOT_DETAILS } from './hibid_query';
import {
  AdapterError,
  canRefresh,
  match,
  parse,
  refresh,
  type Fetcher,
  type ListingResult,
  type RunOptions,
} from './index';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const validate = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);
const FIXTURES = new URL('./fixtures/hibid/', import.meta.url);

type Recorded = { method: string; url: string; status: number; request_body: Obj; body: Obj };
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Case = {
  name: string;
  description: string;
  url: string;
  time_zone: string;
  /** Capture from page.html, recorded at `now`. */
  now?: string;
  expected?: ListingResult;
  /** Refresh answered with the first recorded response, received at `now`. */
  refresh: { now: string; expected: ListingResult };
  html: string | null;
  responses: Recorded[];
};

const read = (dir: URL, file: string) => {
  try {
    return readFileSync(new URL(file, dir), 'utf8');
  } catch {
    return null;
  }
};
const CASES: Case[] = readdirSync(FIXTURES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const dir = new URL(`${d.name}/`, FIXTURES);
    return {
      ...JSON.parse(read(dir, 'case.json')!),
      name: d.name,
      html: read(dir, 'page.html'),
      responses: JSON.parse(read(dir, 'responses.json') ?? '[]'),
    };
  });
const byName = (name: string) => CASES.find((c) => c.name === name)!;

const dom = (html: string, url: string) => new JSDOM(html, { url }).window.document;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** A LotSearchLotOnly lot has the shape of GetLotDetails' lot; wrap it as that response. */
function lotResponse(body: Obj): Obj {
  const found = body.data?.lotSearch?.pagedResults?.results?.[0];
  return found ? { data: { lot: { accessability: 'ACCESSIBLE', lot: found } } } : body;
}

function answer(body: unknown, status = 200) {
  return vi.fn<Fetcher>(async (url) => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }));
}

function capture(c: Case, opts: RunOptions = {}): ListingResult {
  const onFallback = vi.fn();
  const r = parse(dom(c.html!, c.url), c.url, {
    now: new Date(c.now!),
    timeZone: c.time_zone,
    onFallback,
    ...opts,
  });
  expect(onFallback, c.name).not.toHaveBeenCalled();
  return r;
}

async function check(c: Case, body: Obj = lotResponse(c.responses[0].body), opts: RunOptions = {}) {
  const fetcher = answer(body);
  const r = await refresh(c.url, fetcher, {
    now: new Date(c.refresh.now),
    timeZone: c.time_zone,
    ...opts,
  });
  return { r, fetcher };
}

const captured = CASES.filter((c) => c.html !== null && c.expected);

describe('adapter_hibid: recorded pages', () => {
  it('has the recorded cases', () => {
    expect(CASES.map((c) => c.name).sort()).toEqual([
      'closed_after_extension',
      'closed_lot',
      'closing_lot',
      'closing_state',
      'no_bids_from_catalog',
      'soft_close_extension',
      'timed_lot',
    ]);
  });

  it.each(captured.map((c) => [c.name, c]))('captures %s from the page', (_n, c) => {
    const r = capture(c);
    expect(r).toEqual(c.expected);
    expect(validate(r), JSON.stringify(validate.errors)).toBe(true);
  });

  it.each(CASES.map((c) => [c.name, c]))('refreshes %s through GetLotDetails', async (_n, c) => {
    const { r, fetcher } = await check(c);
    expect(r).toEqual(c.refresh.expected);
    expect(validate(r), JSON.stringify(validate.errors)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(new URL('/graphql', c.url).href);
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    const lotId = /\/lot\/(\d+)/.exec(c.url)![1];
    expect(JSON.parse(init!.body!)).toEqual({
      operationName: 'GetLotDetails',
      variables: { countAsView: false, lotId },
      query: GET_LOT_DETAILS,
    });
  });

  it('sends the GetLotDetails query text that the recorded pages sent', () => {
    // The page asks with countAsView true once per visit (server render, or the client after a
    // move from the catalog) and false otherwise; refresh always sends false (checked above).
    const sent = CASES.flatMap((c) => c.responses)
      .map((r) => r.request_body)
      .filter((b) => b.operationName === 'GetLotDetails');
    expect(sent.length).toBeGreaterThanOrEqual(4);
    for (const b of sent) expect(b.query).toBe(GET_LOT_DETAILS);
  });

  it('capture and refresh of the same page load agree', async () => {
    for (const c of captured) {
      const { r } = await check(c);
      expect(capture(c), c.name).toEqual(r);
    }
  });

  it('reads stated times as US Eastern time, whatever the host time zone', async () => {
    for (const c of captured) {
      for (const timeZone of ['Asia/Tokyo', 'America/Los_Angeles', 'UTC']) {
        expect(capture(c, { timeZone }).auction, `${c.name} ${timeZone}`).toEqual(
          c.expected!.auction,
        );
        const { r } = await check(c, undefined, { timeZone });
        expect(r.auction?.ends_at, c.name).toBe(c.refresh.expected.auction?.ends_at);
      }
    }
  });

  it('reports only values that are in the recording', () => {
    for (const c of CASES) {
      const hay = JSON.stringify(c.responses) + (c.html ?? '');
      const has = (s: string) => expect(hay.includes(s), `${c.name}: ${s}`).toBe(true);
      for (const r of [c.expected, c.refresh.expected]) {
        if (!r) continue;
        const a = r.auction!;
        for (const s of [r.title, a.lot_number, a.house, a.auction_title, r.listing_id])
          if (s) has(JSON.stringify(s).slice(1, -1));
        if (a.current_bid) has(`"highBid":${a.current_bid.amount}`);
        for (const u of r.images) has(u.split('checksum=')[1]);
      }
    }
  });
});

describe('adapter_hibid: acceptance', () => {
  it('timed lot: bid, bid count, close time, house, auction, location and premium', async () => {
    const c = byName('timed_lot');
    const a = capture(c).auction!;
    expect(a).toMatchObject({
      kind: 'timed',
      status: 'open',
      lot_number: '396',
      house: 'United Country Burke Auction and Realty',
      auction_title: 'Leffler Estate Auction',
      current_bid: { amount: 140, currency: 'USD' },
      bid_count: 46,
      ends_at: '2026-10-13T00:11:10Z',
      tz_assumed: false,
      buyers_premium_pct: 12,
      pickup_location: '12317 N. Hwy 49, Willow Hill, IL 62480',
      parent_url: 'https://hibid.com/catalog/778664',
    });
    expect((await check(c)).r.auction).toEqual(a);
  });

  it('closing lot: minutes before the close, and in HiBid\'s "Closing.." state', async () => {
    const c = byName('closing_lot');
    const { r } = await check(c);
    const left = Date.parse(r.auction!.ends_at!) - Date.parse(c.refresh.now);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(5 * 60_000);
    expect(r.auction).toMatchObject({ status: 'open', bid_count: 15, buyers_premium_pct: 23 });

    const s = byName('closing_state');
    const closing = (await check(s)).r.auction!;
    expect(closing.status).toBe('closing');
    expect(closing.current_bid).toEqual({ amount: 310, currency: null });
    expect(Date.parse(closing.ends_at!)).toBeLessThan(Date.parse(s.refresh.now));
  });

  it('closed lot: status closed; hidden results are unknown, not 0', async () => {
    const c = byName('closed_lot');
    for (const r of [capture(c), (await check(c)).r]) {
      expect(r.auction).toMatchObject({
        status: 'closed',
        current_bid: null,
        bid_count: null,
        ends_at: '2026-10-12T21:17:30Z',
      });
      expect(r.missing).toEqual(
        expect.arrayContaining(['auction.current_bid', 'auction.bid_count']),
      );
    }
    // A house that shows results: the price realized is the final bid.
    const shown = byName('closed_after_extension');
    for (const r of [capture(shown), (await check(shown)).r])
      expect(r.auction).toMatchObject({
        status: 'closed',
        current_bid: { amount: 140, currency: 'USD' },
        bid_count: 41,
      });
  });

  it('soft-close extension: refresh moves the close time and reports closing', async () => {
    const before = (await check(byName('closing_lot'))).r.auction!;
    const after = (await check(byName('soft_close_extension'))).r.auction!;
    expect(Date.parse(after.ends_at!) - Date.parse(before.ends_at!)).toBe(60_000);
    expect(before.status).toBe('open');
    expect(after.status).toBe('closing');
    // Recorded: after the close, biddingExtended stays true and the stated time is the moved close.
    const closed = (await check(byName('closed_after_extension'))).r.auction!;
    expect(closed).toMatchObject({ status: 'closed', ends_at: '2026-10-12T21:19:40Z' });
  });

  it('missing fields are reported as missing, never invented', async () => {
    const c = byName('no_bids_from_catalog');
    const r = capture(c);
    expect(r.auction!.bid_count).toBe(0);
    expect(r.auction!.current_bid).toBeNull();
    expect(r.missing).toEqual([
      'price',
      'condition',
      'variant',
      'auction.starts_at',
      'auction.current_bid',
      'auction.starting_bid',
      'auction.estimate_low',
      'auction.estimate_high',
    ]);
    // The auction values come from the parent catalog page's data in the cache.
    expect(r.auction).toMatchObject({
      house: 'United Country Burke Auction and Realty',
      auction_title: 'Leffler Estate Auction',
      buyers_premium_pct: 12,
      parent_url: 'https://hibid.com/catalog/778664',
    });

    const s = (await check(byName('closing_state'))).r;
    expect(s.missing).toEqual(
      expect.arrayContaining([
        'shop',
        'auction.kind',
        'auction.house',
        'auction.auction_title',
        'auction.current_bid.currency',
        'auction.buyers_premium_pct',
        'auction.pickup_location',
      ]),
    );
    expect(s.auction!.parent_url).toBeNull();
  });

  it('reads the rendered markup when the page has no cache', () => {
    for (const c of captured) {
      const doc = dom(c.html!, c.url);
      doc.getElementById('hibid-state')!.remove();
      const onFallback = vi.fn();
      const r = parse(doc, c.url, { now: new Date(c.now!), timeZone: c.time_zone, onFallback });
      expect(onFallback).not.toHaveBeenCalled();
      // The markup does not show a premium that the auction gives only as a rate.
      const text = c.responses[0].body.data.lot.lot.auction.buyerPremium;
      const premium = text ? c.expected!.auction!.buyers_premium_pct : null;
      const auction = { ...c.expected!.auction!, buyers_premium_pct: premium };
      const missing = c.expected!.missing.concat(
        premium === null ? ['auction.buyers_premium_pct'] : [],
      );
      expect(r, c.name).toEqual({ ...c.expected, auction, missing: expect.any(Array) });
      expect([...r.missing].sort(), c.name).toEqual([...new Set(missing)].sort());
    }
  });
});

describe('adapter_hibid: matching, requests and failures', () => {
  const c = byName('timed_lot');
  const ok = lotResponse(c.responses[0].body);

  it('matches lot pages on hibid.com and its subdomains only', () => {
    expect(match('https://hibid.com/lot/322566408/kitchenaid-mixer-with-cover')).toBe('hibid');
    expect(match('https://www.hibid.com/lot/322566408')).toBe('hibid');
    expect(match('https://ca.hibid.com/lot/322566408/x?ref=catalog')).toBe('hibid');
    expect(match('https://hibid.com/catalog/778664/leffler-estate-auction')).toBeNull();
    expect(match('https://nothibid.com/lot/1')).toBeNull();
    expect(canRefresh(c.url)).toBe(true);
  });

  it('posts to the fixture host when a debug alias maps it to hibid', async () => {
    const fetcher = answer(ok);
    const url = 'http://127.0.0.1:8123/lot/322566408/kitchenaid-mixer-with-cover';
    const r = await refresh(url, fetcher, {
      now: new Date(c.refresh.now),
      aliases: { '127.0.0.1:8123': 'hibid' },
    });
    expect(fetcher.mock.calls[0][0]).toBe('http://127.0.0.1:8123/graphql');
    expect(r.auction!.parent_url).toBe('http://127.0.0.1:8123/catalog/778664');
  });

  it('turns a refused or bad response into an AdapterError', async () => {
    const fail = async (body: unknown, status = 200) => {
      const e = await refresh(c.url, answer(body, status)).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(AdapterError);
      return (e as AdapterError).toJSON();
    };
    // S5: Cloudflare answers 403 {} to clients it does not accept.
    expect(await fail('{}', 403)).toMatchObject({ code: 'blocked', adapter: 'hibid', status: 403 });
    expect(await fail('{}', 429)).toMatchObject({ code: 'blocked', status: 429 });
    const check = '<!DOCTYPE html><title>Just a moment...</title><div id="cf-chl-widget"></div>';
    expect(await fail(check, 403)).toMatchObject({ code: 'challenge', status: 403 });
    expect(await fail(check)).toMatchObject({ code: 'challenge', status: 200 });
    expect(
      await fail('<html><title>Attention Required! | Cloudflare</title></html>'),
    ).toMatchObject({ code: 'blocked' });
    expect(await fail('{}', 502)).toMatchObject({ code: 'http', status: 502 });
    expect(await fail('upstream reset')).toMatchObject({
      code: 'adapter',
      message: 'The GraphQL response is not JSON',
    });
    expect(await fail({ errors: [{ message: 'Cannot query field "x"' }] })).toMatchObject({
      code: 'adapter',
      details: ['Cannot query field "x"'],
    });
    expect(await fail({ data: { lot: { accessability: 'NOT_FOUND', lot: null } } })).toMatchObject({
      code: 'adapter',
      message: 'Lot 322566408 is not available (NOT_FOUND)',
    });
    const other = clone(ok);
    other.data.lot.lot.id = 1;
    expect(await fail(other)).toMatchObject({ code: 'adapter', message: /lot 1, not 322566408/ });
    const network = await refresh(c.url, async () =>
      Promise.reject(new TypeError('offline')),
    ).catch((x: AdapterError) => x.toJSON());
    expect(network).toMatchObject({ code: 'network', adapter: 'hibid' });
  });

  it('falls back to the generic parser when the page has no lot data, and keeps the site', () => {
    const onFallback = vi.fn();
    const r = parse(dom('<title>HiBid</title>', c.url), c.url, { onFallback });
    expect(r).toMatchObject({ site: 'hibid', source: 'adapter:generic' });
    expect(onFallback.mock.calls[0][0]).toMatchObject({ code: 'adapter', adapter: 'hibid' });
  });
});

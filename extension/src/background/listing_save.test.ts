// vitest:listing_save (WP-2.14, SHOP-01, TEST-06): "Save item" rows from a ListingResult, the same
// fields as SaverCore ListingRows.swift; a page with no read still makes an item; corrections are
// checked and go to user_overrides (auctions) or the product column; the server accepts the rows.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from '../adapters';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import {
  auctionCreate,
  correctionValue,
  correctListing,
  itemType,
  listingView,
  productRow,
  writeListing,
  type PageRead,
} from './listing_save';

const FIXTURES = new URL('../adapters/fixtures/generic/', import.meta.url);
const NOW = new Date('2026-10-12T15:00:00.000Z');

function fixtureRead(name: string): PageRead {
  const dir = new URL(`${name}/`, FIXTURES);
  const c = JSON.parse(readFileSync(new URL('case.json', dir), 'utf8')) as {
    url: string;
    time_zone: string;
  };
  const doc = new JSDOM(readFileSync(new URL('page.html', dir), 'utf8'), { url: c.url }).window
    .document;
  return {
    result: parse(doc, c.url, { now: NOW, timeZone: c.time_zone }),
    site: 'generic',
    problem: null,
  };
}

describe('Save item rows', () => {
  it('maps an auction lot without an end time; unknown values stay absent', () => {
    const read = fixtureRead('auction_missing_end_time');
    expect(itemType(read)).toBe('auction');
    expect(productRow(read)).toEqual({ site: 'generic', shop: 'Riverbend Auctions' });
    expect(auctionCreate(read, NOW)).toEqual({
      lot_number: '5512',
      pickup_location: 'Riverbend warehouse, Dock 2',
      observed_current_bid: 35,
      observed_bid_count: 4,
      observed_status: 'open',
      observed_at: NOW.toISOString(),
      observed_by: 'capture',
    });
  });

  it('writes times in the wire form with tz_assumed, and the first stated currency', () => {
    const read = fixtureRead('auction_no_zone');
    const row = auctionCreate(read, NOW);
    const a = read.result!.auction!;
    expect(a.ends_at).not.toBeNull();
    expect(row.observed_ends_at).toBe(new Date(a.ends_at!).toISOString());
    expect(row.observed_tz_assumed).toBe(true);
    const complete = auctionCreate(fixtureRead('auction_complete'), NOW);
    expect(complete.observed_tz_assumed).toBe(false);
    expect(typeof complete.currency).toBe('string');
  });

  it('maps a product with price and currency, and no auction row', () => {
    const read = fixtureRead('jsonld_product_complete');
    expect(itemType(read)).toBe('product');
    const r = read.result!;
    expect(productRow(read)).toMatchObject({
      site: 'generic',
      price: r.price!.amount,
      currency: r.price!.currency,
    });
  });

  it('saves an item from a page that could not be read, typed by the matching site', () => {
    const challenge: PageRead = { result: null, site: 'hibid', problem: 'challenge' };
    expect(itemType(challenge)).toBe('auction');
    expect(productRow(challenge)).toEqual({ site: 'hibid' });
    expect(auctionCreate(challenge, NOW)).toEqual({
      refresh_capability: 'unattended',
      observed_status: 'unknown',
    });
    const unknown: PageRead = { result: null, site: 'generic', problem: 'no_access' };
    expect(itemType(unknown)).toBe('product');
    expect(auctionCreate({ ...unknown, site: 'amazon' }, NOW).refresh_capability).toBe(
      'visit_only',
    );
  });

  it('saves a BidWrangler lot as an auction with its house color, checked unattended', () => {
    const url = 'https://bid.enlistedauctions.com/ui/auctions/172903/26890142';
    const html = readFileSync(
      new URL('../adapters/fixtures/bidwrangler/open_one_bid/page.html', import.meta.url),
      'utf8',
    );
    const doc = new JSDOM(html, { url }).window.document;
    const read: PageRead = {
      result: parse(doc, url, { now: NOW, timeZone: 'America/New_York' }),
      site: 'bidwrangler',
      problem: null,
    };
    expect(itemType(read)).toBe('auction');
    expect(itemType({ result: null, site: 'bidwrangler', problem: 'no_access' })).toBe('auction');
    expect(auctionCreate(read, NOW)).toMatchObject({
      refresh_capability: 'unattended',
      house: 'Enlisted Auctions',
      house_color: '#be1e2e',
      auction_title: 'Blue Ridge Gallery #1197',
      observed_current_bid: 5,
      currency: 'USD',
      observed_ends_at: '2026-11-10T01:52:00.000Z',
      observed_status: 'open',
    });
  });

  it('checks correction values', () => {
    expect(correctionValue('time', '2026-10-20T19:00:00-05:00')).toBe('2026-10-21T00:00:00.000Z');
    expect(correctionValue('money', '35.456')).toBe(35.46);
    expect(correctionValue('int', 4)).toBe(4);
    expect(correctionValue('text', '  Dock 2 ')).toBe('Dock 2');
    for (const [type, value] of [
      ['time', 'next week'],
      ['money', -1],
      ['money', 'abc'],
      ['int', 2.5],
      ['text', '   '],
    ] as const) {
      expect(() => correctionValue(type, value)).toThrow();
    }
  });
});

describe('Save item on the local stack', () => {
  const stack = new TestStack();
  let user: ScenarioUser;
  beforeAll(async () => {
    user = await stack.createUser('save-item');
  });
  afterAll(async () => {
    if (user) await stack.deleteUser(user.id).catch(() => undefined);
  });

  it('pushes the auction rows; an end-time correction is stored as an override, observed stays null', async () => {
    const dev = new SimDevice(stack, 'firefox-item', 'firefox');
    const account = await dev.install.signInWithPassword(user.email, user.password);
    const read = fixtureRead('auction_missing_end_time');
    const itemId = uuid7();
    await account.store.transaction(async () => {
      await account.write('items', itemId, {
        type: itemType(read),
        title: read.result!.title,
        source_url: read.result!.url,
        source_domain: 'auctions.riverbend.example',
      });
      await writeListing(account, itemId, read, NOW);
    });
    const before = await listingView(account, itemId);
    expect(before?.fields.find((f) => f.key === 'ends_at')).toMatchObject({
      value: null,
      edited: false,
    });
    expect(before?.fields.find((f) => f.key === 'current_bid')).toMatchObject({
      value: 35,
      currency: null,
    });
    await correctListing(account, itemId, 'ends_at', '2026-10-20T19:00:00-05:00');
    await expect(correctListing(account, itemId, 'price', 10)).rejects.toThrow();
    await account.sync();
    expect(await account.store.outbox()).toEqual([]);

    const [row] = await stack.select('auction_details', { id: `eq.${itemId}` });
    expect(row).toMatchObject({
      lot_number: '5512',
      observed_ends_at: null,
      observed_current_bid: 35,
      observed_bid_count: 4,
      observed_status: 'open',
      observed_by: 'capture',
      user_overrides: { ends_at: '2026-10-21T00:00:00.000Z' },
    });
    const [product] = await stack.select('product_details', { id: `eq.${itemId}` });
    expect(product).toMatchObject({ site: 'generic', shop: 'Riverbend Auctions', price: null });
    const after = await listingView(account, itemId);
    expect(after?.fields.find((f) => f.key === 'ends_at')).toMatchObject({
      value: '2026-10-21T00:00:00.000Z',
      edited: true,
      tzAssumed: false,
    });
    dev.install.close();
  }, 60_000);
});

// vitest:amazon_visits (WP-4.7, 05 "Amazon and Keepa"): with the switch on and Amazon access given,
// the open page of a saved Amazon item becomes one `visit` report on its product_details row; the
// server stores the price observation and seen_price. Pages of other products, deleted items,
// reloads with the same price and messages from elsewhere record nothing. Runs on the local stack.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAmazon } from '../adapters/amazon';
import type { ListingResult } from '../adapters/listing';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import {
  AMAZON_ORIGINS,
  AmazonVisits,
  isNewVisit,
  PRODUCT_MATCHES,
  REPEAT_MS,
  VISIT_LOG_KEY,
  VISITS_KEY,
  visitObservation,
  type VisitApi,
} from './amazon_visits';
import type { Logger } from './log';

const EXT = 'saver@test';
const PAGE = 'variant_color_size';
const fixture = (name: string) =>
  readFileSync(new URL(`../adapters/fixtures/amazon/${name}`, import.meta.url), 'utf8');
const { url: URL_ } = JSON.parse(fixture(`${PAGE}/case.json`)) as { url: string };
const RESULT: ListingResult = parseAmazon(
  new JSDOM(fixture(`${PAGE}/page.html`), { url: URL_ }).window.document,
  URL_,
);
const ASIN = 'B09B8V1LZ3';

const stack = new TestStack();
let user: ScenarioUser;
let dev: SimDevice;
let account: Account;

class FakeApi implements VisitApi {
  values: Record<string, unknown> = {};
  access = true;
  registered: readonly string[] | null | undefined;
  extensionId = () => EXT;
  granted = async (origins: readonly string[]) => this.access && origins.length > 0;
  read = async (key: string) => this.values[key];
  write = async (key: string, value: unknown) => {
    this.values[key] = structuredClone(value);
  };
  register = async (matches: readonly string[] | null) => {
    this.registered = matches;
  };
}

const log: Logger = { log: () => undefined };
let clock = Date.parse('2026-10-12T23:30:00Z');

function visits(api: FakeApi, synced: { n: number } = { n: 0 }): AmazonVisits {
  return new AmazonVisits({
    install: async () => dev.install,
    log,
    sync: () => void synced.n++,
    now: () => clock,
    api,
  });
}

function tab(url = URL_, extra: Partial<browser.runtime.MessageSender> = {}) {
  return { id: EXT, url, frameId: 0, tab: { id: 7 } as browser.tabs.Tab, ...extra };
}

async function product(asin: string): Promise<string> {
  const id = uuid7();
  await account.write('items', id, {
    type: 'product',
    title: 'Echo Dot',
    source_url: `https://www.amazon.com/dp/${asin}`,
  });
  await account.write('product_details', id, {
    site: 'amazon',
    listing_id: asin,
    price: 99.99,
    currency: 'USD',
  });
  return id;
}

async function reports(itemId: string) {
  return (await account.store.outboxFor('product_details', itemId)).filter(
    (o) => o.op === 'report',
  );
}

beforeAll(async () => {
  user = await stack.createUser('amazon-visits');
  dev = new SimDevice(stack, 'firefox-visits', 'firefox');
  account = await dev.install.signInWithPassword(user.email, user.password);
}, 60_000);

afterAll(async () => {
  dev?.install.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

describe('amazon_visits: rules', () => {
  it('a visit observation carries the page price only, as kind visit', () => {
    expect(RESULT.price).toEqual({ amount: 79.99, currency: 'USD' });
    expect(visitObservation(RESULT, '2026-10-12T23:30:00.000Z', 'id-1')).toEqual({
      id: 'id-1',
      observed_at: '2026-10-12T23:30:00.000Z',
      kind: 'visit',
      status: 'ok',
      source: 'adapter:amazon',
      fields: { price: 79.99, currency: 'USD' },
    });
    expect(visitObservation({ ...RESULT, price: null }, '2026-10-12T23:30:00.000Z')).toBeNull();
    const noCurrency = visitObservation(
      { ...RESULT, price: { amount: 5, currency: null } },
      '2026-10-12T23:30:00.000Z',
    );
    expect(noCurrency?.fields).toEqual({ price: 5 });
  });

  it('a reload within an hour with the same price is not a new visit', () => {
    const last = { at: clock, amount: 79.99, currency: 'USD' };
    expect(isNewVisit(undefined, RESULT, clock)).toBe(true);
    expect(isNewVisit(last, RESULT, clock + REPEAT_MS - 1)).toBe(false);
    expect(isNewVisit(last, RESULT, clock + REPEAT_MS)).toBe(true);
    const cheaper = { ...RESULT, price: { amount: 69.99, currency: 'USD' } };
    expect(isNewVisit(last, cheaper, clock + 1)).toBe(true);
    expect(isNewVisit(undefined, { ...RESULT, price: null }, clock)).toBe(false);
  });

  it('asks for the Amazon stores and runs only on product pages', () => {
    expect(AMAZON_ORIGINS).toContain('https://*.amazon.com/*');
    expect(AMAZON_ORIGINS).toContain('https://*.amazon.co.uk/*');
    expect(PRODUCT_MATCHES).toContain('https://*.amazon.com/*/dp/*');
    expect(PRODUCT_MATCHES).toContain('https://*.amazon.de/gp/product/*');
    expect(PRODUCT_MATCHES.some((m) => m.includes('/s?') || m.endsWith('.com/*'))).toBe(false);
  });
});

describe('amazon_visits: switch and content script', () => {
  it('registers the script only while the switch is on and access is given', async () => {
    const api = new FakeApi();
    const v = visits(api);
    await v.update();
    expect(api.registered).toBeNull();
    const on = await v.handle({ cmd: 'amazonVisitsSet', on: true }, { id: EXT });
    expect(on).toEqual({ ok: true, value: { on: true, granted: true } });
    expect(api.values[VISITS_KEY]).toBe(true);
    expect(api.registered).toEqual(PRODUCT_MATCHES);
    api.access = false;
    await v.update();
    expect(api.registered).toBeNull();
    expect(await v.handle({ cmd: 'amazonVisitsGet' }, { id: EXT })).toEqual({
      ok: true,
      value: { on: true, granted: false },
    });
  });

  it('refuses messages from another extension, a frame or a page that is not Amazon', async () => {
    const api = new FakeApi();
    api.values[VISITS_KEY] = true;
    const v = visits(api);
    const visit = { cmd: 'amazonVisit' as const, result: RESULT };
    expect(await v.handle(visit, tab(URL_, { id: 'other' }))).toMatchObject({ ok: false });
    expect(await v.handle(visit, tab(URL_, { frameId: 3 }))).toMatchObject({ ok: false });
    expect(await v.handle(visit, tab('https://example.com/dp/B09B8V1LZ3'))).toMatchObject({
      ok: false,
      error: 'not_a_page',
    });
    expect(
      await v.handle({ cmd: 'amazonVisit', result: { ...RESULT, site: 'hibid' } }, tab()),
    ).toMatchObject({ ok: false, error: 'invalid_result' });
  });
});

describe('amazon_visits: reports on the local stack', () => {
  it('records the price of a saved item only, once per reload hour, while on', async () => {
    const saved = await product(ASIN);
    const other = await product('B00NTCH52W');
    const gone = await product(ASIN);
    await account.delete('items', gone);
    const api = new FakeApi();
    const synced = { n: 0 };
    const v = visits(api, synced);

    // Switch off: nothing.
    expect(await v.visit(RESULT, tab())).toBe(0);
    api.values[VISITS_KEY] = true;
    api.access = false;
    expect(await v.visit(RESULT, tab())).toBe(0);
    api.access = true;

    expect(await v.visit(RESULT, tab())).toBe(1);
    const [op] = await reports(saved);
    expect(op.change).toMatchObject({
      entity: 'product_details',
      id: saved,
      op: 'report',
      observation: {
        kind: 'visit',
        status: 'ok',
        source: 'adapter:amazon',
        fields: { price: 79.99, currency: 'USD' },
        observed_at: new Date(clock).toISOString(),
      },
    });
    expect(await reports(other)).toEqual([]);
    expect(await reports(gone)).toEqual([]);
    expect(synced.n).toBe(1);
    expect(api.values[VISIT_LOG_KEY]).toMatchObject({ [saved]: { amount: 79.99 } });

    // A reload 10 min later with the same price adds nothing; a new price is a new visit.
    clock += 10 * 60_000;
    expect(await v.visit(RESULT, tab())).toBe(0);
    const cheaper = { ...RESULT, price: { amount: 69.99, currency: 'USD' } };
    expect(await v.visit(cheaper, tab())).toBe(1);
    expect(await reports(saved)).toHaveLength(2);

    // The server keeps both observations as `visit` rows and sets seen_price from the newest.
    await account.sync();
    const rows = await account.store.rowsOfItem('price_observations', saved);
    expect(rows.map((r) => [r.kind, Number(r.amount), r.currency, r.source]).sort()).toEqual([
      ['visit', 69.99, 'USD', 'adapter:amazon'],
      ['visit', 79.99, 'USD', 'adapter:amazon'],
    ]);
    const details = await account.store.row('product_details', saved);
    expect(Number(details?.seen_price)).toBe(69.99);
    expect(Number(details?.price)).toBe(99.99);
  }, 60_000);

  it('signed out, nothing is recorded', async () => {
    const api = new FakeApi();
    api.values[VISITS_KEY] = true;
    const v = new AmazonVisits({
      install: async () => ({ active: null }) as never,
      log,
      sync: () => undefined,
      api,
    });
    expect(await v.visit(RESULT, tab())).toBe(0);
  });
});

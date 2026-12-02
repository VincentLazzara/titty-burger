// vitest:adapter_hibid_catalog (WP-6.2): the HiBid catalog reader lists every lot of a tracked
// auction from the loaded catalog page and LotSearchLotOnly pages. The fixture is synthetic until
// the user records a catalog (fixtures/hibid-catalog/*/case.json says which).
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOT_SEARCH_LOT_ONLY } from './hibid_query';
import {
  AdapterError,
  detectCatalog,
  listLots,
  match,
  matchCatalog,
  type AuctionCatalogPage,
  type Fetcher,
  type RunOptions,
} from './index';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DIR = new URL('./fixtures/hibid-catalog/synthetic_leffler/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, DIR), 'utf8');
const CASE = JSON.parse(read('case.json')) as Obj;
const HTML = read('page.html');
const RESPONSES = JSON.parse(read('responses.json')) as Obj[];
const schema = JSON.parse(
  readFileSync(
    new URL('../../../tools/fixtures/auction-catalog-schema.json', import.meta.url),
    'utf8',
  ),
);
const validate = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);

const URL_ = CASE.url as string;
const OPTS: RunOptions = { now: new Date(CASE.now), timeZone: CASE.time_zone };
const dom = (url = URL_) => new JSDOM(HTML, { url }).window.document;

type Sent = { url: string; method?: string; body: Obj };

/** Answers LotSearchLotOnly by page number from responses.json; records every request. */
function recorded(sent: Sent[] = []): Fetcher {
  return async (url, init) => {
    const body = JSON.parse(init?.body ?? '{}');
    sent.push({ url, method: init?.method, body });
    const page = RESPONSES.find(
      (r) => r.request_body.variables.pageNumber === body.variables?.pageNumber,
    );
    const text = JSON.stringify(
      page ? page.body : { data: null, errors: [{ message: 'no page' }] },
    );
    return { ok: true, status: 200, url, text: async () => text };
  };
}

function answer(status: number, text: string): Fetcher {
  return async (url) => ({ ok: status < 400, status, url, text: async () => text });
}

async function readAll(fetcher: Fetcher): Promise<AuctionCatalogPage[]> {
  const doc = dom();
  const pages: AuctionCatalogPage[] = [];
  for (let page = 1; page <= 25; page++) {
    const p = await listLots(doc, URL_, fetcher, page, OPTS);
    pages.push(p);
    if (!p.has_more) break;
  }
  return pages;
}

describe('HiBid catalog', () => {
  it('matches catalog URLs, not lot URLs, and leaves lot matching as it was', () => {
    expect(CASE.synthetic).toBe(true);
    expect(matchCatalog(URL_)).toBe('hibid');
    expect(matchCatalog('https://laughlin.hibid.com/catalog/701234')).toBe('hibid');
    expect(matchCatalog('https://hibid.com/lot/322565964/ceramic-bear-figurines')).toBeNull();
    expect(matchCatalog('https://example.com/catalog/1')).toBeNull();
    expect(match(URL_)).toBeNull();
    expect(match('https://hibid.com/lot/322565964/ceramic-bear-figurines')).toBe('hibid');
  });

  it('reads 3 pages into 250 lots, with the auction from the page on page 1 only', async () => {
    const pages = await readAll(recorded());
    expect(pages.map((p) => [p.page, p.lots.length, p.has_more, p.total])).toEqual([
      [1, 100, true, 250],
      [2, 100, true, 250],
      [3, 50, false, 250],
    ]);
    const ids = pages.flatMap((p) => p.lots.map((l) => l.site_lot_id));
    expect(new Set(ids).size).toBe(CASE.total);
    expect(pages[0].auction).toEqual(CASE.expected_auction);
    expect(pages[1].auction).toBeNull();
    expect(pages[0].site_auction_id).toBe('778664');
    for (const p of pages) expect(validate(p), JSON.stringify(validate.errors)).toBe(true);
  });

  it('sends the catalog page query through POST /graphql without counting a view', async () => {
    const sent: Sent[] = [];
    await listLots(dom(), URL_, recorded(sent), 2, OPTS);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://hibid.com/graphql');
    expect(sent[0].method).toBe('POST');
    expect(sent[0].body).toEqual({
      operationName: 'LotSearchLotOnly',
      variables: {
        auctionId: 778664,
        pageNumber: 2,
        pageLength: 100,
        status: 'ALL',
        sortOrder: 'LOT_NUMBER',
        countAsView: false,
      },
      query: LOT_SEARCH_LOT_ONLY,
    });
  });

  it('maps lots: bids only when there are bids, fresh end times, clean text, own URLs', async () => {
    const [first] = await readAll(recorded());
    const lot = (n: number) => first.lots.find((l) => l.lot_number === String(n))!;
    expect(lot(1)).toMatchObject({
      site_lot_id: '900000001',
      url: 'https://hibid.com/lot/900000001',
      title: 'Lot 1 walnut side table',
      description: 'Item 1 with extra spaces',
      current_bid: { amount: 5, currency: 'USD' },
      bid_count: 2,
      ends_at: '2026-10-12T12:00:10Z',
      tz_assumed: false,
      status: 'open',
      category: 'Sporting Goods > Firearms / Weapons > Pistols',
    });
    expect(lot(1).image_urls[0]).toMatch(/^https:\/\/cdn\.hibid\.com\/img\.axd\?id=7000000001&/);
    expect(lot(3)).toMatchObject({ current_bid: null, bid_count: 0 });
    expect(lot(10).title).toBe('Box of linens 10');
  });

  it('maps a bot check to challenge, a refusal to blocked and GraphQL errors to adapter', async () => {
    const code = (f: Fetcher) =>
      listLots(dom(), URL_, f, 1, OPTS).then(
        () => 'ok',
        (e: AdapterError) => e.code,
      );
    expect(await code(answer(503, '<html><title>Just a moment...</title></html>'))).toBe(
      'challenge',
    );
    expect(await code(answer(403, ''))).toBe('blocked');
    expect(await code(answer(429, 'slow down'))).toBe('blocked');
    expect(await code(answer(200, '{"errors": [{"message": "boom"}]}'))).toBe('adapter');
    expect(await code(answer(200, '{"data": {"lotSearch": null}}'))).toBe('adapter');
    expect(await code(answer(500, '{}'))).toBe('http');
  });

  it('refuses pages outside 1-25 and URLs that are not catalogs', async () => {
    await expect(listLots(dom(), URL_, recorded(), 26, OPTS)).rejects.toMatchObject({
      code: 'adapter',
    });
    await expect(
      listLots(null, 'https://hibid.com/lot/322565964/x', recorded(), 1, OPTS),
    ).rejects.toMatchObject({ code: 'unsupported_url' });
  });

  it('recognizes a catalog on a house domain from the loaded page', async () => {
    const url = 'https://bid.laughlinauctions.example/catalog/778664/leffler-estate-auction';
    expect(matchCatalog(url)).toBeNull();
    expect(detectCatalog(dom(url), url)).toBe('hibid');
    expect(detectCatalog(dom(url), 'https://bid.laughlinauctions.example/catalog/1/x')).toBeNull();
    const sent: Sent[] = [];
    const page = await listLots(dom(url), url, recorded(sent), 1, OPTS);
    expect(page.lots).toHaveLength(100);
    expect(sent[0].url).toBe('https://bid.laughlinauctions.example/graphql');
    expect(page.lots[0].url).toBe('https://bid.laughlinauctions.example/lot/900000001');
    await expect(listLots(null, url, recorded(), 1, OPTS)).rejects.toMatchObject({
      code: 'unsupported_url',
    });
  });
});

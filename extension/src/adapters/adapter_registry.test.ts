import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ADAPTERS_FILE, ADAPTERS_MAX_BYTES, adaptersConfig } from '../../vite.adapters.config';
import {
  AdapterError,
  createRegistry,
  fetchDocument,
  fetchText,
  ids,
  parse,
  SITE_ADAPTERS,
  type Fetcher,
  type HostEnvelope,
  type SiteAdapter,
} from './index';
import type { ListingResult } from './listing';
import { schemaErrors, validateListing } from './validate';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);
const FIXTURES = new URL('./fixtures/generic/', import.meta.url);
const NOW = new Date('2026-10-01T12:00:00Z');

type Case = { name: string; url: string; time_zone: string; html: string; expected: ListingResult };
const CASES: Case[] = readdirSync(FIXTURES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const c = JSON.parse(readFileSync(new URL(`${d.name}/case.json`, FIXTURES), 'utf8'));
    const html = readFileSync(new URL(`${d.name}/page.html`, FIXTURES), 'utf8');
    return { name: d.name, url: c.url, time_zone: c.time_zone, html, expected: c.expected };
  });
const AUCTION = CASES.find((c) => c.name === 'auction_complete')!;

const dom = (html: string, url: string) => new JSDOM(html, { url }).window.document;
/** The auction fixture's expected result when the same page is served from another URL. */
const auctionAt = (url: string, patch: Partial<ListingResult>): ListingResult => ({
  ...AUCTION.expected,
  url,
  images: AUCTION.expected.images.map((u) => new URL(new URL(u).pathname, url).href),
  ...patch,
});
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** A HiBid-shaped result for stub adapters: the generic auction fixture, relabelled. */
function lot(url: string, patch: Partial<ListingResult> = {}): ListingResult {
  return { ...clone(AUCTION.expected), site: 'hibid', url, source: 'adapter:hibid', ...patch };
}

function stub(over: Partial<SiteAdapter> = {}): SiteAdapter {
  return {
    id: 'hibid',
    domains: ['hibid.com'],
    accepts: (u) => u.pathname.startsWith('/lot/'),
    parse: (_doc, url) => lot(url),
    ...over,
  };
}

const AMAZON: SiteAdapter = {
  id: 'amazon',
  domains: ['amazon.com', 'amazon.co.uk'],
  parse: (_doc, url) => ({
    ...clone(CASES[0].expected),
    site: 'amazon',
    url,
    source: 'adapter:amazon',
  }),
};

describe('adapter_registry: host matching', () => {
  const reg = createRegistry([stub(), AMAZON]);

  it('matches a site domain and its subdomains, in any case, with a port or a final dot', () => {
    for (const url of [
      'https://hibid.com/lot/1',
      'https://www.hibid.com/lot/1/chair',
      'http://ca.hibid.com:8080/lot/1',
      'https://HIBID.COM./lot/1',
    ])
      expect(reg.match(url), url).toBe('hibid');
    expect(reg.match('https://www.amazon.co.uk/dp/B000')).toBe('amazon');
  });

  it('does not match look-alike hosts, other schemes or bad URLs', () => {
    for (const url of [
      'https://hibid.com.evil.test/lot/1',
      'https://nothibid.com/lot/1',
      'https://evil.test/hibid.com/lot/1',
      'https://hibid.com@evil.test/lot/1',
      'https://evil.test/?u=https://hibid.com/lot/1',
      'ftp://hibid.com/lot/1',
      'moz-extension://0d6e/lot/1',
      'about:blank',
      'hibid.com/lot/1',
    ])
      expect(reg.match(url), url).toBeNull();
  });

  it('applies the adapter URL check: a matching host with another page uses the generic parser', () => {
    expect(reg.match('https://hibid.com/catalog/9')).toBeNull();
    const r = reg.parse(dom(AUCTION.html, AUCTION.url), 'https://hibid.com/catalog/9', {
      timeZone: AUCTION.time_zone,
      now: NOW,
    });
    expect(r.site).toBe('generic');
  });

  it('accepts fixture-host aliases for loopback hosts only', () => {
    const aliases = {
      '127.0.0.1:8123': 'hibid',
      'hibid.fixture.localhost:9000': 'hibid',
      'localhost:7000': 'nosuchsite',
      'evil.test': 'hibid',
    };
    expect(reg.match('http://127.0.0.1:8123/lot/1', { aliases })).toBe('hibid');
    expect(reg.match('http://hibid.fixture.localhost:9000/lot/1', { aliases })).toBe('hibid');
    expect(reg.match('http://127.0.0.1:8123/lot/1')).toBeNull(); // hosts pass aliases explicitly
    expect(reg.match('http://127.0.0.1:8124/lot/1', { aliases })).toBeNull();
    expect(reg.match('http://127.0.0.1:8123/catalog/1', { aliases })).toBeNull();
    expect(reg.match('http://localhost:7000/lot/1', { aliases })).toBeNull();
    expect(reg.match('https://evil.test/lot/1', { aliases })).toBeNull();
  });

  it('rejects registrations with a duplicate or reserved id or a bad domain', () => {
    expect(() => createRegistry([stub(), stub()])).toThrow(/twice/);
    expect(() => createRegistry([stub({ id: 'generic' as never })])).toThrow(/twice/);
    expect(() => createRegistry([stub({ domains: ['.hibid.com'] })])).toThrow(/Bad domain/);
    expect(() => createRegistry([stub({ domains: ['HiBid.com'] })])).toThrow(/Bad domain/);
  });

  it('ships the registered site adapters in the default registry', () => {
    expect(ids).toEqual(SITE_ADAPTERS.map((a) => a.id));
  });
});

describe('adapter_registry: generic fallback', () => {
  it('uses the generic parser for a host without a site adapter', () => {
    for (const c of CASES) {
      const r = parse(dom(c.html, c.url), c.url, { timeZone: c.time_zone, now: NOW });
      expect(r, c.name).toEqual(c.expected);
    }
  });

  it('uses a valid site adapter result as it is', () => {
    const r = createRegistry([stub()]).parse(
      dom('', 'https://hibid.com/lot/1'),
      'https://hibid.com/lot/1',
    );
    expect(r).toEqual(lot('https://hibid.com/lot/1'));
  });

  it('falls back to the generic parser when a site adapter throws, and keeps the site', () => {
    const onFallback = vi.fn();
    const reg = createRegistry([
      stub({
        parse: () => {
          throw new TypeError('markup changed');
        },
      }),
    ]);
    const url = 'https://www.hibid.com/lot/123';
    const r = reg.parse(dom(AUCTION.html, url), url, {
      timeZone: AUCTION.time_zone,
      now: NOW,
      onFallback,
    });
    expect(r).toEqual(auctionAt(url, { site: 'hibid', source: 'adapter:generic' }));
    const error: AdapterError = onFallback.mock.calls[0][0];
    expect(error).toBeInstanceOf(AdapterError);
    expect(error.toJSON()).toMatchObject({
      code: 'adapter',
      adapter: 'hibid',
      message: 'markup changed',
    });
  });

  it('falls back when a site adapter returns a result that breaks the schema', () => {
    const onFallback = vi.fn();
    const bad = (url: string) => lot(url, { price: { amount: 5, currency: 'usd' } });
    const reg = createRegistry([stub({ parse: (_d, url) => bad(url) })]);
    const r = reg.parse(dom(AUCTION.html, AUCTION.url), 'https://hibid.com/lot/1', { onFallback });
    expect(r.source).toBe('adapter:generic');
    expect(onFallback.mock.calls[0][0]).toMatchObject({ code: 'invalid_result', adapter: 'hibid' });
    expect(onFallback.mock.calls[0][0].details.join()).toMatch(/\/price/);
  });

  it('refuses URLs that are not http or https', () => {
    expect(() => parse(dom('', 'https://x.test/'), 'file:///tmp/page.html')).toThrow(AdapterError);
  });
});

describe('adapter_registry: schema validation', () => {
  it('every registry result passes listing-schema.json and the missing rule', () => {
    for (const c of CASES) {
      const r = parse(dom(c.html, c.url), c.url, { timeZone: c.time_zone, now: NOW });
      expect(ajv(r), c.name).toBe(true);
      expect(validateListing(r), c.name).toEqual([]);
    }
  });

  it('the runtime validator agrees with Ajv on valid results and on mutations of them', () => {
    const bases = [...CASES.map((c) => c.expected), lot('https://hibid.com/lot/1')];
    let checked = 0;
    for (const base of bases) {
      for (const v of mutations(base)) {
        expect(schemaErrors(v).length === 0, JSON.stringify(v)).toBe(ajv(v));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('rejects specific contract breaks', () => {
    const base = lot('https://hibid.com/lot/1');
    const breaks: [string, (r: ListingResult) => void][] = [
      ['lower-case currency', (r) => (r.auction!.current_bid = { amount: 1, currency: 'usd' })],
      ['ftp image URL', (r) => (r.images = ['ftp://x.test/a.jpg'])],
      ['time without a zone', (r) => (r.auction!.ends_at = '2026-10-04T23:05:00')],
      ['premium over 100', (r) => (r.auction!.buyers_premium_pct = 101)],
      ['fractional bid count', (r) => (r.auction!.bid_count = 1.5)],
      ['product with an auction block', (r) => (r.kind = 'product')],
      ['empty title', (r) => (r.title = '')],
      ['unknown field', (r) => Object.assign(r, { ai_summary: 'x' })],
      ['parent_url in missing', (r) => r.missing.push('auction.parent_url')],
    ];
    for (const [name, change] of breaks) {
      const r = clone(base);
      change(r);
      expect(validateListing(r).length, name).toBeGreaterThan(0);
      expect(ajv(r), name).toBe(false);
    }
  });

  it('also requires missing to list exactly the unknown values, which the schema cannot express', () => {
    const r = lot('https://hibid.com/lot/1');
    const dropped = { ...r, missing: r.missing.slice(1) };
    const extra = { ...r, missing: [...r.missing, 'title'] };
    for (const v of [dropped, extra]) {
      expect(ajv(v)).toBe(true);
      expect(validateListing(v)[0]).toMatch(/^\/missing/);
    }
  });
});

describe('adapter_registry: refresh', () => {
  beforeAll(() => {
    vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  const page = (status: number, body: string): Fetcher =>
    vi.fn(async (url: string) => ({ ok: status < 300, status, url, text: async () => body }));
  const refreshing = (over: Partial<SiteAdapter> = {}) =>
    createRegistry([
      stub({
        refresh: async (url, fetcher, opts) => {
          const doc = await fetchDocument(fetcher, 'hibid', url);
          return { ...parse(doc, url, opts), site: 'hibid', source: 'adapter:hibid' };
        },
        ...over,
      }),
    ]);

  it('runs the site adapter with the host fetcher and checks the result', async () => {
    const fetcher = page(200, AUCTION.html);
    const url = 'https://hibid.com/lot/123';
    const r = await refreshing().refresh(url, fetcher, { timeZone: AUCTION.time_zone, now: NOW });
    expect(fetcher).toHaveBeenCalledWith(url, undefined);
    expect(r).toEqual(auctionAt(url, { site: 'hibid', source: 'adapter:hibid' }));
    expect(refreshing().canRefresh(url)).toBe(true);
  });

  it('reports network and HTTP failures as AdapterError, never as a fallback result', async () => {
    const reg = refreshing();
    const url = 'https://hibid.com/lot/1';
    await expect(reg.refresh(url, page(403, '{}'))).rejects.toMatchObject({
      code: 'http',
      status: 403,
    });
    const offline: Fetcher = async () => {
      throw new TypeError('NetworkError');
    };
    await expect(reg.refresh(url, offline)).rejects.toMatchObject({
      code: 'network',
      adapter: 'hibid',
    });
    const broken = refreshing({ refresh: async (u) => lot(u, { bid_count: -1 } as never) });
    await expect(broken.refresh(url, page(200, ''))).rejects.toMatchObject({
      code: 'invalid_result',
    });
    const throws = refreshing({ refresh: async () => Promise.reject(new Error('no lot state')) });
    await expect(throws.refresh(url, page(200, ''))).rejects.toMatchObject({
      code: 'adapter',
      message: 'no lot state',
    });
  });

  it('has no unattended check for the generic parser or for adapters without refresh', async () => {
    const reg = createRegistry([stub()]);
    for (const url of ['https://shop.example/p/1', 'https://hibid.com/lot/1']) {
      expect(reg.canRefresh(url)).toBe(false);
      await expect(reg.refresh(url, page(200, ''))).rejects.toMatchObject({ code: 'no_refresh' });
    }
  });

  it('fetchText passes the request through unchanged (POST for JSON endpoints)', async () => {
    const fetcher = page(200, '{"data":{}}');
    const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
    expect(await fetchText(fetcher, 'hibid', 'https://hibid.com/graphql', init)).toBe(
      '{"data":{}}',
    );
    expect(fetcher).toHaveBeenCalledWith('https://hibid.com/graphql', init);
  });
});

describe('adapters.bundle.js', () => {
  let dir = '';
  let source = '';
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'saver-adapters-'));
    await build({ configFile: false, ...adaptersConfig(dir) });
    source = readFileSync(join(dir, ADAPTERS_FILE), 'utf8');
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  type BundleApi = {
    FORMAT: number;
    parse: typeof parse;
    host: { parsePage(request: string): Promise<string>; match(request: string): string | null };
  };
  /** A page with the bundle evaluated in it, as a content script or WKUserScript would run. */
  const load = (html: string, url: string) => {
    const window = new JSDOM(html, { url, runScripts: 'outside-only' }).window;
    window.eval(source);
    return { window, api: (window as unknown as { SaverAdapters: BundleApi }).SaverAdapters };
  };

  it('is one classic script under the size limit', () => {
    expect(statSync(join(dir, ADAPTERS_FILE)).size).toBeLessThan(ADAPTERS_MAX_BYTES);
    expect(source).toMatch(/^var SaverAdapters=/);
    expect(source).not.toMatch(/\bimport\(|^import |\bexport /m);
  });

  it('runs standalone in a page and gives the same results as the modules', async () => {
    for (const c of CASES) {
      const { api, window } = load(c.html, c.url);
      expect(api.FORMAT).toBe(1);
      expect(api.parse(window.document, c.url, { timeZone: c.time_zone, now: NOW })).toEqual(
        c.expected,
      );
      const request = JSON.stringify({ url: c.url, timeZone: c.time_zone, now: NOW.toISOString() });
      const env = JSON.parse(await api.host.parsePage(request)) as HostEnvelope;
      expect(env).toEqual({ ok: true, result: c.expected, fallbacks: [] });
      expect(api.host.match(JSON.stringify({ url: c.url }))).toBeNull();
    }
  });

  it('returns errors to the host as data', async () => {
    const { api } = load('', 'https://x.test/');
    const env = JSON.parse(await api.host.parsePage(JSON.stringify({ url: 'about:blank' })));
    expect(env).toMatchObject({ ok: false, error: { code: 'unsupported_url' } });
  });

  it('uses only DOM and JavaScript built-ins (no extension or Node APIs)', () => {
    for (const f of ['index.ts', 'validate.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(
        /\b(?:browser|chrome)\.|from 'node:|\bwindow\.|\bdocument\.|__SAVER_/,
      );
    }
    expect(source).not.toMatch(/\b(?:browser|chrome)\.(?:runtime|storage|tabs|scripting)\b/);
  });
});

/** Variants of a result: each value removed, replaced by other types and edge values, and extras. */
function mutations(base: ListingResult): unknown[] {
  const out: unknown[] = [base];
  const replacements: unknown[] = [
    null,
    0,
    -1,
    1.5,
    101,
    '',
    'x',
    'USD',
    'https://a.test/x',
    true,
    [],
    {},
  ];
  const visit = (path: (string | number)[], value: unknown) => {
    const set = (v: unknown, remove = false) => {
      if (!path.length) return void out.push(v);
      const copy = clone(base) as unknown as Record<string | number, unknown>;
      let o = copy;
      for (const p of path.slice(0, -1)) o = o[p] as Record<string | number, unknown>;
      const last = path[path.length - 1];
      if (remove && Array.isArray(o)) o.splice(last as number, 1);
      else if (remove) delete o[last];
      else o[last] = v;
      out.push(copy);
    };
    if (path.length) {
      set(undefined, true);
      for (const r of replacements) set(r);
    }
    if (Array.isArray(value)) {
      if (value.length) set([...value, value[0]].map(clone));
      set([...value, 'auction.parent_url']);
      value.forEach((v, i) => visit([...path, i], v));
    } else if (value && typeof value === 'object') {
      set({ ...value, extra: 1 });
      for (const [k, v] of Object.entries(value)) visit([...path, k], v);
    }
  };
  visit([], base);
  return out;
}

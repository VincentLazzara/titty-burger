// Adapter registry (05 "Adapter contract") and the entry of adapters.bundle.js, an IIFE that sets
// the global `SaverAdapters`. Hosts: extension content scripts, the event page (DOMParser
// documents) and a WKWebView content world in the Apple apps. The bundle uses no extension APIs:
// hosts inject the fetcher, the clock and the time zone. Every result is checked against
// listing-schema.json before it leaves the registry.

import { amazon } from './amazon';
import { bidsquare } from './bidsquare';
import { bidwrangler } from './bidwrangler';
import { GENERIC_ID, parse as parseGeneric } from './generic';
import { hibid } from './hibid';
import type { AuctionCatalogPage, ListingResult, ParseOptions } from './listing';
import { liveauctioneers } from './liveauctioneers';
import { proxibid } from './proxibid';
import { AdapterError, type Fetcher, type SiteAdapter, type SiteId } from './site';
import { catalogErrors, validateListing } from './validate';

export { GENERIC_ID } from './generic';
export { missingFields } from './listing';
export type {
  AuctionCatalogPage,
  AuctionInfo,
  CatalogAuction,
  CatalogLot,
  ListingResult,
  Money,
  ParseOptions,
} from './listing';
export { AdapterError, fetchDocument, fetchText } from './site';
export type {
  AdapterErrorCode,
  CatalogReader,
  FetchInit,
  Fetcher,
  FetchResponse,
  SiteAdapter,
  SiteId,
} from './site';
export { catalogErrors, schemaErrors, validateListing } from './validate';

/** Version of the host contract below; the Swift bridge refuses a bundle with another value. */
export const FORMAT = 1;

export type RunOptions = ParseOptions & {
  /**
   * Fixture-host aliases, given only by debug hosts: a loopback `host[:port]` (127.0.0.1,
   * localhost, *.localhost, [::1]) mapped to a site id, so tests can serve recorded pages
   * locally. Other hosts in this map are ignored.
   */
  aliases?: Readonly<Record<string, string>>;
  /** Called when a site adapter fails during capture and the generic parser is used instead. */
  onFallback?: (error: AdapterError) => void;
};

export interface Registry {
  readonly ids: readonly SiteId[];
  /** The site adapter for `url`, or null when the generic parser applies. */
  match(url: string, opts?: RunOptions): SiteId | null;
  canRefresh(url: string, opts?: RunOptions): boolean;
  /**
   * Capture. A failing or invalid site adapter falls back to the generic parser, except on a
   * `challenge` or `blocked` page: that AdapterError is thrown.
   */
  parse(doc: Document, url: string, opts?: RunOptions): ListingResult;
  /** Unattended check. Throws AdapterError; it never falls back. */
  refresh(url: string, fetcher: Fetcher, opts?: RunOptions): Promise<ListingResult>;
  /** The site whose catalog reader takes `url` (WP-6.2), or null. */
  matchCatalog(url: string, opts?: RunOptions): SiteId | null;
  /** The site whose reader recognizes the loaded page as a catalog (a house's own domain). */
  detectCatalog(doc: Document, url: string, opts?: RunOptions): SiteId | null;
  /** One page of a catalog, checked against auction-catalog-schema.json. Throws AdapterError. */
  listLots(
    doc: Document | null,
    url: string,
    fetcher: Fetcher,
    page: number,
    opts?: RunOptions,
  ): Promise<AuctionCatalogPage>;
}

const LOOPBACK = /^(?:localhost|(?:[a-z0-9-]+\.)+localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/;

function httpUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

function asAdapterError(e: unknown, adapter: string): AdapterError {
  if (e instanceof AdapterError) return e;
  return new AdapterError('adapter', adapter, e instanceof Error ? e.message : String(e), {
    cause: e,
  });
}

function checkedCatalog(adapter: string, r: AuctionCatalogPage): AuctionCatalogPage {
  const details = catalogErrors(r);
  if (details.length)
    throw new AdapterError(
      'invalid_result',
      adapter,
      'The catalog page does not match the schema',
      {
        details,
      },
    );
  return r;
}

function checked(adapter: string, r: ListingResult): ListingResult {
  const details = validateListing(r);
  if (details.length)
    throw new AdapterError('invalid_result', adapter, 'The result does not match the schema', {
      details,
    });
  return r;
}

export function createRegistry(adapters: readonly SiteAdapter[]): Registry {
  const byId = new Map<string, SiteAdapter>();
  for (const a of adapters) {
    if (byId.has(a.id) || (a.id as string) === GENERIC_ID)
      throw new Error(`Adapter id ${a.id} is used twice`);
    for (const d of a.domains) if (!DOMAIN.test(d)) throw new Error(`Bad domain ${d} in ${a.id}`);
    byId.set(a.id, a);
  }

  /** The adapter of the URL's site (or its fixture-host alias), before any `accepts` check. */
  const siteOf = (u: URL, opts?: RunOptions): SiteAdapter | null => {
    const host = u.hostname.replace(/\.$/, '');
    const alias = opts?.aliases?.[u.host];
    if (alias !== undefined) {
      const a = LOOPBACK.test(host) ? byId.get(alias) : undefined;
      if (a) return a;
    }
    return (
      adapters.find((a) => a.domains.some((d) => host === d || host.endsWith(`.${d}`))) ??
      adapters.find((a) => a.claims?.(u)) ??
      null
    );
  };
  const find = (url: string, opts?: RunOptions): SiteAdapter | null => {
    const u = httpUrl(url);
    const a = u && siteOf(u, opts);
    return a && (!a.accepts || a.accepts(u!)) ? a : null;
  };
  const findCatalog = (url: string, opts?: RunOptions): SiteAdapter | null => {
    const u = httpUrl(url);
    const a = u && siteOf(u, opts);
    return a?.catalog?.accepts(u!) ? a : null;
  };
  const detectCatalog = (doc: Document, url: string, opts?: RunOptions): SiteAdapter | null =>
    findCatalog(url, opts) ??
    adapters.find((a) => {
      try {
        return Boolean(httpUrl(url) && a.catalog?.detect?.(doc, url));
      } catch {
        return false;
      }
    }) ??
    null;
  const requireHttp = (url: string) => {
    if (!httpUrl(url))
      throw new AdapterError('unsupported_url', GENERIC_ID, `Not an http or https URL: ${url}`);
  };
  const parseOptions = (opts: RunOptions): ParseOptions => ({
    now: opts.now,
    timeZone: opts.timeZone,
  });

  return {
    ids: adapters.map((a) => a.id),
    match: (url, opts) => find(url, opts)?.id ?? null,
    canRefresh: (url, opts) => Boolean(find(url, opts)?.refresh),
    parse(doc, url, opts = {}) {
      requireHttp(url);
      const site = find(url, opts);
      if (site) {
        try {
          return checked(site.id, site.parse(doc, url, parseOptions(opts)));
        } catch (e) {
          const error = asAdapterError(e, site.id);
          // A bot check or block page is not a listing: the generic parser would report one empty.
          if (error.code === 'challenge' || error.code === 'blocked') throw error;
          opts.onFallback?.(error);
        }
      }
      const r = parseGeneric(doc, url, parseOptions(opts));
      // The site stays known, so the item keeps its refresh capability; `source` names the parser.
      return checked(GENERIC_ID, site ? { ...r, site: site.id } : r);
    },
    async refresh(url, fetcher, opts = {}) {
      requireHttp(url);
      const site = find(url, opts);
      if (!site?.refresh)
        throw new AdapterError(
          'no_refresh',
          site?.id ?? GENERIC_ID,
          `No unattended check for ${url}`,
        );
      let r: ListingResult;
      try {
        r = await site.refresh(url, fetcher, parseOptions(opts));
      } catch (e) {
        throw asAdapterError(e, site.id);
      }
      return checked(site.id, r);
    },
    matchCatalog: (url, opts) => findCatalog(url, opts)?.id ?? null,
    detectCatalog: (doc, url, opts) => detectCatalog(doc, url, opts)?.id ?? null,
    async listLots(doc, url, fetcher, page, opts = {}) {
      requireHttp(url);
      const site = doc ? detectCatalog(doc, url, opts) : findCatalog(url, opts);
      if (!site?.catalog)
        throw new AdapterError('unsupported_url', site?.id ?? GENERIC_ID, `Not a catalog: ${url}`);
      let r: AuctionCatalogPage;
      try {
        r = await site.catalog.listLots(doc, url, fetcher, page, parseOptions(opts));
      } catch (e) {
        throw asAdapterError(e, site.id);
      }
      return checkedCatalog(site.id, r);
    },
  };
}

/** Site adapters, in match order. WP-3.2 and WP-4.5 to WP-4.7 add theirs here. */
export const SITE_ADAPTERS: readonly SiteAdapter[] = [
  hibid,
  liveauctioneers,
  proxibid,
  bidsquare,
  bidwrangler,
  amazon,
];

const registry = createRegistry(SITE_ADAPTERS);
export const { ids, match, canRefresh, parse, refresh, matchCatalog, detectCatalog, listLots } =
  registry;

// Host bridge for the Apple apps: JSON in, JSON out, so WebKit does no value conversion.

type HostRequest = {
  url?: string;
  /** ISO 8601. */
  now?: string;
  timeZone?: string;
  aliases?: Record<string, string>;
};
export type HostEnvelope =
  | { ok: true; result: ListingResult; fallbacks: ReturnType<AdapterError['toJSON']>[] }
  | { ok: false; error: ReturnType<AdapterError['toJSON']> };
/** host.listLots: the same envelope with a catalog page as the result (fallbacks always empty). */
export type CatalogEnvelope =
  | { ok: true; result: AuctionCatalogPage; fallbacks: AdapterFailureJSON[] }
  | { ok: false; error: AdapterFailureJSON };
type AdapterFailureJSON = ReturnType<AdapterError['toJSON']>;

function hostOptions(req: HostRequest, fallbacks: AdapterError[]): RunOptions {
  return {
    now: req.now ? new Date(req.now) : undefined,
    timeZone: req.timeZone,
    aliases: req.aliases,
    onFallback: (e) => fallbacks.push(e),
  };
}

async function envelope(
  run: (fallbacks: AdapterError[]) => Promise<ListingResult | AuctionCatalogPage> | ListingResult,
) {
  const fallbacks: AdapterError[] = [];
  let out:
    | { ok: true; result: ListingResult | AuctionCatalogPage; fallbacks: AdapterFailureJSON[] }
    | { ok: false; error: AdapterFailureJSON };
  try {
    out = { ok: true, result: await run(fallbacks), fallbacks: fallbacks.map((f) => f.toJSON()) };
  } catch (e) {
    out = { ok: false, error: asAdapterError(e, GENERIC_ID).toJSON() };
  }
  return JSON.stringify(out);
}

export const host = {
  /** Parses the document this script runs in. `request.url` defaults to the page URL. */
  parsePage(request: string): Promise<string> {
    const req = JSON.parse(request) as HostRequest;
    return envelope((fb) => parse(document, req.url ?? location.href, hostOptions(req, fb)));
  },
  /** Unattended check through the page's own `fetch`, as the page would send it. */
  refresh(request: string): Promise<string> {
    const req = JSON.parse(request) as HostRequest & { url: string };
    const fetcher: Fetcher = (u, init) => fetch(u, init);
    return envelope((fb) => refresh(req.url, fetcher, hostOptions(req, fb)));
  },
  match(request: string): string | null {
    const req = JSON.parse(request) as HostRequest & { url: string };
    return match(req.url, { aliases: req.aliases });
  },
  /** WP-6.2: the site whose catalog reader takes the URL, without loading it. */
  matchCatalog(request: string): string | null {
    const req = JSON.parse(request) as HostRequest & { url: string };
    return matchCatalog(req.url, { aliases: req.aliases });
  },
  /** WP-6.2: the site when the document this script runs in is a catalog page, else null. */
  detectCatalog(request: string): string | null {
    const req = JSON.parse(request) as HostRequest;
    return detectCatalog(document, req.url ?? location.href, { aliases: req.aliases });
  },
  /** WP-6.2: one page (`request.page`, default 1) of the catalog this script runs in. */
  listLots(request: string): Promise<string> {
    const req = JSON.parse(request) as HostRequest & { page?: number };
    const fetcher: Fetcher = (u, init) => fetch(u, init);
    return envelope((fb) =>
      listLots(document, req.url ?? location.href, fetcher, req.page ?? 1, hostOptions(req, fb)),
    );
  },
};

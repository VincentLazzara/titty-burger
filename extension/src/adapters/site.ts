// What a site adapter implements and the helpers it may use. Site adapters import this module,
// not index.ts: index.ts imports every adapter, so an import back into it would be a cycle.

import type { AuctionCatalogPage, ListingResult, ParseOptions } from './listing';

export type SiteId = Exclude<ListingResult['site'], 'generic'>;

export type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };
/** The part of `Response` that adapters use. */
export type FetchResponse = { ok: boolean; status: number; url: string; text(): Promise<string> };
/** Supplied by the host: the event page's `fetch`, or the `fetch` of the page in a WKWebView. */
export type Fetcher = (url: string, init?: FetchInit) => Promise<FetchResponse>;

export interface SiteAdapter {
  id: SiteId;
  /** Registrable domains, lower case; their subdomains match too. */
  domains: readonly string[];
  /** Optional narrower check on a URL of these domains, for example lot pages only. */
  accepts?(url: URL): boolean;
  /**
   * A URL on a host outside `domains` that belongs to this site anyway: a house's own domain on
   * the platform, known by its path. Checked only when no adapter's domains match.
   */
  claims?(url: URL): boolean;
  /** Capture from a live page or a fetched one. */
  parse(doc: Document, url: string, opts: ParseOptions): ListingResult;
  /** Unattended check, only where the capability table in 05 allows it. */
  refresh?(url: string, fetcher: Fetcher, opts: ParseOptions): Promise<ListingResult>;
  /** Auction catalogs (WP-6.2): every lot of a tracked auction, page by page. */
  catalog?: CatalogReader;
}

export interface CatalogReader {
  /** A catalog URL of this site, for example `/catalog/<id>` on HiBid. */
  accepts(url: URL): boolean;
  /** A loaded page on another domain (a house's own site on the platform) that is a catalog. */
  detect?(doc: Document, url: string): boolean;
  /**
   * One page of lots (1-based). `doc` is the loaded catalog page on page 1, so the auction comes
   * from the page's own data; later pages may pass null. Throws AdapterError (`challenge`,
   * `blocked`, `http`, `network`, `adapter`).
   */
  listLots(
    doc: Document | null,
    url: string,
    fetcher: Fetcher,
    page: number,
    opts: ParseOptions,
  ): Promise<AuctionCatalogPage>;
}

/**
 * `challenge`: the site sent a bot check (captcha or script check) instead of the page; a person
 * can pass it in a visible window. `blocked`: the site refused the request. The registry never
 * replaces either with a generic result (refresh_state `challenge` and `blocked`, 05).
 */
export type AdapterErrorCode =
  | 'unsupported_url'
  | 'no_refresh'
  | 'network'
  | 'http'
  | 'adapter'
  | 'invalid_result'
  | 'challenge'
  | 'blocked';

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly adapter: string;
  readonly status: number | null;
  readonly details: string[];
  constructor(
    code: AdapterErrorCode,
    adapter: string,
    message: string,
    extra: { status?: number; details?: string[]; cause?: unknown } = {},
  ) {
    super(message, { cause: extra.cause });
    this.name = 'AdapterError';
    this.code = code;
    this.adapter = adapter;
    this.status = extra.status ?? null;
    this.details = extra.details ?? [];
  }

  toJSON() {
    const { code, adapter, message, status, details } = this;
    return { code, adapter, message, status, details };
  }
}

/** GET or POST through the host's fetcher; network and HTTP failures become AdapterError. */
export async function fetchText(
  fetcher: Fetcher,
  adapter: string,
  url: string,
  init?: FetchInit,
): Promise<string> {
  let res: FetchResponse;
  try {
    res = await fetcher(url, init);
  } catch (e) {
    throw new AdapterError('network', adapter, `Request failed: ${url}`, { cause: e });
  }
  if (!res.ok)
    throw new AdapterError('http', adapter, `HTTP ${res.status}: ${url}`, { status: res.status });
  return res.text();
}

/** Fetches a page and parses it with DOMParser (event page and WKWebView). */
export async function fetchDocument(
  fetcher: Fetcher,
  adapter: string,
  url: string,
): Promise<Document> {
  return new DOMParser().parseFromString(await fetchText(fetcher, adapter, url), 'text/html');
}

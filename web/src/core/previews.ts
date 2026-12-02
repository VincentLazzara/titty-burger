// The web library's preview queue (WP-10.12, LIB-15; ADR-0013 §2). The user: saved websites look
// "very bare, very bleh"; they should show what the site looks like, its name, description and
// logo. Bookmarks, links, articles and videos that no device has looked up yet
// (preview_checked_at empty) are sent to the link-preview Edge Function, two at a time, newest
// first, only while this tab holds the library lock and the browser is online. Listing and
// shopping sites are refused by the server fetch policy, so they are never asked here: the
// Firefox extension reads them on the device. A reply becomes asset rows (roles preview and icon,
// as the extension writes server_fetch assets; the object is already in Storage, so the engine's
// upload only verifies it) and item fields; a success or a permanent failure writes
// preview_checked_at, so no device asks again, and a passing failure backs off without it.
// "Refresh preview" in the overlay clears the check and runs one item now.
// WP-10.37 (feedback B3, "most saved links have no picture"): the backfill is bounded and polite.
// One site is never asked twice at once, a tab asks at most PREVIEW_PER_HOUR lookups an hour, and
// a 404 is the service missing (link-preview never answers 404 itself), not the page: before the
// function reached the hosted project (2026-11-08) the extension's "Save link for later" took
// that 404 as final and checked the link. Such a link, checked before RECHECK_BEFORE with nothing
// found (no description, site name or cover), is asked once more.
// WP-10.39: product and auction pages are asked too (link-preview reads their page metadata,
// never a price, a bid or an end time), and a listing link the server refused before
// LISTING_RECHECK_BEFORE is asked once more. No lookup is pointless: an item that already has a
// picture, an icon and a description is checked without one; a page asked for one item answers
// the others saved from it (this session's replies, else a checked item of the same page); and
// the item's id goes with the request, so the server fetches only what the item lacks.
// WP-10.55: the reply's page facts (what the page says it is, who wrote it, when, its section,
// minutes to read or make, word count, ingredients, yield, ISBN, year) are written on the item:
// source_kind with source_kind_by 'page' (never over the user's own kind), source_author,
// source_published_at, source_section and source_facts (only the facts the page states). A page
// checked before link-preview read facts and with none on its item is asked once more, for them,
// when the queue is given that time (`factsBefore`; the browser's queue passes
// FACTS_RECHECK_BEFORE).
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { createdMs } from './scope';

/** The item types whose card is the page's preview (media.tsx isWebsite). */
export const PREVIEW_TYPES: ReadonlySet<string> = new Set(['bookmark', 'link', 'article', 'video']);
export const PREVIEW_CONCURRENCY = 2;
/** Lookups a tab asks in any hour (the backfill of an old library spreads over hours). */
export const PREVIEW_PER_HOUR = 120;
const HOUR_MS = 60 * 60_000;
/** link-preview went live on the hosted project; a check before it may be the gateway's 404. */
export const RECHECK_BEFORE = Date.parse('2026-11-08T17:30:00Z');
/** Until WP-10.39 reaches the hosted project, link-preview refused listing sites (403). */
export const LISTING_RECHECK_BEFORE = Date.parse('2026-11-10T00:00:00Z');
/** Candidates read per pass; the queue reads again when they are done. */
const BATCH = 12;
/** The longest a lookup may take (the function caps each of its fetches at 10 s). */
export const LOOKUP_TIMEOUT_MS = 45_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 30 * 60_000;
/** Passing failures of one item before this tab leaves it for the next session. */
const MAX_TRIES = 6;
const TITLE_MAX = 500;
const DESCRIPTION_MAX = 1000;
const SITE_NAME_MAX = 200;
/** items.source_author and source_section (0039's checks). */
const AUTHOR_MAX = 120;
const SECTION_MAX = 60;
const YIELD_MAX = 60;
const ISBN_MAX = 20;
/**
 * link-preview returns page facts (WP-10.55) on the hosted project from about this time; a page
 * checked before it, whose item has no facts, is asked once more for them.
 */
export const FACTS_RECHECK_BEFORE = Date.parse('2026-11-13T17:30:00Z');
/** The kinds 0039 allows in items.source_kind (link-preview parse.ts PAGE_FACT_KINDS). */
export const SOURCE_KINDS: ReadonlySet<string> = new Set([
  'article',
  'recipe',
  'product',
  'book',
  'movie',
  'video',
  'music',
]);

// -- the server fetch policy's deny list ------------------------------------------------------

/**
 * supabase/functions/fetch-url/policy.ts DENIED_DOMAINS, in its order (previews.test.ts compares
 * them, and checks both against tools/fixtures/fetch-policy-cases.json).
 */
export const DENIED_DOMAINS: readonly string[] = [
  'hibid.com',
  'liveauctioneers.com',
  'proxibid.com',
  'bidsquare.com',
  'centralvaauctions.com',
  'bidwrangler.com',
  'enlistedauctions.com',
  'wattsara.com',
  'circlecauction.com',
  'greenvalleyauctionsandmoving.com',
  'a.co',
  'amzn.to',
];
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ne', 'or', 'ac', 'gov', 'edu']);

/** Listing hosts and their subdomains, including every amazon.<public suffix> site (policy.ts). */
export function isDeniedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (DENIED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return true;
  const labels = host.split('.');
  return labels.some((label, i) => {
    if (label !== 'amazon') return false;
    const rest = labels.slice(i + 1);
    return rest.length === 1 || (rest.length === 2 && SECOND_LEVEL.has(rest[0]));
  });
}

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];
const LOCAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.test',
  '.internal',
  '.invalid',
  '.example',
  '.lan',
];

/**
 * http(s) on the default ports and a host name that can be public: the first check of the
 * extension's looksPublic (extension/src/acquire/plan.ts). The function checks every address.
 */
function looksPublic(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.port && u.port !== '80' && u.port !== '443') return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return !PRIVATE_V4.some((re) => re.test(host));
  if (host === 'localhost' || !host.includes('.')) return false;
  return !LOCAL_SUFFIXES.some((x) => host.endsWith(x));
}

/**
 * The server will not read this address: not http(s), not public (localhost, a private address,
 * another port) or a listing site. Only the extension can take its preview, on the device.
 */
export function refusedUrl(url: string): boolean {
  // Listing sites are read for their page metadata since WP-10.39; only the address can refuse.
  return !looksPublic(url);
}

/** One page's key: the address without its fragment (the host is lower case already). */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

// -- rows ----------------------------------------------------------------------------------

/** Fields of a write (a Row without its id). */
type Fields = Record<string, unknown>;

const empty = (v: unknown) => v === null || v === undefined || v === '';
const live = (r: Row | null | undefined): r is Row => !!r && r.deleted_at == null;
const usable = (a: Row) => live(a) && a.state !== 'failed';

function sourceUrl(item: Row): string | null {
  const url = item.source_url;
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
}

/** An item the queue would look up, refused or not. */
export function wantsPreview(item: Row): boolean {
  return PREVIEW_TYPES.has(String(item.type)) && live(item) && sourceUrl(item) !== null;
}

/**
 * Checked before link-preview was deployed, and nothing came of it: no description, site name or
 * cover. Its check may be the gateway's 404, so it is asked once more.
 */
export function staleCheck(item: Row): boolean {
  if (empty(item.preview_checked_at)) return false;
  const at = Date.parse(String(item.preview_checked_at));
  const before = isDeniedHost(hostOf(item)) ? LISTING_RECHECK_BEFORE : RECHECK_BEFORE;
  return (
    Number.isFinite(at) &&
    at < before &&
    empty(item.source_description) &&
    empty(item.source_site_name) &&
    empty(item.cover_asset_id)
  );
}

/** The item carries none of a page's facts (kind, author, publication date, section, facts). */
function factless(item: Row): boolean {
  return (
    empty(item.source_kind) &&
    empty(item.source_author) &&
    empty(item.source_published_at) &&
    empty(item.source_section) &&
    empty(item.source_facts)
  );
}

/**
 * Checked before link-preview read page facts, and its item has none: asked once more, for them
 * (WP-10.55). A page that states nothing is checked after the cutoff and never asked again.
 */
export function factsCheck(item: Row, before: number | undefined): boolean {
  if (before === undefined || empty(item.preview_checked_at) || !factless(item)) return false;
  const at = Date.parse(String(item.preview_checked_at));
  return Number.isFinite(at) && at < before;
}

/**
 * The item has what a lookup gives: a picture (its cover, a preview or a screenshot), the site's
 * icon and a description. Asking for it would be pointless (WP-10.39).
 */
export function hasEverything(item: Row, assets: Row[]): boolean {
  const mine = assets.filter(usable);
  return (
    !empty(item.source_description) &&
    mine.some((a) => a.role === 'icon') &&
    (!empty(item.cover_asset_id) ||
      mine.some((a) => a.role === 'preview' || a.role === 'screenshot'))
  );
}

function hostOf(item: Row): string {
  try {
    return new URL(sourceUrl(item) ?? '').hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Collapsed whitespace, at most `max` characters (the function clips already; this guards). */
function clip(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.replace(/\s+/g, ' ').trim();
  if (!v) return null;
  const chars = [...v];
  return chars.length <= max
    ? v
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

function color(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : null;
}

/** link-preview's asset metadata (supabase/functions/link-preview/handler.ts AssetMeta). */
export interface AssetMeta {
  role: 'preview' | 'icon';
  acquisition: 'server_fetch';
  bucket: 'derived';
  storage_path: string;
  sha256: string;
  bytes: number;
  mime: string;
  width: number | null;
  height: number | null;
  source_image_url: string;
  final_url: string;
}

/** What a page says about itself (link-preview parse.ts PageFacts, WP-10.55). */
export interface PageFacts {
  kind: string | null;
  author: string | null;
  /** ISO 8601. */
  published: string | null;
  section: string | null;
  minutes: number | null;
  wordCount: number | null;
  ingredients: number | null;
  yield: string | null;
  isbn: string | null;
  year: number | null;
}

/** link-preview's reply (handler.ts Preview). */
export interface ServerPreview {
  title: string | null;
  description: string | null;
  siteName: string | null;
  themeColor: string | null;
  canonical: string | null;
  preview: AssetMeta | null;
  icon: AssetMeta | null;
  /** Null on a skipped or failed look-up, and from a link-preview before WP-10.55. */
  facts?: PageFacts | null;
}

/** items.source_facts: the facts a page states, by their column names (0039). */
export interface SourceFacts {
  minutes?: number;
  word_count?: number;
  ingredients?: number;
  yield?: string;
  isbn?: string;
  year?: number;
}

const count = (v: unknown, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? Math.round(v) : null;

/** An ISO time the database takes, or null. */
function instant(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const at = Date.parse(v);
  if (!Number.isFinite(at)) return null;
  // A year Postgres cannot store as timestamptz would refuse the whole item write.
  const year = new Date(at).getUTCFullYear();
  return year >= 1000 && year <= 2999 ? new Date(at).toISOString() : null;
}

/**
 * The item fields a page's facts give (WP-10.55, 0039): its kind (by the page), author, date,
 * section and source_facts with only the facts it states. A field the page leaves out is absent.
 */
export function factFields(facts: unknown): Fields {
  if (!facts || typeof facts !== 'object') return {};
  const f = facts as Record<string, unknown>;
  const out: Fields = {};
  if (typeof f.kind === 'string' && SOURCE_KINDS.has(f.kind)) out.source_kind = f.kind;
  const author = clip(f.author, AUTHOR_MAX);
  if (author) out.source_author = author;
  const published = instant(f.published);
  if (published) out.source_published_at = published;
  const section = clip(f.section, SECTION_MAX);
  if (section) out.source_section = section;
  const stated: SourceFacts = {};
  const minutes = count(f.minutes, 100_000);
  if (minutes) stated.minutes = minutes;
  const words = count(f.wordCount, 10_000_000);
  if (words) stated.word_count = words;
  const ingredients = count(f.ingredients, 1000);
  if (ingredients) stated.ingredients = ingredients;
  const yieldText = clip(f.yield, YIELD_MAX);
  if (yieldText) stated.yield = yieldText;
  const isbn = clip(f.isbn, ISBN_MAX);
  if (isbn) stated.isbn = isbn;
  const year = count(f.year, 9999);
  if (year && year >= 1000) stated.year = year;
  if (Object.keys(stated).length) out.source_facts = stated;
  return out;
}

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The writes a page's facts make on an item: its kind unless the user chose one (the page's beats
 * the model's guess), and each other fact where the item has none, or all of them on a refresh.
 */
export function factWrites(item: Row, facts: unknown, refresh: boolean): Fields {
  const found = factFields(facts);
  const out: Fields = {};
  const kind = found.source_kind;
  if (
    kind &&
    item.source_kind_by !== 'user' &&
    (item.source_kind !== kind || item.source_kind_by !== 'page')
  ) {
    out.source_kind = kind;
    out.source_kind_by = 'page';
  }
  for (const key of ['source_author', 'source_published_at', 'source_section'] as const) {
    const value = found[key];
    if (value === undefined || value === item[key]) continue;
    if (refresh || empty(item[key])) out[key] = value;
  }
  const stated = found.source_facts;
  const had = item.source_facts;
  const hadAny = !!had && typeof had === 'object' && Object.keys(had).length > 0;
  if (stated && !sameJson(stated, had) && (refresh || !hadAny)) out.source_facts = stated;
  return out;
}

const dimension = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;

/** The asset, when it is what the function stores: an image under this user's derived prefix. */
function validAsset(value: unknown, role: 'preview' | 'icon', userId: string): AssetMeta | null {
  if (!value || typeof value !== 'object') return null;
  const a = value as Record<string, unknown>;
  const sha = typeof a.sha256 === 'string' ? a.sha256 : '';
  if (
    a.role !== role ||
    a.bucket !== 'derived' ||
    !/^[0-9a-f]{64}$/.test(sha) ||
    a.storage_path !== `${userId}/${sha}` ||
    typeof a.mime !== 'string' ||
    !a.mime.startsWith('image/') ||
    typeof a.bytes !== 'number' ||
    !Number.isInteger(a.bytes) ||
    a.bytes <= 0
  ) {
    return null;
  }
  return {
    role,
    acquisition: 'server_fetch',
    bucket: 'derived',
    storage_path: a.storage_path,
    sha256: sha,
    bytes: a.bytes,
    mime: a.mime,
    width: dimension(a.width),
    height: dimension(a.height),
    source_image_url: typeof a.source_image_url === 'string' ? a.source_image_url : '',
    final_url: typeof a.final_url === 'string' ? a.final_url : '',
  };
}

/**
 * The asset row of a server_fetch preview or icon: the fields and values of the extension's
 * assetRow (extension/src/background/link_preview.ts), for the object link-preview stored.
 */
export function assetRow(
  account: Pick<Account, 'deviceId'>,
  itemId: string,
  asset: AssetMeta,
): Fields {
  return {
    item_id: itemId,
    role: asset.role,
    acquisition: 'server_fetch',
    source_image_url: asset.source_image_url || null,
    mime: asset.mime,
    width: asset.width,
    height: asset.height,
    bytes: asset.bytes,
    sha256: asset.sha256,
    bucket: 'derived',
    storage_path: asset.storage_path,
    state: 'pending_upload',
    origin_device_id: account.deviceId,
  };
}

// -- the queue -----------------------------------------------------------------------------

export type PreviewState =
  | { kind: 'running' }
  | { kind: 'done'; outcome: 'updated' | 'unchanged' }
  | { kind: 'failed'; permanent: boolean; error: string };

/** What "Refresh preview" did. */
export type RefreshOutcome =
  | 'updated'
  | 'unchanged'
  /** The lookup worked or failed for good, and found nothing. */
  | 'none'
  /** A passing failure: the queue tries again later. */
  | 'failed'
  | 'refused'
  | 'offline'
  | 'unavailable';

export interface PreviewQueueDeps {
  account: Pick<Account, 'userId' | 'deviceId' | 'store' | 'write'>;
  /** `<supabase url>/functions/v1/link-preview` */
  endpoint: string;
  /** Sent as `apikey` (the gateway wants it with a user JWT). */
  anonKey?: string;
  fetch: typeof fetch;
  /** The session's access token; `refresh` after a 401. Null without a valid session. */
  token(refresh: boolean): Promise<string | null>;
  online(): boolean;
  /** This tab holds the library lock. */
  active?(): boolean;
  now(): number;
  /** setTimeout, for tests. Returns a cancel function. */
  schedule?(fn: () => void, ms: number): () => void;
  /** Lookups in any hour (PREVIEW_PER_HOUR; tests set fewer). */
  perHour?: number;
  /**
   * Pages checked before this time whose items have no facts are asked once more, for them
   * (FACTS_RECHECK_BEFORE); without it, a checked page is never asked again for its facts.
   */
  factsBefore?: number;
}

type Result =
  | { ok: true; reply: ServerPreview }
  | { ok: false; error: string; permanent: boolean; global: boolean; retryAfterMs: number | null };

/** 404 is not the page's: link-preview answers 4xx for a page with 400, 403, 413 and 422 only. */
const permanentStatus = (s: number) =>
  s >= 400 && s < 500 && s !== 401 && s !== 404 && s !== 408 && s !== 429;

function retryAfter(res: Response, now: number): number | null {
  const raw = res.headers.get('retry-after');
  if (!raw) return null;
  const s = Number(raw);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

const backoff = (tries: number) =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, tries - 1));

export class PreviewQueue {
  /** start() ran: the queue looks for work by itself. */
  private started = false;
  /** stop() ran: nothing more is asked or written, not even a refresh. */
  private stopped = false;
  private readonly inflight = new Map<string, Promise<RefreshOutcome>>();
  private readonly states = new Map<string, PreviewState>();
  /** Passing failures per item in this tab, and when it may be asked again. */
  private readonly retries = new Map<string, { tries: number; at: number }>();
  /** A failure that is about the service, not one page (429, 503, network, session). */
  private pausedUntil = 0;
  private serviceFailures = 0;
  /** When this tab's lookups of the last hour started (PREVIEW_PER_HOUR). */
  private asked: number[] = [];
  /** Items this tab asked: a check it wrote is never asked again as a stale one. */
  private readonly rechecked = new Set<string>();
  /** The site of each lookup in flight. */
  private readonly hosts = new Map<string, string>();
  /** This session's answers by page (pageKey): another item of the same page asks nothing. */
  private readonly replies = new Map<string, ServerPreview>();
  private readonly listeners = new Set<() => void>();
  private readonly controllers = new Set<AbortController>();
  private cancelTimer: (() => void) | null = null;
  private pumping: Promise<void> | null = null;
  private again = false;
  /** The most lookups in flight at once (diagnostics and tests). */
  peak = 0;

  constructor(readonly deps: PreviewQueueDeps) {}

  private get account() {
    return this.deps.account;
  }

  /** Lookups may run and write: not stopped, online, and this tab holds the lock. */
  private gate(): boolean {
    return !this.stopped && this.deps.online() && (this.deps.active?.() ?? true);
  }

  start(): void {
    this.started = true;
    this.stopped = false;
    this.kick();
  }

  /** Stops asking and drops what is in flight unwritten (the tab lost the lock or signed out). */
  stop(): void {
    this.started = false;
    this.stopped = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
    for (const c of this.controllers) c.abort();
    this.controllers.clear();
  }

  /** Something changed (rows arrived, the browser came online): look for work. */
  kick(): void {
    void this.pump();
  }

  /** Waits until nothing is in flight and nothing more can start now (tests). */
  async idle(): Promise<void> {
    for (;;) {
      await this.pump();
      while (this.pumping) await this.pumping;
      if (!this.inflight.size) return;
      await Promise.allSettled([...this.inflight.values()]);
    }
  }

  state(itemId: string): PreviewState | undefined {
    return this.states.get(itemId);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setState(itemId: string, state: PreviewState): void {
    this.states.set(itemId, state);
    for (const l of this.listeners) l();
  }

  /** Fills the free slots with the newest items that need a lookup; one pass at a time. */
  private pump(): Promise<void> {
    if (this.pumping) {
      this.again = true;
      return this.pumping;
    }
    this.pumping = this.fill().finally(() => {
      this.pumping = null;
      if (this.again) {
        this.again = false;
        void this.pump();
      }
    });
    return this.pumping;
  }

  private async fill(): Promise<void> {
    if (!this.started || !this.gate()) return;
    const now = this.deps.now();
    if (now < this.pausedUntil) return this.wake(this.pausedUntil - now);
    const free = PREVIEW_CONCURRENCY - this.inflight.size;
    if (free <= 0) return;
    this.asked = this.asked.filter((at) => at > now - HOUR_MS);
    const perHour = this.deps.perHour ?? PREVIEW_PER_HOUR;
    if (this.asked.length >= perHour) return this.wake(this.asked[0] + HOUR_MS - now);
    const waiting = (id: string) => {
      const r = this.retries.get(id);
      return !!r && (r.tries >= MAX_TRIES || r.at > now);
    };
    let found: Row[];
    try {
      found = await this.account.store.latest(
        'items',
        BATCH,
        (r) =>
          wantsPreview(r) &&
          (empty(r.preview_checked_at) ||
            ((staleCheck(r) || factsCheck(r, this.deps.factsBefore)) &&
              !this.rechecked.has(r.id as string))) &&
          !this.inflight.has(r.id as string) &&
          !waiting(r.id as string) &&
          !refusedUrl(sourceUrl(r)!),
      );
    } catch {
      // The local store failed to read (it is closing, or broken): look again later.
      return this.wake(BACKOFF_BASE_MS);
    }
    if (!this.started || !this.gate()) return;
    found.sort((a, b) => createdMs(b) - createdMs(a));
    // A refresh may have started one of them while the store was read; the slots may be fewer.
    // One lookup per site at a time, and no more than the hour allows.
    const busy = new Set(this.hosts.values());
    let slots = Math.min(PREVIEW_CONCURRENCY - this.inflight.size, perHour - this.asked.length);
    for (const item of found) {
      if (slots <= 0) break;
      const host = hostOf(item);
      if (this.inflight.has(item.id as string) || busy.has(host)) continue;
      busy.add(host);
      slots--;
      void this.launch(item, false);
    }
    this.wakeForRetries();
  }

  /** The next time an item that failed may be asked again. */
  private wakeForRetries(): void {
    const now = this.deps.now();
    const next = [...this.retries.values()]
      .filter((r) => r.tries < MAX_TRIES && r.at > now)
      .reduce((min, r) => Math.min(min, r.at), Infinity);
    if (next !== Infinity) this.wake(next - now);
  }

  private wake(ms: number): void {
    if (!this.started) return;
    this.cancelTimer?.();
    const schedule =
      this.deps.schedule ??
      ((fn: () => void, delay: number) => {
        const t = setTimeout(fn, delay);
        return () => clearTimeout(t);
      });
    this.cancelTimer = schedule(
      () => {
        this.cancelTimer = null;
        this.kick();
      },
      Math.max(1000, ms),
    );
  }

  /**
   * Starts one item's lookup. The returned promise never rejects: a local write that throws is a
   * passing failure of that item (it backs off), so the queue neither loops on it nor leaves an
   * unhandled rejection.
   */
  private launch(item: Row, refresh: boolean): Promise<RefreshOutcome> {
    const id = item.id as string;
    // This tab's own check is never taken for a stale one, whatever the clock says.
    this.rechecked.add(id);
    this.hosts.set(id, hostOf(item));
    // Counted now, so a pass cannot start more than the hour allows; given back when no network
    // lookup was needed.
    const at = this.deps.now();
    this.asked.push(at);
    const job: Promise<RefreshOutcome> = this.run(item, refresh, at)
      .catch((error: unknown) => this.wrote(id, error))
      .finally(() => {
        // Only this job's own entry: never one a later launch put there.
        if (this.inflight.get(id) === job) {
          this.inflight.delete(id);
          this.hosts.delete(id);
        }
        if (this.started) this.kick();
      });
    this.inflight.set(id, job);
    this.peak = Math.max(this.peak, this.inflight.size);
    this.setState(id, { kind: 'running' });
    return job;
  }

  /** The item's lookup state goes: nothing to show (the item is gone, or the tab let go). */
  private clearState(itemId: string): void {
    if (!this.states.delete(itemId)) return;
    for (const l of this.listeners) l();
  }

  /** A passing failure of one item: it is asked again after a backoff. */
  private retryLater(itemId: string, error: string, retryAfterMs: number | null): void {
    const tries = (this.retries.get(itemId)?.tries ?? 0) + 1;
    const wait = Math.max(backoff(tries), retryAfterMs ?? 0);
    this.retries.set(itemId, { tries, at: this.deps.now() + wait });
    this.setState(itemId, { kind: 'failed', permanent: false, error });
  }

  /** A local read or write threw during the item's lookup (an IndexedDB quota error, say). */
  private wrote(itemId: string, error: unknown): RefreshOutcome {
    if (!this.gate()) {
      this.clearState(itemId);
      return 'unavailable';
    }
    this.retryLater(itemId, `local ${String(error)}`, null);
    return 'failed';
  }

  private async run(item: Row, refresh: boolean, at: number): Promise<RefreshOutcome> {
    const unasked = () => {
      const i = this.asked.indexOf(at);
      if (i >= 0) this.asked.splice(i, 1);
    };
    const id = item.id as string;
    // "Refresh preview" clears the check first, so a failure leaves the item to the queue.
    if (refresh) await this.account.write('items', id, { preview_checked_at: null });
    else {
      // Nothing to ask: the item has it all, or the page was asked for another item.
      if (
        !factsCheck(item, this.deps.factsBefore) &&
        hasEverything(item, await this.account.store.rowsOfItem('assets', id))
      ) {
        unasked();
        await this.checked(id);
        this.setState(id, { kind: 'done', outcome: 'unchanged' });
        return 'unchanged';
      }
      const known = this.replies.get(pageKey(sourceUrl(item)!)) ?? (await this.sibling(item));
      if (known) {
        unasked();
        const outcome = await this.apply(id, known, false);
        if (outcome === 'gone') {
          this.clearState(id);
          return 'unavailable';
        }
        this.setState(id, { kind: 'done', outcome });
        return outcome;
      }
    }
    const result = await this.lookup(sourceUrl(item)!, refresh ? undefined : id);
    if (!this.gate()) {
      this.clearState(id);
      return 'unavailable';
    }
    const now = this.deps.now();
    if (result.ok) {
      this.serviceFailures = 0;
      this.retries.delete(id);
      // A reply that skipped what this item had is not the whole page.
      if (!(result.reply as { skipped?: boolean }).skipped && !refresh)
        this.replies.set(pageKey(sourceUrl(item)!), result.reply);
      const outcome = await this.apply(id, result.reply, refresh);
      if (outcome === 'gone') {
        // Trashed or purged while it was looked up: if it comes back, the queue takes it again.
        this.clearState(id);
        return 'unavailable';
      }
      this.setState(id, { kind: 'done', outcome });
      return outcome;
    }
    if (result.permanent) {
      this.retries.delete(id);
      await this.checked(id);
      this.setState(id, { kind: 'failed', permanent: true, error: result.error });
      return 'none';
    }
    this.retryLater(id, result.error, result.retryAfterMs);
    if (result.global) {
      this.serviceFailures++;
      const pause = Math.max(backoff(this.serviceFailures), result.retryAfterMs ?? 0);
      this.pausedUntil = Math.max(this.pausedUntil, now + pause);
    }
    return 'failed';
  }

  /** One call to link-preview; a 401 is asked once more with a refreshed token. */
  private async lookup(url: string, itemId?: string): Promise<Result> {
    const passing = (error: string, global: boolean, retryAfterMs: number | null = null) =>
      ({ ok: false, error, permanent: false, global, retryAfterMs }) as const;
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(
      () => controller.abort(new DOMException('link-preview timed out', 'TimeoutError')),
      LOOKUP_TIMEOUT_MS,
    );
    try {
      let res: Response | null = null;
      for (const refresh of [false, true]) {
        const token = await this.deps.token(refresh);
        if (!token) return passing('no_session', true);
        const headers: Record<string, string> = {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        };
        if (this.deps.anonKey) headers.apikey = this.deps.anonKey;
        res = await this.deps.fetch(this.deps.endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(itemId ? { url, item_id: itemId } : { url }),
          signal: controller.signal,
        });
        if (res.status !== 401) break;
        await res.body?.cancel().catch(() => undefined);
      }
      if (!res) return passing('no_session', true);
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.ok) {
        if (!body || typeof body !== 'object') return passing('bad_reply', false);
        return { ok: true, reply: body as unknown as ServerPreview };
      }
      const error = `server_${res.status}${typeof body?.error === 'string' ? ` ${body.error}` : ''}`;
      if (permanentStatus(res.status)) {
        return { ok: false, error, permanent: true, global: false, retryAfterMs: null };
      }
      const global =
        res.status === 401 || res.status === 404 || res.status === 429 || res.status === 503;
      return passing(error, global, retryAfter(res, this.deps.now()));
    } catch (error) {
      return passing(controller.signal.aborted ? 'timeout' : `network ${String(error)}`, true);
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  /**
   * The reply as rows, in one transaction: the asset rows first (02 §1), then the item's fields.
   * The title only when the item has none; the site's fields only where the item lacks them,
   * unless the user asked for a refresh; the preview image is the cover when the item has none or
   * only a failed one.
   */
  private async apply(
    itemId: string,
    reply: ServerPreview,
    refresh: boolean,
  ): Promise<'updated' | 'unchanged' | 'gone'> {
    const { account } = this;
    return account.store.transaction(async () => {
      const item = await account.store.row('items', itemId);
      if (!live(item)) return 'gone';
      const assets = (await account.store.rowsOfItem('assets', itemId)).filter(usable);
      let changed = false;
      let previewId: string | null = null;
      for (const role of ['preview', 'icon'] as const) {
        const asset = validAsset(reply?.[role], role, account.userId);
        if (!asset || assets.some((a) => a.role === role)) continue;
        const assetId = uuid7();
        await account.store.queueUpload(assetId);
        await account.write('assets', assetId, assetRow(account, itemId, asset));
        if (role === 'preview') previewId = assetId;
        changed = true;
      }
      const fields: Fields = { preview_checked_at: new Date(this.deps.now()).toISOString() };
      const title = clip(reply?.title, TITLE_MAX);
      if (title && empty(item.title)) fields.title = title;
      const site: Fields = {
        source_description: clip(reply?.description, DESCRIPTION_MAX),
        source_site_name: clip(reply?.siteName, SITE_NAME_MAX),
        source_theme_color: color(reply?.themeColor),
      };
      for (const [key, value] of Object.entries(site)) {
        if (value === null || value === item[key]) continue;
        if (refresh || empty(item[key])) fields[key] = value;
      }
      if (previewId) {
        const cover =
          typeof item.cover_asset_id === 'string'
            ? await account.store.row('assets', item.cover_asset_id)
            : null;
        // A failed cover (its object was lost, phase 8) is replaced, as extension writeAsset does.
        if (!live(cover) || !usable(cover)) fields.cover_asset_id = previewId;
      }
      Object.assign(fields, factWrites(item, reply?.facts, refresh));
      if (Object.keys(fields).length > 1) changed = true;
      await account.write('items', itemId, fields);
      return changed ? 'updated' : 'unchanged';
    });
  }

  /**
   * What a checked item of the same page found, as a reply: its site fields and the preview and
   * icon link-preview stored. Null when there is none, or it found nothing.
   */
  private async sibling(item: Row): Promise<ServerPreview | null> {
    const key = pageKey(sourceUrl(item)!);
    const [other] = await this.account.store.latest(
      'items',
      1,
      (r) =>
        r.id !== item.id &&
        live(r) &&
        !empty(r.preview_checked_at) &&
        !staleCheck(r) &&
        !factsCheck(r, this.deps.factsBefore) &&
        sourceUrl(r) !== null &&
        pageKey(sourceUrl(r)!) === key,
    );
    if (!other) return null;
    const stored = (await this.account.store.rowsOfItem('assets', other.id as string)).filter(
      (a) => usable(a) && a.state === 'uploaded' && a.acquisition === 'server_fetch',
    );
    const meta = (role: 'preview' | 'icon') => {
      const a = stored.find((x) => x.role === role);
      return a
        ? validAsset({ ...a, final_url: a.source_image_url }, role, this.account.userId)
        : null;
    };
    const reply: ServerPreview = {
      title: null,
      description: (other.source_description as string | null) ?? null,
      siteName: (other.source_site_name as string | null) ?? null,
      themeColor: (other.source_theme_color as string | null) ?? null,
      canonical: null,
      preview: meta('preview'),
      icon: meta('icon'),
      facts: factsOf(other),
    };
    const found =
      reply.description ||
      reply.siteName ||
      reply.themeColor ||
      reply.preview ||
      reply.icon ||
      reply.facts;
    return found ? reply : null;
  }

  /** preview_checked_at, so no device looks this item up again. */
  private async checked(itemId: string): Promise<void> {
    const { account } = this;
    await account.store.transaction(async () => {
      if (!live(await account.store.row('items', itemId))) return;
      await account.write('items', itemId, {
        preview_checked_at: new Date(this.deps.now()).toISOString(),
      });
    });
  }

  /**
   * "Refresh preview": clears the item's check and looks it up now, ahead of the queue and its
   * backoff. A lookup already running for it is waited for instead.
   */
  async refresh(itemId: string): Promise<RefreshOutcome> {
    const running = this.inflight.get(itemId);
    if (running) return running;
    if (!this.deps.online()) return 'offline';
    if (!this.gate()) return 'unavailable';
    let item: Row | null | undefined;
    try {
      item = await this.account.store.row('items', itemId);
    } catch {
      return 'failed';
    }
    if (!item || !wantsPreview(item)) return 'unavailable';
    if (refusedUrl(sourceUrl(item)!)) return 'refused';
    // Another call may have started it while the row was read.
    const started = this.inflight.get(itemId);
    if (started) return started;
    this.retries.delete(itemId);
    return this.launch(item, true);
  }
}

/** A checked item's page facts as link-preview gave them (its kind only when the page set it). */
function factsOf(item: Row): PageFacts | null {
  if (factless(item)) return null;
  const f = (
    item.source_facts && typeof item.source_facts === 'object' ? item.source_facts : {}
  ) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    kind: item.source_kind_by === 'page' ? str(item.source_kind) : null,
    author: str(item.source_author),
    published: str(item.source_published_at),
    section: str(item.source_section),
    minutes: num(f.minutes),
    wordCount: num(f.word_count),
    ingredients: num(f.ingredients),
    yield: str(f.yield),
    isbn: str(f.isbn),
    year: num(f.year),
  };
}

/** The overlay's quiet line about an item's preview, or null when there is nothing to say. */
export type PreviewNote = 'running' | 'refused' | 'retrying' | 'none';

export function previewNote(
  item: Row,
  assets: Row[] | undefined,
  state: PreviewState | undefined,
): PreviewNote | null {
  if (!wantsPreview(item)) return null;
  if (state?.kind === 'running') return 'running';
  const mine = (assets ?? []).filter(usable);
  const pictured = mine.some((a) => a.role === 'screenshot' || a.role === 'preview');
  if (refusedUrl(sourceUrl(item)!)) return pictured ? null : 'refused';
  if (state?.kind === 'failed') return state.permanent ? 'none' : 'retrying';
  if (empty(item.preview_checked_at)) return null;
  const known =
    pictured ||
    mine.some((a) => a.role === 'icon') ||
    !empty(item.source_description) ||
    !empty(item.source_site_name);
  return known ? null : 'none';
}

// link-preview (WP-10.12, LIB-15, CAP-03; ADR-0013 §2): what a saved website looks like, for a
// link the caller's device cannot read itself ("Save link for later" in the extension, the web
// library's preview queue). It fetches the page under the server fetch policy (fetch-url's
// policy.ts, so listing and shopping sites and private addresses are refused on every hop),
// reads its head, falls back to the homepage for a missing site name, description or icon, and
// to the web manifest for icons, then fetches the preview image and the icon with fetch-url's
// fetchImage and stores them under the caller's Storage prefix in bucket derived. It returns
// the metadata and the asset metadata; the caller writes the item fields and the asset rows.
// All the fetches of one request share a time budget (TOTAL_MS): each gets what is left, at most
// its own cap, and the optional ones (homepage, manifest, images) are skipped once it is spent.
// The preview image and the icon are looked up at the same time, and Storage writes stop at the
// request's deadline (DEADLINE_MS), so the answer comes well before the caller gives up (45 s).
// WP-10.39: product and auction pages are read too, for their page metadata only (Open Graph,
// Twitter, the icons, the theme color, JSON-LD's name, brand and image, the canonical URL): never
// a price, a bid, stock or an end time, which stay device-only (05-listing-refresh.md). fetch-url
// and the assistant functions still refuse listing hosts. With `item_id`, the caller's own rows
// say what the item already has: a picture, an icon and a description mean nothing is fetched
// (`skipped`), and a picture or an icon it has is not fetched again.
import {
  type FetchFn,
  fetchImage,
  imageSize,
  sha256Hex,
} from "../fetch-url/handler.ts";
import {
  checkUrl,
  MAX_REDIRECTS,
  PolicyError,
  type Reason,
  type Resolver,
} from "../fetch-url/policy.ts";
import {
  chooseIcon,
  type Manifest,
  needsManifest,
  type PageFacts,
  type PageMeta,
  parseManifest,
  parsePageMeta,
} from "./parse.ts";

/** The page or homepage HTML read; the head is at its start, so a longer page is cut here. */
export const HTML_MAX_BYTES = 2 * 1024 * 1024;
export const MANIFEST_MAX_BYTES = 256 * 1024;
export const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const ICON_MAX_BYTES = 1024 * 1024;
/** Each fetch (page, homepage, manifest, image) has this time cap, redirects included. */
export const TIMEOUT_MS = 10_000;
/** Every fetch of one request together (the extension waits 45 s for the answer). */
export const TOTAL_MS = 20_000;
/** The whole request, Storage writes included; the extension and the library wait 45 s. */
export const DEADLINE_MS = 30_000;
/** An optional fetch is not started with less of the budget left than this. */
const MIN_FETCH_MS = 500;
export const DESCRIPTION_MAX = 1000;
export const SITE_NAME_MAX = 200;
export const TITLE_MAX = 500;
const PREVIEW_TRIES = 3;
const ICON_TRIES = 4;
const PREVIEW_MIN_SIDE = 100;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * The library's origins: Cloudflare Pages, its custom domain (tittyburger.com, where the user
 * opens the library), the dev server and the e2e server.
 */
export const ALLOWED_ORIGINS = new Set([
  "https://saver-library.pages.dev",
  "https://tittyburger.com",
  "https://www.tittyburger.com",
  "http://localhost:5174",
  "http://127.0.0.1:5174",
  "http://localhost:5175",
]);
/** A deployment's own address, `https://<hash>.saver-library.pages.dev`. */
const DEPLOYMENT_ORIGIN = /^https:\/\/[a-z0-9-]+\.saver-library\.pages\.dev$/;

/** The origin is the library's (a listed origin or one of its deployments). */
export function allowedOrigin(origin: string | null): origin is string {
  return !!origin &&
    (ALLOWED_ORIGINS.has(origin) || DEPLOYMENT_ORIGIN.test(origin));
}

export interface Limits {
  htmlMaxBytes: number;
  timeoutMs: number;
  /** The request's budget for all its fetches (default TOTAL_MS). */
  totalMs?: number;
  /** The whole request, Storage writes included (default DEADLINE_MS). */
  deadlineMs?: number;
}

export interface Env {
  supabaseUrl: string;
  anonKey: string;
}

export interface Deps {
  env: Env;
  fetch: FetchFn;
  resolve: Resolver;
  limits?: Limits;
  /** Product and auction pages may be read (link-preview sets it; WP-10.39). */
  listingHosts?: boolean;
}

export interface AssetMeta {
  role: "preview" | "icon";
  acquisition: "server_fetch";
  bucket: "derived";
  storage_path: string;
  sha256: string;
  bytes: number;
  mime: string;
  width: number | null;
  height: number | null;
  source_image_url: string;
  final_url: string;
}

export interface Preview {
  title: string | null;
  /** A product's brand (JSON-LD). */
  brand: string | null;
  description: string | null;
  siteName: string | null;
  themeColor: string | null;
  canonical: string | null;
  preview: AssetMeta | null;
  icon: AssetMeta | null;
  /** What the page says it is and who made it (WP-10.55); null on a skipped or failed look-up. */
  facts: PageFacts | null;
}

const STATUS: Record<Reason | "not_html", number> = {
  invalid_url: 400,
  scheme: 403,
  port: 403,
  denied_host: 403,
  private_address: 403,
  dns_failed: 422,
  too_many_redirects: 422,
  upstream_status: 502,
  not_image: 422,
  not_html: 422,
  too_large: 413,
  timeout: 504,
};

class NotHtml extends Error {}

/** CORS for the library's origins; other origins get no Allow-Origin. */
export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!allowedOrigin(origin)) return { vary: "Origin" };
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers":
      "authorization, apikey, content-type, x-client-info",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

/** Text of at most `max` bytes: the reader stops at the cap or once the head has ended. */
async function readHead(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const latin1 = new TextDecoder("latin1");
  let tail = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = max - total;
    const chunk = value.byteLength > room ? value.subarray(0, room) : value;
    chunks.push(chunk);
    total += chunk.byteLength;
    tail = (tail + latin1.decode(chunk)).slice(-4096);
    if (total >= max || /<\/head\s*>|<body\b/i.test(tail)) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** HTML bytes as text: the header's charset, else the first <meta charset>, else UTF-8. */
export function decodeHtml(bytes: Uint8Array, type: string | null): string {
  const declared = /charset\s*=\s*["']?([\w-]+)/i.exec(type ?? "")?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(
      new TextDecoder("latin1").decode(bytes.subarray(0, 2048)),
    )?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * A text resource (a page or a manifest) under the policy, with fetch-url's redirect rule: at
 * most MAX_REDIRECTS, each hop checked. Throws PolicyError or NotHtml.
 */
export async function fetchText(
  rawUrl: string,
  deps: Deps,
  options: { maxBytes: number; accept: RegExp },
): Promise<{ text: string; finalUrl: string }> {
  const timeoutMs = deps.limits?.timeoutMs ?? TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(
        new DOMException("link-preview time cap", "TimeoutError"),
      );
      reject(new PolicyError("timeout"));
    }, timeoutMs);
  });
  const run = async () => {
    let current = rawUrl;
    for (let hop = 0;; hop++) {
      const { url } = await checkUrl(current, deps.resolve, {
        listingHosts: deps.listingHosts,
      });
      const res = await deps.fetch(url.href, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept:
            "text/html,application/xhtml+xml,application/manifest+json;q=0.9,*/*;q=0.5",
        },
      });
      if (REDIRECTS.has(res.status)) {
        await res.body?.cancel();
        const location = res.headers.get("location");
        if (!location) {
          throw new PolicyError("upstream_status", String(res.status));
        }
        if (hop >= MAX_REDIRECTS) throw new PolicyError("too_many_redirects");
        current = new URL(location, url).href;
        continue;
      }
      if (res.status < 200 || res.status > 299) {
        await res.body?.cancel();
        throw new PolicyError("upstream_status", String(res.status));
      }
      const type = res.headers.get("content-type");
      if (type && !options.accept.test(type)) {
        await res.body?.cancel();
        throw new NotHtml(type);
      }
      const bytes = await readHead(res, options.maxBytes);
      return { text: decodeHtml(bytes, type), finalUrl: url.href };
    }
  };
  const work = run();
  work.catch(() => {}); // the race reports the error
  try {
    return await Promise.race([work, timedOut]);
  } catch (e) {
    controller.abort();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const HTML = /^\s*(text\/html|application\/xhtml\+xml)\b/i;
const JSON_TYPE = /^\s*(application\/(manifest\+)?json|text\/(plain|json))\b/i;

async function readPage(url: string, deps: Deps): Promise<PageMeta> {
  const page = await fetchText(url, deps, {
    maxBytes: deps.limits?.htmlMaxBytes ?? HTML_MAX_BYTES,
    accept: HTML,
  });
  return parsePageMeta(page.text, page.finalUrl);
}

const bareHost = (url: string): string =>
  new URL(url).hostname.toLowerCase().replace(/^www\./, "");

/** The homepage, when it is still this site; null when it cannot be read. */
async function readHomepage(url: string, deps: Deps): Promise<PageMeta | null> {
  try {
    const home = await readPage(new URL("/", url).href, deps);
    return bareHost(home.url) === bareHost(url) ? home : null;
  } catch {
    return null;
  }
}

async function readManifest(url: string, deps: Deps): Promise<Manifest | null> {
  try {
    const file = await fetchText(url, deps, {
      maxBytes: MANIFEST_MAX_BYTES,
      accept: JSON_TYPE,
    });
    return parseManifest(JSON.parse(file.text.replace(/^﻿/, "")), file.finalUrl);
  } catch {
    return null;
  }
}

/** Collapsed whitespace, cut at `max` characters with an ellipsis. */
export function clip(value: string | null, max: number): string | null {
  const v = value?.replace(/\s+/g, " ").trim();
  if (!v) return null;
  const chars = [...v];
  return chars.length <= max
    ? v
    : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Stores an image under the caller's prefix in derived (fetch-url's rule for duplicates). */
async function store(
  role: "preview" | "icon",
  url: string,
  caller: { uid: string; jwt: string },
  deps: Deps,
  deadline: AbortSignal,
): Promise<AssetMeta | null> {
  let image;
  try {
    image = await fetchImage(url, deps, {
      maxBytes: role === "preview" ? PREVIEW_MAX_BYTES : ICON_MAX_BYTES,
      timeoutMs: deps.limits?.timeoutMs ?? TIMEOUT_MS,
    });
  } catch {
    return null;
  }
  const size = imageSize(image.bytes);
  if (
    role === "preview" && size &&
    (size.width < PREVIEW_MIN_SIDE || size.height < PREVIEW_MIN_SIDE)
  ) return null;
  const sha256 = await sha256Hex(image.bytes);
  const storagePath = `${caller.uid}/${sha256}`;
  if (deadline.aborted) return null;
  // An upload cut by the deadline may still have landed: no asset row points to it, and the
  // storage GC removes unreferenced objects (worker maintenance).
  let put: Response;
  let putBody: string;
  try {
    put = await deps.fetch(
      `${deps.env.supabaseUrl}/storage/v1/object/derived/${storagePath}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${caller.jwt}`,
          apikey: deps.env.anonKey,
          "content-type": image.mime,
          "x-upsert": "false",
        },
        body: image.bytes as Uint8Array<ArrayBuffer>,
        signal: deadline,
      },
    );
    putBody = await put.text();
  } catch (e) {
    console.error("link-preview: storage upload failed", String(e));
    return null;
  }
  const duplicate = put.status === 409 ||
    /"statusCode"\s*:\s*"409"/.test(putBody);
  if (!put.ok && !duplicate) {
    console.error("link-preview: storage upload failed", put.status, putBody);
    return null;
  }
  return {
    role,
    acquisition: "server_fetch",
    bucket: "derived",
    storage_path: storagePath,
    sha256,
    bytes: image.bytes.byteLength,
    mime: image.mime,
    width: size?.width ?? null,
    height: size?.height ?? null,
    source_image_url: url,
    final_url: image.finalUrl,
  };
}

/** The time left for one request's fetches, and its deadline for everything. */
class Budget {
  private readonly deadline: number;
  private readonly end = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: Deps) {
    this.deadline = Date.now() + (deps.limits?.totalMs ?? TOTAL_MS);
    this.timer = setTimeout(
      () =>
        this.end.abort(
          new DOMException("link-preview deadline", "TimeoutError"),
        ),
      deps.limits?.deadlineMs ?? DEADLINE_MS,
    );
  }

  /** Aborts at the request's deadline (Storage writes). */
  get signal(): AbortSignal {
    return this.end.signal;
  }

  close(): void {
    clearTimeout(this.timer);
  }

  /**
   * Deps for the next fetch, its time cap cut to what is left; null when less than `min` ms is
   * left (the fetch is skipped).
   */
  next(min = MIN_FETCH_MS): Deps | null {
    const left = this.deadline - Date.now();
    if (left < Math.max(min, 1)) return null;
    return {
      ...this.deps,
      limits: {
        htmlMaxBytes: this.deps.limits?.htmlMaxBytes ?? HTML_MAX_BYTES,
        timeoutMs: Math.min(this.deps.limits?.timeoutMs ?? TIMEOUT_MS, left),
      },
    };
  }
}

async function firstStored(
  role: "preview" | "icon",
  urls: string[],
  caller: { uid: string; jwt: string },
  budget: Budget,
): Promise<AssetMeta | null> {
  for (const url of urls) {
    const deps = budget.next();
    if (!deps || budget.signal.aborted) return null;
    const asset = await store(role, url, caller, deps, budget.signal);
    if (asset) return asset;
  }
  return null;
}

/** The preview of one page for the caller. Throws PolicyError or NotHtml for the page itself. */
/** What the caller's item already has; null when the item is not the caller's or unreadable. */
export interface Has {
  picture: boolean;
  icon: boolean;
  description: boolean;
  facts: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The item's own rows, read with the caller's token (RLS: only the caller's). */
async function itemHas(
  itemId: string,
  caller: { jwt: string },
  deps: Deps,
): Promise<Has | null> {
  const rest = `${deps.env.supabaseUrl}/rest/v1`;
  const headers = {
    authorization: `Bearer ${caller.jwt}`,
    apikey: deps.env.anonKey,
    accept: "application/json",
  };
  try {
    const [items, assets] = await Promise.all([
      deps.fetch(
        `${rest}/items?id=eq.${itemId}&deleted_at=is.null&select=source_description,cover_asset_id,source_facts`,
        { headers },
      ),
      deps.fetch(
        `${rest}/assets?item_id=eq.${itemId}&deleted_at=is.null&state=neq.failed&select=role`,
        { headers },
      ),
    ]);
    if (!items.ok || !assets.ok) return null;
    const [item] = await items.json() as Record<string, unknown>[];
    const roles = (await assets.json() as { role?: string }[]).map((a) =>
      a.role
    );
    if (!item) return null;
    const words = item.source_description;
    return {
      picture: item.cover_asset_id != null ||
        roles.some((r) => r === "preview" || r === "screenshot"),
      icon: roles.includes("icon"),
      description: typeof words === "string" && words.trim() !== "",
      // A page looked up before WP-10.55 has no facts yet: looked up once more for them.
      facts: item.source_facts != null,
    };
  } catch {
    return null;
  }
}

const NOTHING: Preview = {
  title: null,
  brand: null,
  description: null,
  siteName: null,
  themeColor: null,
  canonical: null,
  preview: null,
  icon: null,
  facts: null,
};

export async function preview(
  url: string,
  caller: { uid: string; jwt: string },
  deps: Deps,
  itemId?: string,
): Promise<Preview & { skipped?: true }> {
  const has = itemId && UUID.test(itemId)
    ? await itemHas(itemId, caller, deps)
    : null;
  if (has?.picture && has.icon && has.description && has.facts) {
    return { ...NOTHING, skipped: true };
  }
  const budget = new Budget(deps);
  try {
    return await lookUp(url, caller, deps, budget, has);
  } finally {
    budget.close();
  }
}

async function lookUp(
  url: string,
  caller: { uid: string; jwt: string },
  deps: Deps,
  budget: Budget,
  has: Has | null,
): Promise<Preview> {
  const page = await readPage(url, budget.next(0) ?? deps);
  let home: PageMeta | null = null;
  const wantsIcon = !has?.icon;
  const lacks = !page.siteName || !page.description ||
    (wantsIcon && !page.icons.length);
  const homeDeps = lacks && new URL(page.url).pathname !== "/"
    ? budget.next()
    : null;
  if (homeDeps) home = await readHomepage(page.url, homeDeps);
  const icons = page.icons.length ? page.icons : (home?.icons ?? []);
  const manifestUrl = page.icons.length
    ? (page.manifest ?? home?.manifest)
    : (home?.manifest ?? page.manifest);
  let siteName = page.siteName ?? home?.siteName ?? null;
  let manifest: Manifest | null = null;
  const manifestDeps = manifestUrl &&
      ((wantsIcon && needsManifest(icons)) || !siteName)
    ? budget.next()
    : null;
  if (manifestUrl && manifestDeps) {
    manifest = await readManifest(manifestUrl, manifestDeps);
  }
  siteName ??= manifest?.name ?? manifest?.shortName ?? null;
  // The homepage's image is about the site, not this page: only the page's own images. The
  // preview image and the icon are looked up at the same time.
  const [previewAsset, iconAsset] = await Promise.all([
    firstStored(
      "preview",
      has?.picture ? [] : page.images.map((i) => i.url).slice(0, PREVIEW_TRIES),
      caller,
      budget,
    ),
    firstStored(
      "icon",
      wantsIcon
        ? chooseIcon(icons, manifest?.icons ?? [], page.url).filter((u) =>
          /^https?:/i.test(u)
        ).slice(0, ICON_TRIES)
        : [],
      caller,
      budget,
    ),
  ]);
  return {
    title: clip(page.title, TITLE_MAX),
    brand: clip(page.brand, SITE_NAME_MAX),
    description: clip(
      page.description ?? home?.description ?? null,
      DESCRIPTION_MAX,
    ),
    siteName: clip(siteName, SITE_NAME_MAX),
    themeColor: page.themeColor ?? home?.themeColor ?? manifest?.themeColor ??
      null,
    canonical: page.canonical,
    preview: previewAsset,
    icon: iconAsset,
    facts: page.facts,
  };
}

/** User id for the bearer token, from GoTrue; null when it is missing or invalid. */
async function authenticate(
  req: Request,
  deps: Deps,
): Promise<{ uid: string; jwt: string } | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const res = await deps.fetch(`${deps.env.supabaseUrl}/auth/v1/user`, {
    headers: { authorization: `Bearer ${m[1]}`, apikey: deps.env.anonKey },
  });
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const user = await res.json() as { id?: string };
  return user.id ? { uid: user.id, jwt: m[1] } : null;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const cors = corsHeaders(req);
  const json = (status: number, body: unknown) =>
    Response.json(body, { status, headers: cors });
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const caller = await authenticate(req, deps);
  if (!caller) return json(401, { error: "unauthorized" });

  let url: unknown;
  let itemId: unknown;
  try {
    ({ url, item_id: itemId } = await req.json() as {
      url?: unknown;
      item_id?: unknown;
    });
  } catch {
    return json(400, { error: "invalid_body" });
  }
  if (typeof url !== "string" || url.length > 8192) {
    return json(400, { error: "invalid_url" });
  }

  try {
    const reading = { ...deps, listingHosts: true };
    return json(
      200,
      await preview(
        url,
        caller,
        reading,
        typeof itemId === "string" ? itemId : undefined,
      ),
    );
  } catch (e) {
    if (e instanceof PolicyError) {
      return json(STATUS[e.reason], { error: e.reason });
    }
    if (e instanceof NotHtml) {
      return json(STATUS.not_html, { error: "not_html" });
    }
    console.error("link-preview: fetch failed", e);
    return json(502, { error: "fetch_failed" });
  }
}

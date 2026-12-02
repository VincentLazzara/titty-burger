// deno:link-preview (WP-10.39). Product and auction pages give their page metadata: Open Graph,
// Twitter, the icons, the theme color and JSON-LD's name, brand and image, never a price, a bid,
// stock or an end time (05-listing-refresh.md keeps listing values on the devices). fetch-url's
// own policy still refuses listing hosts. A lookup for an item that already has a picture, an
// icon and a description fetches nothing; one that has some of them fetches only the rest.
import { assert, assertEquals } from "../_shared/assert.ts";
import { sha256Hex } from "../fetch-url/handler.ts";
import { checkUrl, PolicyError, type Resolver } from "../fetch-url/policy.ts";
import { handle, type Preview } from "./handler.ts";
import { parsePageMeta } from "./parse.ts";
import { LOT_HTML, LOT_URL, SHOP_HTML, SHOP_URL } from "./test_pages.ts";

const DNS: Record<string, string[]> = {
  "www.amazon.com": ["93.184.216.10"],
  "m.media-amazon.com": ["93.184.216.11"],
  "hibid.com": ["93.184.216.12"],
  "cdn.hibid.com": ["93.184.216.13"],
  "intranet.example": ["10.0.0.7"],
};
const resolve: Resolver = (host, type) =>
  Promise.resolve(
    (DNS[host] ?? []).filter((a) => a.includes(":") === (type === "AAAA")),
  );
const ENV = { supabaseUrl: "http://stack.test", anonKey: "anon-key" };
const UID = "0199b0a4-0000-7000-8000-000000000001";
const ITEM = "0199b0a4-0000-7000-8000-0000000000aa";

function png(width: number, height: number, salt = 0): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  b.set(new TextEncoder().encode("IHDR"), 12);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  b[32] = salt;
  return b;
}
const html = (body: string) => () =>
  new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const image = (bytes: Uint8Array) => () =>
  new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: { "content-type": "image/png" },
  });

/** The item and assets the caller's own rows hold, as PostgREST gives them. */
interface Rows {
  item?: Record<string, unknown> | null;
  assets?: Record<string, unknown>[];
}

function stack(routes: Record<string, () => Response>, rows: Rows = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchMock = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === `${ENV.supabaseUrl}/auth/v1/user`) {
      return Promise.resolve(Response.json({ id: UID }));
    }
    if (url.startsWith(`${ENV.supabaseUrl}/storage/`)) {
      return Promise.resolve(Response.json({ Key: "x" }));
    }
    if (url.startsWith(`${ENV.supabaseUrl}/rest/v1/items?`)) {
      return Promise.resolve(Response.json(rows.item ? [rows.item] : []));
    }
    if (url.startsWith(`${ENV.supabaseUrl}/rest/v1/assets?`)) {
      return Promise.resolve(Response.json(rows.assets ?? []));
    }
    const route = routes[url];
    return Promise.resolve(
      route ? route() : new Response("not found", { status: 404 }),
    );
  };
  return {
    calls,
    fetched: () =>
      calls.map((c) => c.url).filter((u) => !u.startsWith(ENV.supabaseUrl)),
    rest: () => calls.filter((c) => c.url.includes("/rest/v1/")),
    deps: { env: ENV, fetch: fetchMock, resolve },
  };
}

const post = (body: unknown) =>
  new Request("http://fn.test/link-preview", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer user-jwt",
    },
    body: JSON.stringify(body),
  });

const SHOT = png(1500, 1500, 3);
const TOUCH = png(192, 192, 4);
const LOT_IMG = png(1200, 900, 5);
const LOT_ICON = png(196, 196, 6);
const LOT_IMAGE_URL = "https://cdn.hibid.com/img.axd?id=2611001&w=1200";

/** Words a reply must never carry: listing values stay on the devices. */
const LISTING_WORDS =
  /189\.99|\$35|35\.00|price|current bid|InStock|availability|Ends |Nov 9/i;

Deno.test("listing: a product page gives its JSON-LD name, brand and picture, never its price", async () => {
  const s = stack({
    [SHOP_URL]: html(SHOP_HTML),
    "https://m.media-amazon.com/images/I/shower-main.jpg": image(SHOT),
    "https://m.media-amazon.com/images/G/01/touch-icon-192.png": image(TOUCH),
  });
  const res = await handle(post({ url: SHOP_URL }), s.deps);
  assertEquals(res.status, 200);
  const body = await res.json() as Preview;
  assertEquals(body.title, '13" Rainfall Shower System, Brushed Nickel');
  assertEquals(body.brand, "Showerline");
  assertEquals(
    body.description,
    "Rainfall shower head and handheld sprayer with a pressure-balance valve.",
  );
  assertEquals(
    body.canonical,
    "https://www.amazon.com/Rainfall-Shower-System/dp/B0SHOWER13",
  );
  assertEquals(body.preview?.sha256, await sha256Hex(SHOT));
  assertEquals(
    body.preview?.source_image_url,
    "https://m.media-amazon.com/images/I/shower-main.jpg",
  );
  assertEquals(body.icon?.sha256, await sha256Hex(TOUCH));
  assertEquals(Object.keys(body).sort(), [
    "brand",
    "canonical",
    "description",
    "facts",
    "icon",
    "preview",
    "siteName",
    "themeColor",
    "title",
  ]);
  assert(!LISTING_WORDS.test(JSON.stringify(body)), JSON.stringify(body));
  assertEquals(
    body.facts?.kind,
    "product",
    "the page's own JSON-LD says what it is",
  );
});

Deno.test("listing: an auction lot gives its Open Graph picture and icon, never its bid or end", async () => {
  const s = stack({
    [LOT_URL]: html(LOT_HTML),
    [LOT_IMAGE_URL]: image(LOT_IMG),
    "https://hibid.com/favicon-196.png": image(LOT_ICON),
  });
  const body = await (await handle(post({ url: LOT_URL }), s.deps))
    .json() as Preview;
  assertEquals(body.title, "Brass Restroom Sign");
  assertEquals(body.siteName, "HiBid");
  assertEquals(body.themeColor, "#0b5ea8");
  assertEquals(body.preview?.sha256, await sha256Hex(LOT_IMG));
  assertEquals(body.icon?.sha256, await sha256Hex(LOT_ICON));
  assert(!LISTING_WORDS.test(JSON.stringify(body)), JSON.stringify(body));
});

Deno.test("listing: a listing page that redirects to a private address is still refused", async () => {
  const s = stack({
    [LOT_URL]: () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://intranet.example/admin" },
      }),
  });
  const res = await handle(post({ url: LOT_URL }), s.deps);
  assertEquals(res.status, 403);
  assertEquals(await res.json(), { error: "private_address" });
});

Deno.test("listing: fetch-url's policy still refuses listing hosts; link-preview's lets them read", async () => {
  let refused = false;
  try {
    await checkUrl("https://hibid.com/lot/1", resolve);
  } catch (e) {
    refused = e instanceof PolicyError && e.reason === "denied_host";
  }
  assert(refused);
  const { url } = await checkUrl("https://hibid.com/lot/1", resolve, {
    listingHosts: true,
  });
  assertEquals(url.hostname, "hibid.com");
});

Deno.test("parse: JSON-LD gives a name, a brand and images; bad JSON-LD is ignored", () => {
  const meta = parsePageMeta(SHOP_HTML, SHOP_URL);
  assertEquals(meta.title, '13" Rainfall Shower System, Brushed Nickel');
  assertEquals(meta.brand, "Showerline");
  assertEquals(meta.images.map((i) => i.url), [
    "https://m.media-amazon.com/images/I/shower-main.jpg",
    "https://m.media-amazon.com/images/I/shower-2.jpg",
  ]);
  const plain = parsePageMeta(
    `<head><script type="application/ld+json">{"@type":"Article","headline":"H","image":{"url":"/a.jpg"},"brand":"Not a product"}</script><title>T</title></head>`,
    "https://news.example/a",
  );
  assertEquals(plain.title, "T");
  assertEquals(plain.brand, null);
  assertEquals(plain.images.map((i) => i.url), ["https://news.example/a.jpg"]);
});

Deno.test("skip: an item with a picture, an icon, a description and facts fetches nothing", async () => {
  const s = stack({ [SHOP_URL]: html(SHOP_HTML) }, {
    item: {
      source_description: "Has words",
      cover_asset_id: "c1",
      source_facts: {},
    },
    assets: [{ role: "icon" }, { role: "original" }],
  });
  const res = await handle(post({ url: SHOP_URL, item_id: ITEM }), s.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    title: null,
    brand: null,
    description: null,
    siteName: null,
    themeColor: null,
    canonical: null,
    preview: null,
    icon: null,
    facts: null,
    skipped: true,
  });
  assertEquals(s.fetched(), []);
  // The caller's own rows, read with the caller's token.
  const rest = s.rest();
  assertEquals(rest.length, 2);
  assert(rest[0].url.includes(`id=eq.${ITEM}`), rest[0].url);
  assertEquals(
    new Headers(rest[0].init?.headers).get("authorization"),
    "Bearer user-jwt",
  );
});

Deno.test("skip: an item with a preview image fetches only its icon; one with an icon only its picture", async () => {
  const routes = {
    [SHOP_URL]: html(SHOP_HTML),
    "https://m.media-amazon.com/images/I/shower-main.jpg": image(SHOT),
    "https://m.media-amazon.com/images/G/01/touch-icon-192.png": image(TOUCH),
  };
  const pictured = stack(routes, {
    item: { source_description: null, cover_asset_id: null },
    assets: [{ role: "preview" }],
  });
  const a =
    await (await handle(post({ url: SHOP_URL, item_id: ITEM }), pictured.deps))
      .json() as Preview;
  assertEquals(a.preview, null);
  assertEquals(a.icon?.sha256, await sha256Hex(TOUCH));
  // The page has no site name: its homepage is read for one, as before.
  assertEquals(pictured.fetched(), [
    SHOP_URL,
    "https://www.amazon.com/",
    "https://m.media-amazon.com/images/G/01/touch-icon-192.png",
  ]);
  const iconed = stack(routes, {
    item: { source_description: "x", cover_asset_id: null },
    assets: [{ role: "icon" }],
  });
  const b =
    await (await handle(post({ url: SHOP_URL, item_id: ITEM }), iconed.deps))
      .json() as Preview;
  assertEquals(b.icon, null);
  assertEquals(b.preview?.sha256, await sha256Hex(SHOT));
  assertEquals(iconed.fetched(), [
    SHOP_URL,
    "https://www.amazon.com/",
    "https://m.media-amazon.com/images/I/shower-main.jpg",
  ]);
});

Deno.test("skip: an item that is not the caller's, or a bad id, is looked up as before", async () => {
  const s = stack({ [SHOP_URL]: html(SHOP_HTML) }, { item: null });
  const res = await handle(post({ url: SHOP_URL, item_id: ITEM }), s.deps);
  assertEquals(res.status, 200);
  assertEquals(s.fetched()[0], SHOP_URL);
  const bad = stack({ [SHOP_URL]: html(SHOP_HTML) });
  await handle(post({ url: SHOP_URL, item_id: "x&select=*" }), bad.deps);
  assertEquals(bad.rest(), []);
});

Deno.test("skip: an item saved before page facts is looked up once more for them (WP-10.55)", async () => {
  const s = stack({ [SHOP_URL]: html(SHOP_HTML) }, {
    item: {
      source_description: "Has words",
      cover_asset_id: "c1",
      source_facts: null,
    },
    assets: [{ role: "icon" }, { role: "original" }],
  });
  const res = await handle(post({ url: SHOP_URL, item_id: ITEM }), s.deps);
  const body = await res.json() as Preview & { skipped?: true };
  assertEquals(body.skipped, undefined);
  assertEquals(body.facts?.kind, "product");
  assert(s.fetched().includes(SHOP_URL), "the head is fetched");
  assert(s.rest()[0].url.includes("source_facts"), s.rest()[0].url);
});

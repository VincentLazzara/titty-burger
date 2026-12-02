// deno:link-preview (WP-10.12). Runs without permissions: DNS, the network and Storage are
// injected. Metadata from a page and its homepage; the preview image and the icon stored under
// the caller's prefix in derived; listing sites and private addresses refused on every hop;
// size and time caps; CORS for the library's origins. Listing sites are read for their page
// metadata since WP-10.39 (listing_test.ts).
import { assert, assertEquals } from "../_shared/assert.ts";
import { sha256Hex } from "../fetch-url/handler.ts";
import type { Resolver } from "../fetch-url/policy.ts";
import {
  ALLOWED_ORIGINS,
  allowedOrigin,
  type AssetMeta,
  DEADLINE_MS,
  DESCRIPTION_MAX,
  fetchText,
  handle,
  HTML_MAX_BYTES,
  type Preview,
  TOTAL_MS,
} from "./handler.ts";
import { NEWS_HTML, NEWS_URL } from "./test_pages.ts";

const DNS: Record<string, string[]> = {
  "www.harbourledger.example": ["93.184.215.40"],
  "i.harbourledger.example": ["93.184.215.41"],
  "assets.harbourledger.example": ["93.184.215.42"],
  "ledgerly.example": ["93.184.215.43"],
  "www.ledgerly.example": ["93.184.215.43"],
  "cdn.ledgerly.example": ["93.184.215.44"],
  "intranet.example": ["10.0.0.7"],
  "hibid.com": ["93.184.215.30"],
  "slow.example": ["93.184.215.45"],
  "big.example": ["93.184.215.46"],
  "parked.example": ["93.184.215.47"],
};
const resolve: Resolver = (host, type) =>
  Promise.resolve(
    (DNS[host] ?? []).filter((a) => a.includes(":") === (type === "AAAA")),
  );

const ENV = { supabaseUrl: "http://stack.test", anonKey: "anon-key" };
const UID = "0199b0a4-0000-7000-8000-000000000001";

/** A PNG header (signature + IHDR) of the given size. */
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

type Route = () => Response | Promise<Response>;

const html = (body: string, type = "text/html; charset=utf-8") => () =>
  new Response(body, { headers: { "content-type": type } });
const image = (bytes: Uint8Array, type = "image/png") => () =>
  new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: { "content-type": type },
  });
const redirect = (location: string) => () =>
  new Response(null, { status: 302, headers: { location } });

interface Call {
  url: string;
  init?: RequestInit;
}

function stack(
  routes: Record<string, Route>,
  storage: (init?: RequestInit) => Response | Promise<Response> = () =>
    Response.json({ Key: "x" }),
) {
  const calls: Call[] = [];
  const fetchMock = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === `${ENV.supabaseUrl}/auth/v1/user`) {
      const auth = new Headers(init?.headers).get("authorization");
      return Promise.resolve(
        auth === "Bearer user-jwt"
          ? Response.json({ id: UID })
          : Response.json({ msg: "invalid JWT" }, { status: 401 }),
      );
    }
    if (url.startsWith(`${ENV.supabaseUrl}/storage/`)) {
      return Promise.resolve(storage(init));
    }
    const route = routes[url];
    return Promise.resolve(
      route ? route() : new Response("not found", { status: 404 }),
    );
  };
  const fetched = () =>
    calls.map((c) => c.url).filter((u) => !u.startsWith(ENV.supabaseUrl));
  const stored = () =>
    calls.filter((c) => c.url.includes("/storage/")).map((c) => c.url);
  return {
    calls,
    fetched,
    stored,
    deps: { env: ENV, fetch: fetchMock, resolve },
  };
}

function post(
  body: unknown,
  options: { jwt?: string | null; origin?: string } = {},
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const jwt = options.jwt === undefined ? "user-jwt" : options.jwt;
  if (jwt) headers.authorization = `Bearer ${jwt}`;
  if (options.origin) headers.origin = options.origin;
  return new Request("http://fn.test/link-preview", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const PREVIEW = png(1200, 630, 1);
const ICON = png(180, 180, 2);

Deno.test("handler: a page's metadata, its preview image and its best icon", async () => {
  const s = stack({
    [NEWS_URL]: html(NEWS_HTML),
    "https://i.harbourledger.example/img/2400.jpg?width=1200&s=4be1": image(
      PREVIEW,
    ),
    "https://assets.harbourledger.example/icons/apple-touch-icon-180.png":
      image(ICON),
  });
  const res = await handle(post({ url: NEWS_URL }), s.deps);
  assertEquals(res.status, 200);
  const body = await res.json() as Preview;
  const previewSha = await sha256Hex(PREVIEW);
  const iconSha = await sha256Hex(ICON);
  assertEquals(body, {
    title: "Walnut prices climb as mills close",
    brand: null,
    description:
      "Three of the region's last hardwood mills shut this winter. Furniture makers say walnut now costs twice what it did in 2024 &amp; supply is thin.",
    siteName: "The Harbour Ledger",
    themeColor: "#052962",
    canonical: NEWS_URL,
    preview: {
      role: "preview",
      acquisition: "server_fetch",
      bucket: "derived",
      storage_path: `${UID}/${previewSha}`,
      sha256: previewSha,
      bytes: PREVIEW.byteLength,
      mime: "image/png",
      width: 1200,
      height: 630,
      source_image_url:
        "https://i.harbourledger.example/img/2400.jpg?width=1200&s=4be1",
      final_url:
        "https://i.harbourledger.example/img/2400.jpg?width=1200&s=4be1",
    } satisfies AssetMeta,
    icon: {
      role: "icon",
      acquisition: "server_fetch",
      bucket: "derived",
      storage_path: `${UID}/${iconSha}`,
      sha256: iconSha,
      bytes: ICON.byteLength,
      mime: "image/png",
      width: 180,
      height: 180,
      source_image_url:
        "https://assets.harbourledger.example/icons/apple-touch-icon-180.png",
      final_url:
        "https://assets.harbourledger.example/icons/apple-touch-icon-180.png",
    } satisfies AssetMeta,
    // The page does not say what it is or who wrote it: nothing is made up.
    facts: {
      kind: null,
      author: null,
      published: null,
      section: null,
      minutes: null,
      wordCount: null,
      ingredients: null,
      yield: null,
      isbn: null,
      year: null,
    },
  });
  // The page had a name, a description and sharp icons: no homepage, no manifest.
  assertEquals(s.fetched(), [
    NEWS_URL,
    "https://i.harbourledger.example/img/2400.jpg?width=1200&s=4be1",
    "https://assets.harbourledger.example/icons/apple-touch-icon-180.png",
  ]);
  assertEquals(s.stored(), [
    `${ENV.supabaseUrl}/storage/v1/object/derived/${UID}/${previewSha}`,
    `${ENV.supabaseUrl}/storage/v1/object/derived/${UID}/${iconSha}`,
  ]);
  const put = s.calls.find((c) => c.url.includes("/storage/"))!;
  const h = new Headers(put.init?.headers);
  assertEquals(h.get("authorization"), "Bearer user-jwt");
  assertEquals(h.get("x-upsert"), "false");
});

Deno.test("handler: the homepage fills what the page lacks; the manifest gives the icon", async () => {
  const s = stack({
    "https://ledgerly.example/changelog/2026-11": html(
      `<head><title>November changelog</title>
       <meta property="og:image" content="/og/changelog.png"></head>`,
    ),
    // The homepage redirects to www: still this site.
    "https://ledgerly.example/": redirect("https://www.ledgerly.example/"),
    "https://www.ledgerly.example/": html(
      `<head><meta name="description" content="Ledgerly is the planning tool for product teams.">
       <meta name="application-name" content="Ledgerly">
       <meta name="theme-color" content="#F7F8F8">
       <meta property="og:image" content="/og/home.png">
       <link rel="icon" href="/favicon-16.png" sizes="16x16">
       <link rel="manifest" href="/site.webmanifest"></head>`,
    ),
    "https://www.ledgerly.example/site.webmanifest": () =>
      Response.json({
        name: "Ledgerly",
        icons: [{
          src: "https://cdn.ledgerly.example/i/512.png",
          sizes: "512x512",
        }],
      }, { headers: { "content-type": "application/manifest+json" } }),
    "https://ledgerly.example/og/changelog.png": image(PREVIEW),
    "https://cdn.ledgerly.example/i/512.png": image(png(512, 512)),
  });
  const res = await handle(
    post({ url: "https://ledgerly.example/changelog/2026-11" }),
    s.deps,
  );
  assertEquals(res.status, 200);
  const body = await res.json() as Preview;
  assertEquals(body.title, "November changelog");
  assertEquals(body.siteName, "Ledgerly");
  assertEquals(
    body.description,
    "Ledgerly is the planning tool for product teams.",
  );
  assertEquals(body.themeColor, "#f7f8f8");
  // The page's own image, never the homepage's.
  assertEquals(
    body.preview?.source_image_url,
    "https://ledgerly.example/og/changelog.png",
  );
  assertEquals(
    body.icon?.source_image_url,
    "https://cdn.ledgerly.example/i/512.png",
  );
  assert(!s.fetched().includes("https://www.ledgerly.example/og/home.png"));
});

Deno.test("handler: a homepage on another site is not used; a broken image is skipped", async () => {
  const s = stack({
    "https://ledgerly.example/a": html(
      `<head><title>A</title>
       <meta property="og:image" content="https://cdn.ledgerly.example/missing.png">
       <meta property="og:image" content="https://cdn.ledgerly.example/tiny.png">
       <meta name="twitter:image" content="https://cdn.ledgerly.example/ok.png"></head>`,
    ),
    "https://ledgerly.example/": redirect("https://parked.example/"),
    "https://parked.example/": html(
      `<head><meta property="og:site_name" content="Parked"><meta name="description" content="Buy this domain"></head>`,
    ),
    "https://cdn.ledgerly.example/tiny.png": image(png(1, 1)),
    "https://cdn.ledgerly.example/ok.png": image(PREVIEW),
  });
  const body =
    await (await handle(post({ url: "https://ledgerly.example/a" }), s.deps))
      .json() as Preview;
  assertEquals(body.siteName, null);
  assertEquals(body.description, null);
  assertEquals(
    body.preview?.source_image_url,
    "https://cdn.ledgerly.example/ok.png",
  );
  // No icon anywhere: /favicon.ico was tried and was not there.
  assertEquals(body.icon, null);
  assert(s.fetched().includes("https://ledgerly.example/favicon.ico"));
});

Deno.test("handler: private addresses and odd addresses are refused, also after a redirect", async () => {
  for (
    const [url, routes, status, error] of [
      ["http://intranet.example/wiki", {}, 403, "private_address"],
      ["http://169.254.169.254/latest/meta-data/", {}, 403, "private_address"],
      ["ftp://ledgerly.example/a", {}, 403, "scheme"],
      ["https://ledgerly.example:8443/a", {}, 403, "port"],
      ["not a url", {}, 400, "invalid_url"],
      [
        "https://ledgerly.example/in",
        { "https://ledgerly.example/in": redirect("http://intranet.example/") },
        403,
        "private_address",
      ],
    ] as [string, Record<string, Route>, number, string][]
  ) {
    const s = stack(routes);
    const res = await handle(post({ url }), s.deps);
    assertEquals(res.status, status, url);
    assertEquals(await res.json(), { error }, url);
    assertEquals(s.stored(), [], url);
    for (const fetched of s.fetched()) {
      assert(
        !fetched.includes("hibid") && !fetched.includes("intranet"),
        fetched,
      );
    }
  }
});

Deno.test("handler: images on private addresses are not fetched", async () => {
  const s = stack({
    "https://ledgerly.example/p": html(
      `<head><title>P</title><meta name="description" content="d">
       <meta property="og:site_name" content="Ledgerly">
       <meta property="og:image" content="https://images.hibid.com/lot.jpg">
       <link rel="apple-touch-icon" href="http://intranet.example/icon.png"></head>`,
    ),
  });
  const body =
    await (await handle(post({ url: "https://ledgerly.example/p" }), s.deps))
      .json() as Preview;
  assertEquals(body.preview, null);
  assertEquals(s.fetched().filter((u) => /hibid|intranet/.test(u)), []);
});

Deno.test("handler: too many redirects, not HTML, upstream errors", async () => {
  const hops: Record<string, Route> = {};
  for (let i = 0; i < 5; i++) {
    hops[`https://ledgerly.example/r${i}`] = redirect(
      `https://ledgerly.example/r${i + 1}`,
    );
  }
  const cases: [string, Record<string, Route>, number, string][] = [
    ["https://ledgerly.example/r0", hops, 422, "too_many_redirects"],
    [
      "https://ledgerly.example/file.pdf",
      {
        "https://ledgerly.example/file.pdf": () =>
          new Response("%PDF", {
            headers: { "content-type": "application/pdf" },
          }),
      },
      422,
      "not_html",
    ],
    ["https://ledgerly.example/gone", {}, 502, "upstream_status"],
  ];
  for (const [url, routes, status, error] of cases) {
    const res = await handle(post({ url }), stack(routes).deps);
    assertEquals(res.status, status, url);
    assertEquals(await res.json(), { error }, url);
  }
});

Deno.test("caps: a long page is read only up to the cap, and a stalled one times out", async () => {
  // A head after 3 MiB of comment is past the 2 MiB cap: the page reads as having no head.
  let pulled = 0;
  const big = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulled === 0) {
            controller.enqueue(new TextEncoder().encode("<html><!--"));
          }
          pulled += 1;
          if (pulled > 300) controller.close();
          else controller.enqueue(new Uint8Array(16 * 1024).fill(0x61));
        },
      }),
      { headers: { "content-type": "text/html" } },
    );
  const s = stack({ "https://big.example/": big });
  const page = await fetchText("https://big.example/", s.deps, {
    maxBytes: HTML_MAX_BYTES,
    accept: /text\/html/,
  });
  assert(page.text.length <= HTML_MAX_BYTES);
  assert(pulled < 200, `read ${pulled} chunks`);

  // The reader stops at </head> without reading the body.
  let bodyChunks = 0;
  const early = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode("<head><title>Early</title></head>"),
          );
        },
        pull(controller) {
          bodyChunks += 1;
          controller.enqueue(new Uint8Array(1024).fill(0x62));
        },
      }),
      { headers: { "content-type": "text/html" } },
    );
  const e = stack({ "https://big.example/early": early });
  const body =
    await (await handle(post({ url: "https://big.example/early" }), e.deps))
      .json() as Preview;
  assertEquals(body.title, "Early");
  assert(bodyChunks < 3, `read ${bodyChunks} body chunks`);

  const stalled = stack({
    "https://slow.example/": () => new Promise<Response>(() => {}),
  });
  const res = await handle(post({ url: "https://slow.example/" }), {
    ...stalled.deps,
    limits: { htmlMaxBytes: HTML_MAX_BYTES, timeoutMs: 50 },
  });
  assertEquals(res.status, 504);
  assertEquals(await res.json(), { error: "timeout" });
});

Deno.test("caps: one request has a total time budget; optional fetches past it are skipped", async () => {
  // The page answers at once; its homepage stalls and uses up the budget. The manifest, the
  // preview image and the icons are not fetched, and the page's own fields still come back.
  const s = stack({
    "https://slow.example/page": html(
      `<head><title>Slow site</title>
       <meta property="og:image" content="https://slow.example/og.png"></head>`,
    ),
    "https://slow.example/": () => new Promise<Response>(() => {}),
    "https://slow.example/og.png": image(PREVIEW),
  });
  const started = Date.now();
  const res = await handle(post({ url: "https://slow.example/page" }), {
    ...s.deps,
    limits: { htmlMaxBytes: HTML_MAX_BYTES, timeoutMs: 5_000, totalMs: 700 },
  });
  const took = Date.now() - started;
  assertEquals(res.status, 200);
  const body = await res.json() as Preview;
  assertEquals(body.title, "Slow site");
  assertEquals(body.preview, null);
  assertEquals(body.icon, null);
  assertEquals(s.fetched(), [
    "https://slow.example/page",
    "https://slow.example/",
  ]);
  assert(took < 2_000, `took ${took} ms`);
  assertEquals(TOTAL_MS, 20_000);
});

const delayed = (ms: number, route: Route): Route => () =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(route()), ms));

Deno.test("caps: the preview image and the icon are looked up at the same time", async () => {
  // Each image takes 800 ms; the budget is 1.5 s. One after the other, the icon would find too
  // little of the budget left and be skipped. The two requests are open at once (no wall-clock
  // bound, which a loaded machine could miss).
  let open = 0;
  let most = 0;
  const overlapping = (route: Route): Route => async () => {
    open++;
    most = Math.max(most, open);
    try {
      return await delayed(800, route)();
    } finally {
      open--;
    }
  };
  const s = stack({
    "https://ledgerly.example/both": html(
      `<head><title>Both</title><meta name="description" content="D">
       <meta property="og:site_name" content="Ledgerly">
       <meta property="og:image" content="https://cdn.ledgerly.example/og.png">
       <link rel="apple-touch-icon" href="/t.png"></head>`,
    ),
    "https://cdn.ledgerly.example/og.png": overlapping(image(PREVIEW)),
    "https://ledgerly.example/t.png": overlapping(image(ICON)),
  });
  const res = await handle(post({ url: "https://ledgerly.example/both" }), {
    ...s.deps,
    limits: { htmlMaxBytes: HTML_MAX_BYTES, timeoutMs: 5_000, totalMs: 1_500 },
  });
  const body = await res.json() as Preview;
  assertEquals(body.preview?.width, 1200);
  assertEquals(body.icon?.width, 180);
  assertEquals(most, 2);
});

Deno.test("caps: Storage writes end by the request deadline, well before the caller gives up", async () => {
  // The images answer at once; Storage never does. The request still answers, without them.
  const s = stack(
    {
      "https://ledgerly.example/stuck": html(
        `<head><title>Stuck</title><meta name="description" content="D">
         <meta property="og:site_name" content="Ledgerly">
         <meta property="og:image" content="https://cdn.ledgerly.example/og.png">
         <link rel="apple-touch-icon" href="/t.png"></head>`,
      ),
      "https://cdn.ledgerly.example/og.png": image(PREVIEW),
      "https://ledgerly.example/t.png": image(ICON),
    },
    (init) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal!.reason));
      }),
  );
  let hung: ReturnType<typeof setTimeout> | undefined;
  const started = Date.now();
  const res = await Promise.race([
    handle(post({ url: "https://ledgerly.example/stuck" }), {
      ...s.deps,
      limits: {
        htmlMaxBytes: HTML_MAX_BYTES,
        timeoutMs: 5_000,
        totalMs: 1_000,
        deadlineMs: 1_200,
      },
    }),
    new Promise<"hung">((resolve) => {
      hung = setTimeout(() => resolve("hung"), 4_000);
    }),
  ]);
  clearTimeout(hung);
  assert(res !== "hung", "the request never answered");
  const took = Date.now() - started;
  assertEquals(res.status, 200);
  const body = await res.json() as Preview;
  assertEquals(body.title, "Stuck");
  assertEquals(body.preview, null);
  assertEquals(body.icon, null);
  assert(took < 2_000, `took ${took} ms`);
  // The extension and the web library wait 45 s for the answer.
  assert(DEADLINE_MS <= 30_000 && TOTAL_MS < DEADLINE_MS);
});

Deno.test("caps: long text is clipped; an image over its cap is not stored", async () => {
  const s = stack({
    "https://ledgerly.example/long": html(
      `<head><title>Long</title><meta name="description" content="${
        "word ".repeat(400)
      }">
       <meta property="og:site_name" content="Ledgerly">
       <meta property="og:image" content="https://cdn.ledgerly.example/huge.png">
       <link rel="apple-touch-icon" href="/t.png"></head>`,
    ),
    "https://cdn.ledgerly.example/huge.png": () =>
      new Response(null, {
        headers: {
          "content-type": "image/png",
          "content-length": String(50 * 1024 * 1024),
        },
      }),
    "https://ledgerly.example/t.png": image(ICON),
  });
  const body =
    await (await handle(post({ url: "https://ledgerly.example/long" }), s.deps))
      .json() as Preview;
  assertEquals([...body.description!].length, DESCRIPTION_MAX);
  assert(body.description!.endsWith("…"));
  assertEquals(body.preview, null);
  assertEquals(body.icon?.width, 180);
});

Deno.test("handler: a user JWT is required; other methods and bad bodies", async () => {
  const s = stack({});
  assertEquals(
    (await handle(post({ url: NEWS_URL }, { jwt: null }), s.deps)).status,
    401,
  );
  assertEquals(
    (await handle(post({ url: NEWS_URL }, { jwt: "forged" }), s.deps)).status,
    401,
  );
  assertEquals(s.fetched(), []);
  const get = await handle(new Request("http://fn.test/link-preview"), s.deps);
  assertEquals(get.status, 405);
  assertEquals((await handle(post({}), s.deps)).status, 400);
});

Deno.test("CORS: the library's origins get a preflight and Allow-Origin; others do not", async () => {
  for (const origin of ALLOWED_ORIGINS) {
    const preflight = await handle(
      new Request("http://fn.test/link-preview", {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers":
            "authorization, apikey, content-type",
        },
      }),
      stack({}).deps,
    );
    assertEquals(preflight.status, 204, origin);
    assertEquals(preflight.headers.get("access-control-allow-origin"), origin);
    const allowed = preflight.headers.get("access-control-allow-headers") ?? "";
    for (const h of ["authorization", "apikey", "content-type"]) {
      assert(allowed.includes(h), `${origin}: ${h}`);
    }
    assert(
      (preflight.headers.get("access-control-allow-methods") ?? "").includes(
        "POST",
      ),
    );
    // Errors carry the header too, so the library can read them.
    const denied = await handle(
      post({ url: "https://hibid.com/x" }, { origin }),
      stack({}).deps,
    );
    assertEquals(denied.headers.get("access-control-allow-origin"), origin);
    const unauthorized = await handle(
      post({ url: NEWS_URL }, { origin, jwt: null }),
      stack({}).deps,
    );
    assertEquals(
      unauthorized.headers.get("access-control-allow-origin"),
      origin,
    );
  }
  const other = await handle(
    new Request("http://fn.test/link-preview", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    }),
    stack({}).deps,
  );
  assertEquals(other.headers.get("access-control-allow-origin"), null);
  assertEquals(other.headers.get("vary"), "Origin");
});

Deno.test("CORS: the custom domain and a deployment's own address are the library too", async () => {
  const preflight = (origin: string) =>
    handle(
      new Request("http://fn.test/link-preview", {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "POST" },
      }),
      stack({}).deps,
    );
  for (
    const origin of [
      "https://tittyburger.com",
      "https://www.tittyburger.com",
      "https://1cfb4970.saver-library.pages.dev",
    ]
  ) {
    assert(allowedOrigin(origin), origin);
    assertEquals(
      (await preflight(origin)).headers.get("access-control-allow-origin"),
      origin,
    );
  }
  for (
    const origin of [
      "http://tittyburger.com",
      "https://evil-saver-library.pages.dev",
      "https://saver-library.pages.dev.evil.example",
      "https://a.b.saver-library.pages.dev",
      "https://tittyburger.com.evil.example",
    ]
  ) {
    assert(!allowedOrigin(origin), origin);
    assertEquals(
      (await preflight(origin)).headers.get("access-control-allow-origin"),
      null,
    );
  }
});

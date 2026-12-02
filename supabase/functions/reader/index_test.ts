// deno:reader: the archive job's work as an Edge Function. The store (job_claim, job_complete,
// job_fail, Storage) is a fake and pages come from a stubbed fetch with recorded HTML; no network.
import { assert, assertEquals } from "../_shared/assert.ts";
import { sha256Hex } from "../fetch-url/handler.ts";
import type { Resolver } from "../fetch-url/policy.ts";
import {
  avifSize,
  BUDGET_MS,
  CONTENT_TEXT_LIMIT,
  CPU_BUDGET_MS,
  type Deps,
  fetchFailure,
  handle,
  HINT,
  IMAGE_MAX_BYTES,
  imageInfo,
  MAX_EMPTY_CLAIMS,
  MAX_IMAGES,
  MAX_JOBS,
  SECRET_HEADER,
  UNEXPECTED_ERROR,
  UNSUPPORTED,
  uuid7,
  WORST_JOB_MS,
} from "./handler.ts";
import { NotHtml, USER_AGENT } from "./fetch.ts";
import { PolicyError } from "../fetch-url/policy.ts";
import {
  type ArchiveJob,
  type Completed,
  type Failure,
  ObjectTooLarge,
  type Output,
  type Store,
  type Stored,
} from "./store.ts";
import {
  ARTICLE,
  HOSTILE_PAGE,
  NO_ARTICLE,
  RECIPE,
  SNAPSHOT,
} from "./test_pages.ts";

const SECRET = "s3cret-for-tests";
const USER = "0193a1b2-0000-7000-8000-000000000001";
const UUID7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function job(n: number, inputs: ArchiveJob["inputs"]): ArchiveJob {
  return {
    job_id: `job-${n}`,
    claim_token: `token-${n}`,
    kind: "archive",
    user_id: USER,
    item_id: `item-${n}`,
    input_key: inputs.assets
      ? `asset:${inputs.assets[0].asset_id}`
      : `url:${inputs.source_url}`,
    attempts: 1,
    inputs,
  };
}

/** A PNG header that imageSize reads, with `tag` bytes after it so each picture has its own hash. */
function png(width: number, height: number, tag = 0): Uint8Array {
  const b = new Uint8Array(40);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  b[39] = tag;
  return b;
}

type Route =
  | string
  | Uint8Array
  | Response
  | (() => Response | Promise<Response>);

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const image = (bytes: Uint8Array, mime = "image/png") =>
  new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: { "content-type": mime },
  });

interface Seen {
  claims: number;
  completed: [ArchiveJob, Output[]][];
  failed: [ArchiveJob, Failure][];
  uploads: { path: string; bytes: Uint8Array; mime: string }[];
  downloads: string[];
  fetched: string[];
  headers: Record<string, string>[];
}

function fakes(opts: {
  /** null: a stale message, for which job_claim returns no job. */
  jobs?: (ArchiveJob | null)[];
  routes?: Record<string, Route>;
  resolve?: Resolver;
  complete?: (outputs: Output[]) => Completed;
  uploadFails?: (mime: string) => boolean;
  objects?: Record<string, Uint8Array>;
  now?: () => number;
  cpuNow?: () => number;
} = {}) {
  const seen: Seen = {
    claims: 0,
    completed: [],
    failed: [],
    uploads: [],
    downloads: [],
    fetched: [],
    headers: [],
  };
  const queue = [...(opts.jobs ?? [])];
  const store: Store = {
    claim(max) {
      seen.claims++;
      return Promise.resolve(
        queue.splice(0, max).filter((j): j is ArchiveJob => j !== null),
      );
    },
    complete(j, outputs) {
      seen.completed.push([j, outputs]);
      return Promise.resolve(
        opts.complete ? opts.complete(outputs) : { status: "done" },
      );
    },
    fail(j, failure) {
      seen.failed.push([j, failure]);
      return Promise.resolve(
        failure.retryable && !failure.outcome ? "queued" : "failed",
      );
    },
    download(bucket, path, maxBytes) {
      seen.downloads.push(`${bucket}/${path}`);
      const bytes = opts.objects?.[`${bucket}/${path}`];
      if (!bytes) {
        return Promise.reject(new Error("storage_download: HTTP 404"));
      }
      if (bytes.byteLength > maxBytes) {
        return Promise.reject(new ObjectTooLarge("storage_download: > max"));
      }
      return Promise.resolve(bytes);
    },
    async upload(userId, bytes, mime): Promise<Stored> {
      if (opts.uploadFails?.(mime)) throw new Error("storage_upload: HTTP 500");
      const sha256 = await sha256Hex(bytes);
      seen.uploads.push({ path: `${userId}/${sha256}`, bytes, mime });
      return { path: `${userId}/${sha256}`, sha256, bytes: bytes.byteLength };
    },
  };
  const routes = opts.routes ?? {};
  const fetch = (url: string, init?: RequestInit) => {
    seen.fetched.push(url);
    seen.headers.push(init?.headers as Record<string, string>);
    const route = routes[url];
    if (route === undefined) {
      return Promise.resolve(new Response("not found", { status: 404 }));
    }
    if (typeof route === "string") return Promise.resolve(html(route));
    if (route instanceof Uint8Array) return Promise.resolve(image(route));
    if (route instanceof Response) return Promise.resolve(route.clone());
    return Promise.resolve(route());
  };
  const resolve: Resolver = opts.resolve ??
    ((host, type) =>
      Promise.resolve(
        type === "AAAA" ? [] : host.endsWith(".internal") ? ["10.0.0.7"] : [
          "93.184.216.34",
        ],
      ));
  const deps: Deps = {
    secret: SECRET,
    store,
    fetch,
    resolve,
    now: opts.now,
    cpuNow: opts.cpuNow,
  };
  return { seen, deps };
}

const post = (secret: string | null = SECRET) =>
  new Request("https://fn.test/reader", {
    method: "POST",
    headers: secret ? { [SECRET_HEADER]: secret } : {},
    body: "{}",
  });

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const storedHtml = (seen: Seen) =>
  decode(seen.uploads.find((u) => u.mime.startsWith("text/html"))!.bytes);

const ARTICLE_URL = "https://blog.example.com/p";
const ARTICLE_ROUTES = {
  [ARTICLE_URL]: ARTICLE,
  "https://blog.example.com/img/bridge.png": png(640, 480, 1),
  "https://img.example.com/plans/1961.jpg": png(800, 600, 2),
  // /img/missing.png answers 404.
};

Deno.test("refuses a request without the shared secret and claims nothing", async () => {
  const { seen, deps } = fakes({
    jobs: [job(1, { source_url: ARTICLE_URL })],
  });
  assertEquals((await handle(post(null), deps)).status, 401);
  assertEquals((await handle(post("wrong"), deps)).status, 401);
  assertEquals(
    (await handle(post(), { ...deps, secret: "" })).status,
    401,
    "no secret configured: nothing is accepted",
  );
  const get = new Request("https://fn.test/reader", {
    headers: { [SECRET_HEADER]: SECRET },
  });
  assertEquals((await handle(get, deps)).status, 405);
  assertEquals(seen.claims, 0);
});

Deno.test("an article is fetched, cleaned and archived with the worker's outputs", async () => {
  const { seen, deps } = fakes({
    jobs: [job(1, { source_url: ARTICLE_URL })],
    routes: ARTICLE_ROUTES,
  });
  const res = await handle(post(), deps);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(
    { ...body, parse_ms: 0 },
    { claimed: 1, done: 1, queued: 0, failed: 0, stopped: 0, parse_ms: 0 },
  );
  assertEquals(seen.failed, []);
  const [j, outputs] = seen.completed[0];
  assertEquals(j.job_id, "job-1");
  assertEquals(outputs.map((o) => [o.entity, o.fields.role ?? null]), [
    ["assets", "article_image"],
    ["assets", "article_image"],
    ["assets", "article_html"],
    ["reading_content", null],
  ]);
  const [bridge, sketch, page, reading] = outputs;
  for (const o of [bridge, sketch, page]) assert(UUID7.test(o.id!), o.id);
  assertEquals(bridge.fields, {
    role: "article_image",
    mime: "image/png",
    bytes: 40,
    sha256: await sha256Hex(png(640, 480, 1)),
    width: 640,
    height: 480,
    source_image_url: "https://blog.example.com/img/bridge.png",
  });
  assertEquals(
    sketch.fields.source_image_url,
    "https://img.example.com/plans/1961.jpg",
  );

  const stored = storedHtml(seen);
  assertEquals(page.fields, {
    role: "article_html",
    mime: "text/html",
    bytes: new TextEncoder().encode(stored).byteLength,
    sha256: await sha256Hex(new TextEncoder().encode(stored)),
  });
  assert(
    seen.uploads.every((u) => u.path.startsWith(`${USER}/`)),
    "objects go to derived/{user_id}/{sha256}",
  );
  assertEquals(
    seen.uploads.find((u) => u.mime.startsWith("text/html"))?.mime,
    "text/html; charset=utf-8",
  );
  const srcs = [...stored.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) =>
    m[1]
  );
  assertEquals(srcs, [
    `saver-asset://${bridge.id}`,
    `saver-asset://${sketch.id}`,
  ], "the missing picture is dropped, the others point at their assets");
  assert(
    !stored.includes("missing.png") &&
      !stored.includes("A picture that is gone"),
  );
  assert(stored.includes('alt="The bridge at dawn"'));
  assert(
    stored.includes(
      '<a href="https://blog.example.com/news/survey-errors" rel="noopener noreferrer">The survey errors</a>',
    ),
    "links are absolute",
  );
  for (const furniture of ["Home", "Most read", "Copyright", "dataLayer"]) {
    assert(!stored.includes(furniture), furniture);
  }

  assertEquals(reading.id, undefined, "the detail row is the job's item");
  const fields = reading.fields;
  assertEquals(fields.state, "available");
  assertEquals(fields.extracted_by, "server_fetch");
  assertEquals(fields.html_asset_id, page.id);
  assertEquals(fields.byline, "Marta Quill");
  const text = String(fields.content_text);
  assert(text.includes("The first plan for a bridge across the harbor"));
  assert(text.includes("The finished bridge seen from the north shore."));
  assert(!text.includes("Ten cheap dinners") && !text.includes("<"));
  assertEquals(fields.word_count, text.split(/\s+/).length);
  assert(Number(fields.word_count) > 100);

  const pageFetch = seen.fetched.indexOf(ARTICLE_URL);
  assertEquals(seen.headers[pageFetch]["user-agent"], USER_AGENT);
  assertEquals(
    seen.headers[pageFetch].accept,
    "text/html,application/xhtml+xml",
  );
  const imageFetch = seen.fetched.indexOf(
    "https://blog.example.com/img/bridge.png",
  );
  assertEquals(seen.headers[imageFetch]["user-agent"], USER_AGENT);
  assert(seen.headers[imageFetch].accept.startsWith("image/"));
});

Deno.test("a recipe page reads as its ingredients and steps first, from JSON-LD", async () => {
  const url = "https://crumb.example.com/banana-bread";
  const { seen, deps } = fakes({
    jobs: [job(2, { source_url: url })],
    routes: { [url]: RECIPE },
  });
  await handle(post(), deps);
  const stored = storedHtml(seen);
  assert(
    stored.startsWith(
      "<section><h2>Ingredients</h2><ul><li>3 ripe bananas</li><li>1 ½ cups flour</li>" +
        "<li>115 g butter, browned</li></ul><h2>Steps</h2><h3>Batter</h3><ol>" +
        "<li>Brown the butter and let it cool.</li><li>Mash the bananas &amp; stir in the butter.</li>" +
        "</ol><h3>Bake</h3><ol><li>Fold in the flour.</li><li>Bake at 175 °C for 60 minutes.</li></ol></section>",
    ),
    stored.slice(0, 400),
  );
  assert(stored.includes("My grandmother made this bread every Sunday"));
  assert(!stored.includes("googletag") && !stored.includes("<b>"));
  const reading = seen.completed[0][1].at(-1)!.fields;
  assertEquals(reading.byline, "Ada Baker", "the recipe's author");
  assert(
    String(reading.content_text).startsWith("Ingredients\n3 ripe bananas"),
  );
});

Deno.test("a page with no article text fails once, without retries, as no_content", async () => {
  const url = "https://spa.example.com/";
  const { seen, deps } = fakes({
    jobs: [job(3, { source_url: url })],
    routes: { [url]: NO_ARTICLE },
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals(body.failed, 1);
  assertEquals(seen.completed, []);
  assertEquals(seen.uploads, []);
  assertEquals(seen.failed[0][1], {
    error: `No article text was found on the page. ${HINT}`,
    retryable: false,
  });
});

Deno.test("a hostile page keeps its text and loses every script, handler, style and foreign source", async () => {
  const url = "https://hostile.example.com/start";
  const { seen, deps } = fakes({
    jobs: [job(4, { source_url: url })],
    routes: {
      [url]: HOSTILE_PAGE,
      "https://hostile.example.com/posts/ok.png": png(10, 10, 4),
      "https://evil.example.net/not-an-image.png": html("<p>not a picture</p>"),
      "https://evil.example.net/pixel.gif": html("<script>1</script>"),
    },
  });
  await handle(post(), deps);
  const stored = storedHtml(seen);
  for (
    const gone of [
      "<script",
      "steal",
      "onerror",
      "onload",
      "onclick",
      "onmouseover",
      "javascript:",
      "JaVaScRiPt",
      "data:",
      "style",
      "<iframe",
      "<object",
      "<form",
      "<input",
      "<button",
      "<svg",
      "svg text",
      "saver-asset://forged",
      "evil.example.net",
      "srcset",
      "<base",
    ]
  ) {
    assert(!stored.includes(gone), `${gone} is gone`);
  }
  assert(stored.includes("This paragraph is plain text that must survive"));
  assert(
    stored.includes(
      'Text with &lt;script&gt;alert("escaped")&lt;/script&gt; written out',
    ),
    "markup written as text stays text",
  );
  assert(
    stored.includes(
      '<a href="https://hostile.example.com/posts/two" rel="noopener noreferrer">a relative link</a>',
    ),
    "a relative link resolves against <base>",
  );
  assert(stored.includes("a script link, a data link, a forged asset link"));
  const images = seen.completed[0][1].filter((o) =>
    o.fields.role === "article_image"
  );
  assertEquals(images.map((o) => o.fields.source_image_url), [
    "https://hostile.example.com/posts/ok.png",
  ]);
  assert(
    stored.includes(
      `<img src="saver-asset://${images[0].id}" alt="fine &quot;quoted&quot;">`,
    ),
  );
  assert(
    !seen.fetched.some((u) => u.includes("2x.png") || u.includes("forged")),
    "srcset and forged asset URLs are never fetched",
  );
  assertEquals(seen.completed[0][1].at(-1)!.fields.byline, "Eve Mallory");
});

Deno.test("policy refusals are unsupported, with the worker's messages, and nothing is fetched", async () => {
  const cases: [string, string][] = [
    ["https://www.hibid.com/lot/1", UNSUPPORTED.denied_host],
    ["https://www.amazon.co.uk/dp/B0", UNSUPPORTED.denied_host],
    ["ftp://files.example.com/a", UNSUPPORTED.scheme],
    ["https://blog.example.com:8443/p", UNSUPPORTED.port],
    ["not a url", UNSUPPORTED.invalid_url],
    ["https://wiki.internal/page", UNSUPPORTED.private_address],
    ["http://127.0.0.1/admin", UNSUPPORTED.private_address],
    ["http://[::1]/", UNSUPPORTED.private_address],
  ];
  for (const [url, message] of cases) {
    const { seen, deps } = fakes({ jobs: [job(5, { source_url: url })] });
    await handle(post(), deps);
    assertEquals(seen.failed[0][1], {
      error: message,
      retryable: false,
      outcome: "unsupported",
    }, url);
    assertEquals(seen.fetched, [], url);
  }
});

Deno.test("a redirect to a private address is refused before it is followed", async () => {
  const url = "https://short.example.com/x";
  const { seen, deps } = fakes({
    jobs: [job(6, { source_url: url })],
    routes: {
      [url]: new Response(null, {
        status: 302,
        headers: { location: "http://router.internal/" },
      }),
    },
  });
  await handle(post(), deps);
  assertEquals(seen.fetched, [url]);
  assertEquals(seen.failed[0][1].outcome, "unsupported");
  assertEquals(seen.failed[0][1].error, UNSUPPORTED.private_address);
});

Deno.test("a PDF or an item without an address is unsupported", async () => {
  const url = "https://papers.example.com/a.pdf";
  const pdf = fakes({
    jobs: [job(7, { source_url: url })],
    routes: {
      [url]: new Response("%PDF-1.7", {
        headers: { "content-type": "application/pdf" },
      }),
    },
  });
  await handle(post(), pdf.deps);
  assertEquals(pdf.seen.failed[0][1], {
    error: UNSUPPORTED.not_html,
    retryable: false,
    outcome: "unsupported",
  });
  const xurl = "https://xml.example.com/page.xhtml";
  const xhtml = fakes({
    jobs: [job(9, { source_url: xurl })],
    routes: {
      [xurl]: new Response(ARTICLE, {
        headers: { "content-type": "application/xhtml+xml" },
      }),
    },
  });
  await handle(post(), xhtml.deps);
  assertEquals(
    xhtml.seen.failed[0][1].error,
    UNSUPPORTED.not_html,
    "only text/html is read, as the worker reads it",
  );
  const none = fakes({ jobs: [job(8, {})] });
  await handle(post(), none.deps);
  assertEquals(none.seen.failed[0][1], {
    error: "This item has no web address to archive.",
    retryable: false,
    outcome: "unsupported",
  });
});

Deno.test("fetch failures map to retries and messages as the worker's do", () => {
  const status = (s: number) =>
    fetchFailure(new PolicyError("upstream_status", String(s)));
  const cases: [Error, boolean, string][] = [
    [status(401), false, `The site did not allow the download. ${HINT}`],
    [status(403), false, `The site did not allow the download. ${HINT}`],
    [status(404), false, `The page could not be downloaded. ${HINT}`],
    [status(410), false, `The page could not be downloaded. ${HINT}`],
    [status(408), true, `The page could not be downloaded. ${HINT}`],
    [status(429), true, `The page could not be downloaded. ${HINT}`],
    [status(500), true, `The page could not be downloaded. ${HINT}`],
    [status(503), true, `The page could not be downloaded. ${HINT}`],
    [
      fetchFailure(new PolicyError("timeout")),
      true,
      `The page took too long to download. ${HINT}`,
    ],
    [
      fetchFailure(new PolicyError("too_large", "> 5")),
      false,
      `The page is too large to archive. ${HINT}`,
    ],
    [
      fetchFailure(new PolicyError("too_many_redirects")),
      false,
      `The link redirects too many times. ${HINT}`,
    ],
    [
      fetchFailure(new PolicyError("dns_failed", "x")),
      true,
      `The page could not be downloaded. ${HINT}`,
    ],
    [
      fetchFailure(new TypeError("connection reset")),
      true,
      `The page could not be downloaded. ${HINT}`,
    ],
  ];
  for (const [e, retryable, message] of cases) {
    const err = e as ReturnType<typeof fetchFailure>;
    assertEquals([err.retryable, err.outcome, err.message], [
      retryable,
      undefined,
      message,
    ], err.code);
  }
  assertEquals(
    fetchFailure(new NotHtml("application/pdf")).outcome,
    "unsupported",
  );
});

Deno.test("a server error retries with backoff and a 404 fails at once", async () => {
  const url = "https://blog.example.com/down";
  const down = fakes({
    jobs: [job(9, { source_url: url })],
    routes: { [url]: html("busy", 503) },
  });
  const body = await (await handle(post(), down.deps)).json();
  assertEquals(body.queued, 1);
  assertEquals(down.seen.failed[0][1], {
    error: `The page could not be downloaded. ${HINT}`,
    retryable: true,
  });
  const gone = fakes({ jobs: [job(10, { source_url: url })] });
  await handle(post(), gone.deps);
  assertEquals(gone.seen.failed[0][1].retryable, false);
  const reset = fakes({
    jobs: [job(11, { source_url: url })],
    routes: { [url]: () => Promise.reject(new TypeError("reset")) },
  });
  await handle(post(), reset.deps);
  assertEquals(reset.seen.failed[0][1].retryable, true);
});

Deno.test("a page over the size cap fails without retries", async () => {
  const url = "https://blog.example.com/huge";
  const { seen, deps } = fakes({
    jobs: [job(12, { source_url: url })],
    routes: {
      [url]: () =>
        new Response("x".repeat(64), {
          headers: {
            "content-type": "text/html",
            "content-length": String(6 * 1024 * 1024),
          },
        }),
    },
  });
  await handle(post(), deps);
  assertEquals(seen.failed[0][1], {
    error: `The page is too large to archive. ${HINT}`,
    retryable: false,
  });
});

function gallery(urls: string[]) {
  return `<html><body><article><h1>Gallery</h1><p>${
    "A gallery of pictures from the trip, with a long caption for each one of them. "
      .repeat(4)
  }</p>${
    urls.map((u) => `<p><img src="${u}" alt="pic"> caption</p>`).join("")
  }</article></body></html>`;
}

Deno.test("at most twenty images are rehosted and the rest are dropped", async () => {
  const url = "https://photos.example.com/trip";
  const urls = Array.from(
    { length: MAX_IMAGES + 5 },
    (_, i) => `https://cdn.example.com/${i}.png`,
  );
  const routes: Record<string, Route> = { [url]: gallery(urls) };
  urls.forEach((u, i) => routes[u] = png(100, 100, i));
  const { seen, deps } = fakes({
    jobs: [job(13, { source_url: url })],
    routes,
  });
  await handle(post(), deps);
  const images = seen.completed[0][1].filter((o) =>
    o.fields.role === "article_image"
  );
  assertEquals(images.length, MAX_IMAGES);
  assertEquals(
    seen.fetched.filter((u) => u.startsWith("https://cdn.example.com/")).length,
    MAX_IMAGES,
    "images past the cap are not fetched",
  );
  const stored = storedHtml(seen);
  assertEquals(stored.match(/<img /g)?.length, MAX_IMAGES);
  assert(!stored.includes("cdn.example.com"), "no remote src is stored");
});

Deno.test("an image that is too large, not an image, an SVG, on a private host or a duplicate is handled", async () => {
  const url = "https://photos.example.com/mixed";
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  const routes: Record<string, Route> = {
    [url]: gallery([
      "https://cdn.example.com/big.png",
      "https://cdn.example.com/page.png",
      "https://cdn.example.com/vector.svg",
      "https://cams.internal/frame.png",
      "https://cdn.example.com/hop.png",
      "https://cdn.example.com/a.png",
      "https://mirror.example.com/a-again.png",
      "https://cdn.example.com/pixel.gif",
      "https://cdn.example.com/ok.png",
    ]),
    "https://cdn.example.com/big.png": () =>
      new Response(png(100, 100, 1) as Uint8Array<ArrayBuffer>, {
        headers: {
          "content-type": "image/png",
          "content-length": String(IMAGE_MAX_BYTES + 1),
        },
      }),
    "https://cdn.example.com/page.png": html("<p>login</p>"),
    "https://cdn.example.com/vector.svg": image(svg, "image/svg+xml"),
    "https://cdn.example.com/hop.png": new Response(null, {
      status: 301,
      headers: { location: "http://printer.internal/x.png" },
    }),
    "https://cdn.example.com/a.png": png(50, 50, 7),
    "https://mirror.example.com/a-again.png": png(50, 50, 7),
    "https://cdn.example.com/pixel.gif": image(
      new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0]),
      "image/gif",
    ),
    "https://cdn.example.com/ok.png": png(30, 20, 9),
  };
  const { seen, deps } = fakes({
    jobs: [job(14, { source_url: url })],
    routes,
  });
  await handle(post(), deps);
  assert(!seen.fetched.some((u) => u.includes(".internal")), "never requested");
  const outputs = seen.completed[0][1];
  const images = outputs.filter((o) => o.fields.role === "article_image");
  assertEquals(images.map((o) => o.fields.source_image_url), [
    "https://cdn.example.com/a.png",
    "https://cdn.example.com/ok.png",
  ], "one asset for the two copies of a.png; the rest are dropped");
  const stored = storedHtml(seen);
  const ids = [...stored.matchAll(/saver-asset:\/\/([0-9a-f-]+)/g)].map((m) =>
    m[1]
  );
  assertEquals(ids, [images[0].id, images[0].id, images[1].id]);
  assert(!/src="https?:/.test(stored), "no remote src is stored");
  assertEquals(
    new Set(
      seen.uploads.filter((u) => u.mime === "image/png").map((u) => u.path),
    )
      .size,
    2,
  );
});

Deno.test("imageInfo accepts plain raster images only", () => {
  assertEquals(imageInfo(png(1, 1)), null, "a tracking pixel is not an image");
  assertEquals(imageInfo(png(8, 6)), {
    mime: "image/png",
    width: 8,
    height: 6,
  });
  assertEquals(
    imageInfo(new TextEncoder().encode("<svg></svg>")),
    null,
    "SVG can carry scripts",
  );
  assertEquals(imageInfo(png(10_000, 10_000)), null, "too many pixels");
});

/** An AVIF header: ftyp with the avif brand, and ispe boxes of these sizes. */
function avif(...sizes: [number, number][]): Uint8Array {
  const b = new Uint8Array(32 + 20 * sizes.length);
  const v = new DataView(b.buffer);
  const put = (o: number, s: string) =>
    b.set([...s].map((c) => c.charCodeAt(0)), o);
  v.setUint32(0, 24);
  put(4, "ftyp");
  put(8, "avif");
  put(16, "mif1");
  put(20, "miaf");
  sizes.forEach(([w, h], i) => {
    const o = 32 + 20 * i;
    v.setUint32(o, 20);
    put(o + 4, "ispe");
    v.setUint32(o + 12, w);
    v.setUint32(o + 16, h);
  });
  return b;
}

Deno.test("AVIF images are accepted, as the worker accepts them", () => {
  assertEquals(avifSize(avif([512, 512], [1024, 768])), {
    width: 1024,
    height: 768,
  });
  assertEquals(imageInfo(avif([1024, 768])), {
    mime: "image/avif",
    width: 1024,
    height: 768,
  });
  assertEquals(imageInfo(avif([1, 1])), null, "a tracking pixel");
  assertEquals(imageInfo(avif([20_000, 20_000])), null, "too many pixels");
  const heic = avif([100, 100]);
  heic.set([0x68, 0x65, 0x69, 0x63], 8); // major brand heic
  heic.set([0x68, 0x65, 0x69, 0x63], 16);
  heic.set([0x68, 0x65, 0x69, 0x63], 20);
  assertEquals(imageInfo(heic), null, "HEIC is not AVIF");
});

Deno.test("an image Storage refuses fails the job for a retry", async () => {
  const { seen, deps } = fakes({
    jobs: [job(15, { source_url: ARTICLE_URL })],
    routes: ARTICLE_ROUTES,
    uploadFails: (mime) => mime.startsWith("image/"),
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals(body.queued, 1);
  assertEquals(seen.completed, []);
  assertEquals(seen.failed[0][1], {
    error: "An image could not be stored.",
    retryable: true,
  });
});

Deno.test("an output job_complete refuses is retried through job_fail", async () => {
  const { seen, deps } = fakes({
    jobs: [job(16, { source_url: ARTICLE_URL })],
    routes: ARTICLE_ROUTES,
    complete: () => ({
      status: "invalid",
      error: { index: 0, field: "sha256", detail: "the object is missing" },
    }),
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals(body.queued, 1);
  assertEquals(seen.completed.length, 1);
  assertEquals(seen.failed[0][1], { error: UNEXPECTED_ERROR, retryable: true });
});

Deno.test("a superseded or cancelled job is counted as stopped", async () => {
  const { deps } = fakes({
    jobs: [job(17, { source_url: ARTICLE_URL })],
    routes: ARTICLE_ROUTES,
    complete: () => ({ status: "superseded" }),
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals([body.done, body.stopped], [0, 1]);
});

const SNAP = {
  asset_id: "0193a1b2-0000-7000-8000-00000000aaaa",
  role: "snapshot",
  bucket: "originals",
  path: `${USER}/snap`,
  mime: "text/html",
};

Deno.test("a Firefox snapshot is sanitized again and archived as extension_dom", async () => {
  const bytes = new TextEncoder().encode(SNAPSHOT);
  const { seen, deps } = fakes({
    jobs: [job(18, {
      source_url: "https://news.example.com/a/b",
      assets: [{
        ...SNAP,
        bytes: bytes.byteLength,
        sha256: await sha256Hex(bytes),
      }],
    })],
    objects: { [`originals/${USER}/snap`]: bytes },
    routes: { "https://news.example.com/pic.png": png(20, 20, 3) },
  });
  await handle(post(), deps);
  assertEquals(seen.downloads, [`originals/${USER}/snap`]);
  assert(
    !seen.fetched.includes("https://news.example.com/a/b"),
    "the page is not fetched",
  );
  const outputs = seen.completed[0][1];
  const reading = outputs.at(-1)!.fields;
  assertEquals(reading.extracted_by, "extension_dom");
  assertEquals(reading.byline, "Ann Lee");
  assertEquals(reading.word_count, 14);
  const stored = storedHtml(seen);
  assert(stored.includes("<h2>Members only</h2>"));
  assert(stored.includes('href="https://news.example.com/more"'));
  assert(!stored.includes("steal") && !stored.includes("evil.example.net"));
  assertEquals(stored.match(/<img /g)?.length, 1);
});

Deno.test("a snapshot that does not match its hash is retried; an oversized one is unsupported", async () => {
  const bytes = new TextEncoder().encode(SNAPSHOT);
  const bad = fakes({
    jobs: [job(19, {
      assets: [{ ...SNAP, bytes: bytes.byteLength, sha256: "0".repeat(64) }],
    })],
    objects: { [`originals/${USER}/snap`]: bytes },
  });
  await handle(post(), bad.deps);
  assertEquals(bad.seen.failed[0][1], {
    error: "The saved page could not be read.",
    retryable: true,
  });
  const big = fakes({
    jobs: [job(20, {
      assets: [{ ...SNAP, bytes: 6 * 1024 * 1024, sha256: "0".repeat(64) }],
    })],
  });
  await handle(post(), big.deps);
  assertEquals(big.seen.downloads, []);
  assertEquals(big.seen.failed[0][1], {
    error: "The saved page is too large to archive.",
    retryable: false,
    outcome: "unsupported",
  });
  const longer = fakes({
    jobs: [job(22, {
      assets: [{
        ...SNAP,
        bytes: bytes.byteLength - 1,
        sha256: await sha256Hex(bytes),
      }],
    })],
    objects: { [`originals/${USER}/snap`]: bytes },
  });
  await handle(post(), longer.deps);
  assertEquals(
    longer.seen.failed[0][1],
    { error: "The saved page could not be read.", retryable: true },
    "an object longer than its asset row is not read past the row's size",
  );
  const missing = fakes({
    jobs: [job(21, {
      assets: [{ ...SNAP, bytes: 10, sha256: "0".repeat(64) }],
    })],
  });
  await handle(post(), missing.deps);
  assertEquals(missing.seen.failed[0][1], {
    error: UNEXPECTED_ERROR,
    retryable: true,
  });
});

Deno.test("jobs are claimed one at a time, at most MAX_JOBS per request", async () => {
  const urls = Array.from(
    { length: MAX_JOBS + 2 },
    (_, i) => `https://spa.example.com/${i}`,
  );
  const routes: Record<string, Route> = {};
  for (const u of urls) routes[u] = NO_ARTICLE;
  const { seen, deps } = fakes({
    jobs: urls.map((u, i) => job(30 + i, { source_url: u })),
    routes,
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals(body.claimed, MAX_JOBS);
  assertEquals(seen.claims, MAX_JOBS);
  const empty = fakes({});
  await handle(post(), empty.deps);
  assertEquals(
    empty.seen.claims,
    MAX_EMPTY_CLAIMS,
    "an empty queue ends the request after a few tries",
  );
});

Deno.test("a stale message does not end the request: the next job is claimed", async () => {
  const { seen, deps } = fakes({
    jobs: [
      null,
      null,
      job(43, { source_url: ARTICLE_URL }),
      null,
      job(44, { source_url: "https://spa.example.com/" }),
    ],
    routes: { ...ARTICLE_ROUTES, "https://spa.example.com/": NO_ARTICLE },
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals([body.claimed, body.done, body.failed], [2, 1, 1]);
  assertEquals(seen.claims, 5 + (MAX_EMPTY_CLAIMS - 3));
  const stale = fakes({
    jobs: [
      ...Array(MAX_EMPTY_CLAIMS).fill(null),
      job(45, { source_url: ARTICLE_URL }),
    ],
    routes: ARTICLE_ROUTES,
  });
  const none = await (await handle(post(), stale.deps)).json();
  assertEquals(none.claimed, 0, "at most MAX_EMPTY_CLAIMS empty claims");
  assertEquals(stale.seen.claims, MAX_EMPTY_CLAIMS);
});

Deno.test("another job is claimed only while the CPU budget left covers a worst-case job", async () => {
  // Each timed step of an extraction takes `step` ms on the fake clock (three per job).
  const run = async (step: number) => {
    let t = 0;
    const urls = Array.from(
      { length: MAX_JOBS },
      (_, i) => `https://spa.example.com/cpu${i}`,
    );
    const routes: Record<string, Route> = {};
    for (const u of urls) routes[u] = ARTICLE;
    const { deps } = fakes({
      jobs: urls.map((u, i) => job(50 + i, { source_url: u })),
      routes,
      cpuNow: () => (t += step),
    });
    return (await (await handle(post(), deps)).json()).claimed;
  };
  assertEquals(await run(1), MAX_JOBS, "cheap jobs: all of them");
  // One job spends 3 * 100 ms: 300 + WORST_JOB_MS fits, 600 + WORST_JOB_MS does not.
  assertEquals(WORST_JOB_MS + 600 > CPU_BUDGET_MS, true);
  assertEquals(WORST_JOB_MS + 300 <= CPU_BUDGET_MS, true);
  assertEquals(await run(100), 2);
  assertEquals(await run(CPU_BUDGET_MS), 1, "the first job is always claimed");
});

Deno.test("no job is claimed once the request has used its time", async () => {
  let t = 0;
  const { seen, deps } = fakes({
    jobs: [
      job(40, { source_url: "https://spa.example.com/a" }),
      job(41, { source_url: "https://spa.example.com/b" }),
    ],
    routes: {
      "https://spa.example.com/a": () => {
        t += BUDGET_MS + 1;
        return html(NO_ARTICLE);
      },
    },
    now: () => t,
  });
  const body = await (await handle(post(), deps)).json();
  assertEquals(body.claimed, 1);
  assertEquals(seen.claims, 1);
});

Deno.test("content_text is cut at its limit without splitting a character", async () => {
  const url = "https://long.example.com/";
  const para = `<p>${"😀 word ".repeat(1000)}</p>`;
  const { seen, deps } = fakes({
    jobs: [job(42, { source_url: url })],
    routes: {
      [url]: `<html><body><article>${para.repeat(60)}</article></body></html>`,
    },
  });
  await handle(post(), deps);
  const text = String(seen.completed[0][1].at(-1)!.fields.content_text);
  assert(
    text.length <= CONTENT_TEXT_LIMIT && text.length > CONTENT_TEXT_LIMIT - 2,
  );
  assert(!/[\ud800-\udbff]$/.test(text), "no lone high surrogate at the end");
  assert(storedHtml(seen).length > CONTENT_TEXT_LIMIT, "the HTML keeps it all");
});

Deno.test("uuid7 makes version 7 ids in time order", () => {
  const a = uuid7(1_700_000_000_000);
  const b = uuid7(1_700_000_000_001);
  assert(UUID7.test(a) && UUID7.test(b));
  assert(a < b);
  assertEquals(a.slice(0, 13), "018bcfe5-6800");
});

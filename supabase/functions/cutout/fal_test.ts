// deno:cutout (WP-10.63): the fal call. fal is a fake fetch; no network.
import { assert, assertEquals } from "../_shared/assert.ts";
import {
  base64Prefix,
  BUSY_RETRY_S,
  FAL_MODEL,
  falBody,
  falCutout,
  type FetchFn,
  maskSize,
} from "./fal.ts";

/** A data URI whose bytes start like a PNG with this IHDR (the rest is filler). */
export function pngUri(
  width: number,
  height: number,
  colour = 0,
  depth = 8,
  sig = true,
): string {
  const b = new Uint8Array(64);
  b.set(
    sig
      ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      : [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0],
  );
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, width);
  v.setUint32(20, height);
  b[24] = depth;
  b[25] = colour;
  return "data:image/png;base64," + btoa(String.fromCharCode(...b));
}

const IMAGE = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD";

function fal(
  res: () => Response | Promise<Response>,
  seen: { url?: string; init?: RequestInit }[] = [],
): FetchFn {
  return (url, init) => {
    seen.push({ url, init });
    return Promise.resolve(res());
  };
}

const ok = (mask = pngUri(801, 1024), headers: Record<string, string> = {}) =>
  Response.json({
    image: { url: mask, width: 801, height: 1024 },
    mask_image: { url: mask },
  }, {
    headers: { "x-fal-request-id": "req-1", ...headers },
  });

const run = (
  fetch: FetchFn,
  signal = new AbortController().signal,
  base?: string,
) =>
  falCutout(
    { fetch, falKey: "fal-secret-key", falBaseUrl: base },
    IMAGE,
    signal,
  );

Deno.test("maskSize reads an 8-bit greyscale PNG's IHDR from the data URI's prefix", () => {
  assertEquals(maskSize(pngUri(801, 1024)), { width: 801, height: 1024 });
  assertEquals(maskSize(pngUri(1, 8192)), { width: 1, height: 8192 });
});

Deno.test("maskSize refuses other images, colour types, depths and sizes", () => {
  assertEquals(maskSize(pngUri(10, 10, 6)), null, "RGBA");
  assertEquals(maskSize(pngUri(10, 10, 0, 16)), null, "16-bit");
  assertEquals(maskSize(pngUri(0, 10)), null, "zero width");
  assertEquals(maskSize(pngUri(10, 8193)), null, "over 8192");
  assertEquals(maskSize(pngUri(10, 10, 0, 8, false)), null, "no PNG signature");
  assertEquals(
    maskSize(pngUri(10, 10).replace("image/png", "image/webp")),
    null,
    "not a PNG data URI",
  );
  assertEquals(maskSize("https://v3.fal.media/files/x.png"), null, "a URL");
  assertEquals(maskSize("data:image/png;base64,iVBO"), null, "too short");
  assertEquals(
    maskSize("data:image/png;base64,!!!!" + "A".repeat(40)),
    null,
    "not base64",
  );
});

Deno.test("base64Prefix decodes only the characters it needs", () => {
  const bytes = base64Prefix(
    btoa("RIFF1234WEBPVP8 ") + "%%%% not even base64 after the prefix",
    12,
  );
  assertEquals(bytes && String.fromCharCode(...bytes), "RIFF1234WEBP");
});

Deno.test("the request: the data URI unchanged, Heavy, mask only, inline, no storage at fal", async () => {
  const seen: { url?: string; init?: RequestInit }[] = [];
  const r = await run(fal(() => ok(), seen));
  assertEquals(r.kind, "ok");
  assertEquals(seen[0].url, "https://fal.run/fal-ai/birefnet/v2");
  const h = seen[0].init?.headers as Record<string, string>;
  assertEquals(h.authorization, "Key fal-secret-key");
  assertEquals(h["x-fal-store-io"], "0");
  assert(
    JSON.parse(h["x-fal-object-lifecycle-preference"])
      .expiration_duration_seconds > 0,
    "a lifecycle",
  );
  assertEquals(JSON.parse(String(seen[0].init?.body)), falBody(IMAGE));
  assertEquals(falBody(IMAGE), {
    image_url: IMAGE,
    model: FAL_MODEL,
    operating_resolution: "1024x1024",
    output_format: "png",
    sync_mode: true,
    mask_only: true,
  });
  assertEquals(FAL_MODEL, "General Use (Heavy)");
});

Deno.test("FAL_BASE_URL points the call at a stub", async () => {
  const seen: { url?: string; init?: RequestInit }[] = [];
  await run(fal(() => ok(), seen), undefined, "http://fal-stub.test:9999");
  assertEquals(seen[0].url, "http://fal-stub.test:9999/fal-ai/birefnet/v2");
});

Deno.test("a 200 gives the mask unchanged, its size, the request id and the billable units", async () => {
  const mask = pngUri(801, 1024);
  assertEquals(
    await run(fal(() => ok(mask, { "x-fal-billable-units": "1.25" }))),
    {
      kind: "ok",
      mask,
      width: 801,
      height: 1024,
      requestId: "req-1",
      billableUnits: 1.25,
      status: 200,
    },
  );
  const r = await run(fal(() => ok(mask)));
  assert(r.kind === "ok" && r.billableUnits === null, "no header, no units");
});

Deno.test("fal's statuses map to the function's errors", async () => {
  const kind = async (res: () => Response) => (await run(fal(res))).kind;
  for (const s of [401, 403, 404]) {
    assertEquals(
      await kind(() => new Response("{}", { status: s })),
      "unavailable",
    );
  }
  assertEquals(
    await kind(() => new Response("{}", { status: 413 })),
    "too_large",
  );
  const detail = (type: string) => () =>
    Response.json({ detail: [{ type, msg: "x", loc: ["body"] }] }, {
      status: 422,
    });
  assertEquals(await kind(detail("image_too_large")), "too_large");
  assertEquals(await kind(detail("image_load_error")), "unreadable");
  assertEquals(await kind(detail("image_too_small")), "unreadable");
  assertEquals(
    await kind(detail("value_error")),
    "failed",
    "a 422 about our request is a passing failure",
  );
  assertEquals(await kind(() => new Response("{}", { status: 500 })), "failed");
  assertEquals(await kind(() => new Response("{}", { status: 503 })), "failed");
  assertEquals(
    await kind(() => new Response("{}", { status: 504 })),
    "timeout",
  );
});

Deno.test("a 429 is busy, for fal's Retry-After or a default", async () => {
  const r1 = await run(
    fal(() =>
      new Response("{}", { status: 429, headers: { "retry-after": "12" } })
    ),
  );
  assert(r1.kind === "busy" && r1.retryAfterS === 12, "Retry-After");
  const r2 = await run(fal(() => new Response("{}", { status: 429 })));
  assert(r2.kind === "busy" && r2.retryAfterS === BUSY_RETRY_S, "default");
});

Deno.test("a 200 without a valid greyscale PNG data URI is bad_output", async () => {
  const kind = async (body: string) =>
    (await run(fal(() => new Response(body, { status: 200 })))).kind;
  assertEquals(await kind("not json"), "bad_output");
  assertEquals(await kind(JSON.stringify({ image: {} })), "bad_output");
  assertEquals(
    await kind(
      JSON.stringify({ image: { url: "https://v3.fal.media/files/x.png" } }),
    ),
    "bad_output",
  );
  assertEquals(
    await kind(JSON.stringify({ image: { url: pngUri(10, 10, 6) } })),
    "bad_output",
  );
  assertEquals(
    await kind(JSON.stringify({ image: { url: pngUri(9000, 10) } })),
    "bad_output",
  );
});

Deno.test("a network error is a passing failure; an abort is a timeout", async () => {
  assertEquals(
    (await run(() => Promise.reject(new TypeError("connection reset")))).kind,
    "failed",
  );
  const ctl = new AbortController();
  const hanging: FetchFn = (_url, init) =>
    new Promise((_resolve, reject) =>
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("aborted", "AbortError")),
      )
    );
  const pending = run(hanging, ctl.signal);
  ctl.abort();
  assertEquals((await pending).kind, "timeout");
});

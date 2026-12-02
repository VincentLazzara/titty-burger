// deno:fetch-url. Runs without permissions: DNS, the network and Storage are injected.
import { assert, assertEquals } from "../_shared/assert.ts";
import fixture from "../../../tools/fixtures/fetch-policy-cases.json" with {
  type: "json",
};
import {
  fetchImage,
  handle,
  imageSize,
  MAX_BYTES,
  sha256Hex,
  TIMEOUT_MS,
} from "./handler.ts";
import {
  checkUrl,
  MAX_REDIRECTS,
  PolicyError,
  type Resolver,
} from "./policy.ts";

const resolve: Resolver = (host, type) => {
  const all = (fixture.dns as Record<string, string[]>)[host] ?? [];
  return Promise.resolve(
    all.filter((a) => a.includes(":") === (type === "AAAA")),
  );
};

async function reasonOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "allow";
  } catch (e) {
    if (e instanceof PolicyError) return e.reason;
    throw e;
  }
}

// 3 x 2 PNG header (signature + IHDR); enough for imageSize and Storage.
const PNG = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0,
  0,
  0,
  13,
  0x49,
  0x48,
  0x44,
  0x52,
  0,
  0,
  0,
  3,
  0,
  0,
  0,
  2,
  8,
  6,
  0,
  0,
  0,
]);

function imageResponse(): Response {
  return new Response(PNG, { headers: { "content-type": "image/png" } });
}

Deno.test("limits match the fixture", () => {
  assertEquals(MAX_BYTES, fixture.limits.fetch_url.max_bytes);
  assertEquals(TIMEOUT_MS, fixture.limits.fetch_url.timeout_ms);
  assertEquals(MAX_REDIRECTS, fixture.limits.max_redirects);
});

Deno.test("fetch-policy-cases: url_cases", async () => {
  for (const c of fixture.url_cases) {
    const got = await reasonOf(checkUrl(c.url, resolve));
    assertEquals(got, c.expect === "allow" ? "allow" : c.reason, c.id);
  }
});

Deno.test("fetch-policy-cases: redirect_cases re-check every hop", async () => {
  for (const c of fixture.redirect_cases) {
    const requested: string[] = [];
    const fetchMock = (url: string) => {
      const hop = requested.push(url) - 1;
      if (hop < c.redirects.length) {
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: c.redirects[hop] },
          }),
        );
      }
      return Promise.resolve(imageResponse());
    };
    let finalUrl = "";
    const got = await reasonOf(
      fetchImage(c.url, { fetch: fetchMock, resolve }).then((
        r,
      ) => (finalUrl = r.finalUrl)),
    );
    assertEquals(got, c.expect === "allow" ? "allow" : c.reason, c.id);
    if (c.expect === "allow") assertEquals(finalUrl, c.final_url, c.id);
    for (const url of requested) {
      assertEquals(
        await reasonOf(checkUrl(url, resolve)),
        "allow",
        `${c.id}: fetched ${url}`,
      );
    }
    assert(requested.length <= MAX_REDIRECTS + 1, c.id);
  }
});

function body(
  bytes: number,
  stall: boolean,
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const chunk = 1024 * 1024;
  let sent = 0;
  return new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason), {
        once: true,
      });
    },
    pull(controller) {
      if (sent < bytes) {
        const n = Math.min(chunk, bytes - sent);
        sent += n;
        controller.enqueue(new Uint8Array(n));
      } else if (!stall) {
        controller.close();
      } else {
        return new Promise(() => {}); // waits for the abort
      }
    },
  });
}

Deno.test("fetch-policy-cases: response_cases (type, size and time caps)", async () => {
  for (
    const c of fixture.response_cases.filter((r) => r.consumer === "fetch_url")
  ) {
    const stall = "stall" in c ? c.stall : undefined;
    const fetchMock = (_url: string, init?: RequestInit) => {
      const signal = init!.signal!;
      if (stall === "headers") {
        return new Promise<Response>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          })
        );
      }
      const headers = new Headers();
      if (c.content_type) headers.set("content-type", c.content_type);
      if ("content_length" in c) {
        headers.set("content-length", String(c.content_length));
      }
      const status = c.status;
      const stream = status === 200
        ? body(c.body_bytes, stall === "body", signal)
        : null;
      return Promise.resolve(new Response(stream, { status, headers }));
    };
    const limits = { maxBytes: MAX_BYTES, timeoutMs: stall ? 100 : TIMEOUT_MS };
    let size = -1;
    const got = await reasonOf(
      fetchImage(
        "https://images.example.com/a",
        { fetch: fetchMock, resolve },
        limits,
      )
        .then((r) => (size = r.bytes.byteLength)),
    );
    assertEquals(got, c.expect === "allow" ? "allow" : c.reason, c.id);
    if (c.expect === "allow") assertEquals(size, c.body_bytes, c.id);
  }
});

const ENV = { supabaseUrl: "http://stack.test", anonKey: "anon-key" };
const UID = "0199b0a4-0000-7000-8000-000000000001";

interface Call {
  url: string;
  init?: RequestInit;
}

function stack(storage: () => Response, image: () => Response = imageResponse) {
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
      return Promise.resolve(storage());
    }
    return Promise.resolve(image());
  };
  return { calls, deps: { env: ENV, fetch: fetchMock, resolve } };
}

function post(body: unknown, jwt: string | null = "user-jwt"): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (jwt) headers.authorization = `Bearer ${jwt}`;
  return new Request("http://fn.test/fetch-url", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const okStorage = () => Response.json({ Key: "originals/x" });

Deno.test("handler: a user JWT is required", async () => {
  const s = stack(okStorage);
  const none = await handle(
    post({ url: "https://images.example.com/a.png" }, null),
    s.deps,
  );
  assertEquals(none.status, 401);
  assertEquals(s.calls.length, 0);
  const bad = await handle(
    post({ url: "https://images.example.com/a.png" }, "forged"),
    s.deps,
  );
  assertEquals(bad.status, 401);
  assertEquals(s.calls.map((c) => c.url), [`${ENV.supabaseUrl}/auth/v1/user`]);
});

Deno.test("handler: stores under the caller's prefix with the caller's JWT", async () => {
  const s = stack(okStorage);
  const res = await handle(
    post({ url: "https://images.example.com/a.png" }),
    s.deps,
  );
  assertEquals(res.status, 200);
  const sha = await sha256Hex(PNG);
  assertEquals(await res.json(), {
    role: "original",
    acquisition: "server_fetch",
    bucket: "originals",
    storage_path: `${UID}/${sha}`,
    sha256: sha,
    bytes: PNG.byteLength,
    mime: "image/png",
    width: 3,
    height: 2,
    source_image_url: "https://images.example.com/a.png",
    final_url: "https://images.example.com/a.png",
  });
  const put = s.calls.find((c) => c.url.includes("/storage/"))!;
  assertEquals(
    put.url,
    `${ENV.supabaseUrl}/storage/v1/object/originals/${UID}/${sha}`,
  );
  assertEquals(put.init?.method, "POST");
  const h = new Headers(put.init?.headers);
  assertEquals(h.get("authorization"), "Bearer user-jwt");
  assertEquals(h.get("x-upsert"), "false");
  assertEquals(h.get("content-type"), "image/png");
});

Deno.test("handler: an existing object with the same hash counts as stored", async () => {
  const dup400 = () =>
    Response.json({
      statusCode: "409",
      error: "Duplicate",
      message: "The resource already exists",
    }, {
      status: 400,
    });
  const dup409 = () => Response.json({ error: "Duplicate" }, { status: 409 });
  for (const storage of [dup400, dup409]) {
    const res = await handle(
      post({ url: "https://images.example.com/a.png" }),
      stack(storage).deps,
    );
    assertEquals(res.status, 200);
  }
  const denied = () =>
    Response.json({ statusCode: "403", error: "Unauthorized" }, {
      status: 400,
    });
  const res = await handle(
    post({ url: "https://images.example.com/a.png" }),
    stack(denied).deps,
  );
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: "storage_failed" });
});

Deno.test("handler: policy denials store nothing", async () => {
  const cases: [string, number, string][] = [
    ["https://www.amazon.com/x.jpg", 403, "denied_host"],
    ["http://169.254.169.254/latest/meta-data/", 403, "private_address"],
    ["ftp://images.example.com/a.jpg", 403, "scheme"],
    ["not a url", 400, "invalid_url"],
  ];
  for (const [url, status, error] of cases) {
    const s = stack(okStorage);
    const res = await handle(post({ url }), s.deps);
    assertEquals(res.status, status, url);
    assertEquals(await res.json(), { error }, url);
    assert(!s.calls.some((c) => c.url.includes("/storage/")), url);
  }
  const html = stack(
    okStorage,
    () => new Response("<html>", { headers: { "content-type": "text/html" } }),
  );
  const res = await handle(
    post({ url: "https://images.example.com/a" }),
    html.deps,
  );
  assertEquals(res.status, 422);
  assert(!html.calls.some((c) => c.url.includes("/storage/")));
});

Deno.test("handler: rejects other methods and bad bodies", async () => {
  const s = stack(okStorage);
  const get = await handle(new Request("http://fn.test/fetch-url"), s.deps);
  assertEquals(get.status, 405);
  const missing = await handle(post({}), s.deps);
  assertEquals(missing.status, 400);
});

Deno.test("imageSize reads GIF, JPEG and WebP headers", () => {
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 5, 0, 7, 0]);
  assertEquals(imageSize(gif), { width: 5, height: 7 });
  const jpeg = new Uint8Array(40);
  jpeg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  jpeg.set([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x03], 20);
  assertEquals(imageSize(jpeg), { width: 3, height: 2 });
  const webp = new Uint8Array(30);
  webp.set(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8X"));
  webp.set([9, 0, 0, 4, 0, 0], 24);
  assertEquals(imageSize(webp), { width: 10, height: 5 });
  assertEquals(imageSize(new Uint8Array([1, 2, 3])), null);
});

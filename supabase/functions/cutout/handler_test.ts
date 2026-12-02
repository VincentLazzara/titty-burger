// deno:cutout (WP-10.63, ADR-0021 §2). GoTrue, PostgREST and fal are fakes; no network.
import { assert, assertEquals } from "../_shared/assert.ts";
import { type Deps, handle, MAX_BODY } from "./handler.ts";

const env = {
  supabaseUrl: "https://stack.test",
  anonKey: "anon",
  falKey: "fal-secret-key",
};
const JOB = "0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c7d";
const TOKEN = "0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c7e";
const CALL = "0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c7f";
const JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwg";
const ORIGIN = "https://saver-library.pages.dev";

function pngUri(width: number, height: number, colour = 0): string {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, width);
  v.setUint32(20, height);
  b[24] = 8;
  b[25] = colour;
  return "data:image/png;base64," + btoa(String.fromCharCode(...b));
}
const MASK = pngUri(1600, 2048);

type Seen = {
  rpc: { name: string; p: Record<string, unknown>; auth: string }[];
  fal: { url: string; body: Record<string, unknown> }[];
  logs: string[];
};

interface Opts {
  user?: boolean;
  begin?: Record<string, unknown> | number;
  end?: Record<string, unknown> | number;
  fal?: () => Response | Promise<Response>;
  falKey?: string;
}

function deps(
  opts: Opts = {},
  seen: Seen = { rpc: [], fal: [], logs: [] },
): Deps {
  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    if (url === "https://stack.test/auth/v1/user") {
      return Promise.resolve(
        opts.user === false
          ? new Response("{}", { status: 401 })
          : Response.json({ id: "user-1" }),
      );
    }
    const m = /^https:\/\/stack\.test\/rest\/v1\/rpc\/(\w+)$/.exec(url);
    if (m) {
      const p = JSON.parse(String(init?.body)).p;
      seen.rpc.push({
        name: m[1],
        p,
        auth: (init?.headers as Record<string, string>).authorization,
      });
      const answer = m[1] === "polish_cutout_begin_mine"
        ? opts.begin ?? { status: "ok", call_id: CALL, remaining: 41 }
        : opts.end ?? { status: "ok" };
      return Promise.resolve(
        typeof answer === "number"
          ? new Response("oops", { status: answer })
          : Response.json(answer),
      );
    }
    if (url.startsWith("https://fal.run/")) {
      seen.fal.push({ url, body: JSON.parse(String(init?.body)) });
      if (!opts.fal) {
        return Promise.resolve(
          Response.json({ image: { url: MASK }, mask_image: { url: MASK } }, {
            headers: {
              "x-fal-request-id": "req-9",
              "x-fal-billable-units": "1",
            },
          }),
        );
      }
      return Promise.resolve(opts.fal());
    }
    return Promise.resolve(new Response("unexpected", { status: 500 }));
  };
  return {
    env: { ...env, falKey: opts.falKey ?? env.falKey },
    fetch,
    log: (line) => seen.logs.push(line),
    clock: (() => {
      let t = 0;
      return () => (t += 5);
    })(),
  };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://stack.test/functions/v1/cutout", {
    method: "POST",
    headers: {
      authorization: "Bearer user-jwt",
      "content-type": "application/json",
      origin: ORIGIN,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const good = (extra: Record<string, unknown> = {}) => ({
  protocol_version: 2,
  job_id: JOB,
  claim_token: TOKEN,
  image: JPEG,
  ...extra,
});

async function call(opts: Opts = {}, body: unknown = good(), seen?: Seen) {
  const s = seen ?? { rpc: [], fal: [], logs: [] };
  const res = await handle(post(body), deps(opts, s));
  return {
    status: res.status,
    body: await res.json(),
    headers: res.headers,
    seen: s,
  };
}

Deno.test("a mask: begin with the caller's JWT, fal, end with the outcome; the reply is the mask", async () => {
  const r = await call();
  assertEquals(r.status, 200);
  assertEquals(r.body, {
    mask: MASK,
    width: 1600,
    height: 2048,
    remaining: 41,
  });
  assertEquals(r.headers.get("access-control-allow-origin"), ORIGIN);
  assertEquals(r.seen.rpc.map((x) => x.name), [
    "polish_cutout_begin_mine",
    "polish_cutout_end_mine",
  ]);
  assert(
    r.seen.rpc.every((x) => x.auth === "Bearer user-jwt"),
    "PostgREST gets the caller's JWT, never a service key",
  );
  assertEquals(r.seen.rpc[0].p, {
    protocol_version: 2,
    job_id: JOB,
    claim_token: TOKEN,
  });
  assertEquals(r.seen.rpc[1].p.call_id, CALL);
  assertEquals(r.seen.rpc[1].p.outcome, "ok");
  assertEquals(r.seen.rpc[1].p.billable_units, 1);
  assert(typeof r.seen.rpc[1].p.ms === "number", "the call's time");
  assertEquals(r.seen.fal.length, 1);
  assertEquals(
    r.seen.fal[0].body.image_url,
    JPEG,
    "the data URI goes to fal unchanged",
  );
});

Deno.test("CORS preflight, methods and the caller", async () => {
  const pre = await handle(
    new Request("https://stack.test/functions/v1/cutout", {
      method: "OPTIONS",
      headers: { origin: ORIGIN },
    }),
    deps(),
  );
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get("access-control-allow-origin"), ORIGIN);
  const other = await handle(
    new Request("https://stack.test/functions/v1/cutout", {
      method: "OPTIONS",
      headers: { origin: "https://evil.test" },
    }),
    deps(),
  );
  assertEquals(other.headers.get("access-control-allow-origin"), null);
  const get = await handle(
    new Request("https://stack.test/functions/v1/cutout"),
    deps(),
  );
  assertEquals(get.status, 405);
  assertEquals((await call({ user: false })).status, 401);
});

Deno.test("the request is checked before anything is recorded", async () => {
  const cases: [unknown, number, string][] = [
    ["not json", 400, "invalid_body"],
    [[1], 400, "invalid_body"],
    [good({ protocol_version: 1 }), 400, "unsupported_protocol"],
    [good({ job_id: "nope" }), 400, "invalid_body"],
    [good({ claim_token: 7 }), 400, "invalid_body"],
    [good({ image: "https://example.com/a.jpg" }), 422, "unreadable"],
    [
      good({ image: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }),
      422,
      "unreadable",
    ],
    [
      good({ image: "data:image/png;base64,/9j/4AAQSkZJRgABAQAAAQ" }),
      422,
      "unreadable",
    ],
    [good({ image: "data:image/jpeg;base64,!!" }), 422, "unreadable"],
  ];
  for (const [body, status, error] of cases) {
    const r = await call({}, body);
    assertEquals(
      [r.status, r.body.error],
      [status, error],
      JSON.stringify(body).slice(0, 80),
    );
    assertEquals(
      r.seen.rpc.length + r.seen.fal.length,
      0,
      "no RPC, no fal call",
    );
  }
  const webp = "data:image/webp;base64," + btoa("RIFF\x10\0\0\0WEBPVP8 ");
  assertEquals(
    (await call({}, good({ image: webp }))).status,
    200,
    "WebP is accepted",
  );
});

Deno.test("a body over 12 MiB is too_large, refused unread", async () => {
  const s: Seen = { rpc: [], fal: [], logs: [] };
  const declared = await handle(
    post("{}", { "content-length": String(MAX_BODY + 1) }),
    deps({}, s),
  );
  assertEquals([declared.status, await declared.json()], [422, {
    error: "too_large",
    retryable: false,
  }]);
  const big = JSON.stringify(
    good({ image: "data:image/jpeg;base64,/9j/" + "A".repeat(MAX_BODY) }),
  );
  const streamed = await handle(
    new Request("https://stack.test/functions/v1/cutout", {
      method: "POST",
      headers: { authorization: "Bearer user-jwt" },
      body: new Blob([big]).stream(),
    }),
    deps({}, s),
  );
  assertEquals(streamed.status, 422);
  assertEquals(s.rpc.length + s.fal.length, 0);
});

Deno.test("no FAL_KEY: 503 cutout_unavailable, nothing recorded, no fal call", async () => {
  const r = await call({ falKey: "" });
  assertEquals([r.status, r.body], [503, { error: "cutout_unavailable" }]);
  assertEquals(r.seen.rpc.length + r.seen.fal.length, 0);
});

Deno.test("begin's answers: the cap, a lost claim, a broken RPC", async () => {
  const cap = await call({
    begin: { status: "cap_reached", retry_at: "2026-11-17T00:00:00.000Z" },
  });
  assertEquals([cap.status, cap.body], [429, {
    error: "daily_cap",
    retry_at: "2026-11-17T00:00:00.000Z",
  }]);
  for (const status of ["invalid", "superseded", "cancelled"]) {
    const r = await call({ begin: { status } });
    assertEquals([r.status, r.body], [409, { error: "superseded" }], status);
    assertEquals(r.seen.fal.length, 0, "no fal call");
  }
  const broken = await call({ begin: 500 });
  assertEquals([broken.status, broken.body], [502, {
    error: "cutout_failed",
    retryable: true,
  }]);
  const odd = await call({ begin: { status: "ok" } });
  assertEquals(odd.status, 502, "ok without a call id");
  assertEquals(cap.seen.fal.length + broken.seen.fal.length, 0);
});

Deno.test("fal's errors map to the reply, and the outcome is recorded", async () => {
  const cases: [() => Response, number, Record<string, unknown>, string][] = [
    [() => new Response("{}", { status: 401 }), 503, {
      error: "cutout_unavailable",
    }, "unavailable"],
    [() => new Response("{}", { status: 403 }), 503, {
      error: "cutout_unavailable",
    }, "unavailable"],
    [() => new Response("{}", { status: 404 }), 503, {
      error: "cutout_unavailable",
    }, "unavailable"],
    [
      () =>
        new Response("{}", { status: 429, headers: { "retry-after": "20" } }),
      429,
      { error: "busy", retry_after_s: 20 },
      "busy",
    ],
    [
      () =>
        Response.json({ detail: [{ type: "image_load_error" }] }, {
          status: 422,
        }),
      422,
      { error: "unreadable", retryable: false },
      "unreadable",
    ],
    [
      () =>
        Response.json({ detail: [{ type: "image_too_large" }] }, {
          status: 422,
        }),
      422,
      { error: "too_large", retryable: false },
      "too_large",
    ],
    [() => new Response("{}", { status: 413 }), 422, {
      error: "too_large",
      retryable: false,
    }, "too_large"],
    [() => new Response("{}", { status: 500 }), 502, {
      error: "cutout_failed",
      retryable: true,
    }, "failed"],
    [() => new Response("{}", { status: 504 }), 504, {
      error: "timeout",
      retryable: true,
    }, "timeout"],
    [
      () => Response.json({ image: { url: pngUri(10, 10, 6) } }),
      502,
      { error: "bad_output", retryable: true },
      "bad_output",
    ],
  ];
  for (const [res, status, body, outcome] of cases) {
    const r = await call({ fal: res });
    assertEquals([r.status, r.body], [status, body], outcome);
    assertEquals(r.seen.rpc[1]?.p.outcome, outcome, `end records ${outcome}`);
    assertEquals(r.seen.rpc[1]?.p.billable_units, null);
  }
});

Deno.test("fal over its time cap: 504 timeout, recorded", async () => {
  const s: Seen = { rpc: [], fal: [], logs: [] };
  const d = deps({}, s);
  const fetch = d.fetch;
  d.fetch = (url, init) =>
    url.startsWith("https://fal.run/")
      ? new Promise((_resolve, reject) =>
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
        )
      )
      : fetch(url, init);
  d.limits = { falMs: 20 };
  const res = await handle(post(good()), d);
  assertEquals([res.status, await res.json()], [504, {
    error: "timeout",
    retryable: true,
  }]);
  assertEquals(s.rpc[1].p.outcome, "timeout");
});

Deno.test("GoTrue over its time cap: 502 cutout_failed, nothing recorded", async () => {
  const s: Seen = { rpc: [], fal: [], logs: [] };
  const d = deps({}, s);
  const fetch = d.fetch;
  d.fetch = (url, init) =>
    url.endsWith("/auth/v1/user")
      ? new Promise((_resolve, reject) =>
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
        )
      )
      : fetch(url, init);
  d.limits = { rpcMs: 20 };
  const res = await handle(post(good()), d);
  assertEquals([res.status, await res.json()], [502, {
    error: "cutout_failed",
    retryable: true,
  }]);
  assertEquals([s.rpc.length, s.fal.length], [0, 0]);
});

Deno.test("a lost end still answers the mask", async () => {
  const r = await call({ end: 500 });
  assertEquals(r.status, 200);
  assertEquals(r.body.mask, MASK);
});

Deno.test("logs hold the outcome, fal's status, request id, time and units, never the key, JWT or image", async () => {
  const seen: Seen = { rpc: [], fal: [], logs: [] };
  await call({}, good(), seen);
  await call({ fal: () => new Response("{}", { status: 401 }) }, good(), seen);
  await call({ falKey: "" }, good(), seen);
  await call(
    {},
    good({ image: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }),
    seen,
  );
  assertEquals(seen.logs.length, 4);
  const first = JSON.parse(seen.logs[0]);
  assertEquals(
    [
      first.fn,
      first.outcome,
      first.fal_status,
      first.fal_request_id,
      first.billable_units,
    ],
    ["cutout", "ok", 200, "req-9", 1],
  );
  assert(
    typeof first.ms === "number" && typeof first.fal_ms === "number",
    "times",
  );
  for (const line of seen.logs) {
    for (
      const secret of [
        "fal-secret-key",
        "user-jwt",
        "base64",
        "/9j/",
        "iVBOR",
        "R0lGOD",
      ]
    ) {
      assert(!line.includes(secret), `a log line holds ${secret}: ${line}`);
    }
  }
});

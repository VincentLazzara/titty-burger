// deno:send-apns. A mock APNs (an injected fetch) and an in-memory store; no permissions needed.
import { assert, assertEquals } from "../_shared/assert.ts";
import type { Delivery } from "./apns.ts";
import { type Deps, handle, SECRET_HEADER } from "./handler.ts";
import {
  type CachedJwt,
  type DeliveryResult,
  PostgrestStore,
  type Store,
  StoreError,
} from "./store.ts";

const SECRET = "test-secret";
const KEY_ID = "ABC123DEFG";
const TEAM_ID = "TEAM123456";
const T0 = Date.parse("2026-10-05T12:00:00Z");
const MIN = 60_000;

const pair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  [
    "sign",
    "verify",
  ],
) as CryptoKeyPair;
const pkcs8 = new Uint8Array(
  await crypto.subtle.exportKey("pkcs8", pair.privateKey),
);
const PEM = `-----BEGIN PRIVATE KEY-----\n${
  btoa(String.fromCharCode(...pkcs8)).match(/.{1,64}/g)!.join("\n")
}\n-----END PRIVATE KEY-----\n`;

interface Device {
  apns_token: string | null;
  apns_env: "development" | "production" | null;
  apns_topic: string | null;
}

type Row = Omit<Delivery, "apns_token" | "apns_env" | "apns_topic"> & {
  state: string;
};

class MemoryStore implements Store {
  devices = new Map<string, Device>();
  rows = new Map<string, Row>();
  jwt = new Map<string, CachedJwt>();
  recorded: DeliveryResult[] = [];
  loads = 0;
  puts = 0;

  constructor(private readonly now: () => Date) {}

  loadDeliveries(ids: string[]): Promise<Delivery[]> {
    this.loads++;
    return Promise.resolve(
      ids.map((id) => this.rows.get(id)).filter((r): r is Row =>
        !!r && r.state === "queued"
      )
        .map(({ state: _state, ...r }) => ({
          ...r,
          ...this.devices.get(r.device_id)!,
        })),
    );
  }

  getJwt(id: string): Promise<CachedJwt | null> {
    return Promise.resolve(this.jwt.get(id) ?? null);
  }

  putJwt(
    id: string,
    jwt: CachedJwt,
    olderThanSeconds: number,
  ): Promise<CachedJwt> {
    this.puts++;
    const cur = this.jwt.get(id);
    if (
      !cur ||
      this.now().getTime() - Date.parse(cur.issued_at) >=
        olderThanSeconds * 1000
    ) {
      this.jwt.set(id, jwt);
    }
    return Promise.resolve(this.jwt.get(id)!);
  }

  recordResults(results: DeliveryResult[]): Promise<void> {
    this.recorded.push(...results);
    for (const r of results) {
      this.rows.get(r.delivery_id)!.state = r.state;
      const device = this.devices.get(r.device_id)!;
      if (r.clear_token && device.apns_token === r.apns_token) {
        device.apns_token = null;
      }
    }
    return Promise.resolve();
  }
}

type Script = { status: number; reason?: string } | "network" | "hang";

class MockApns {
  requests: { url: string; headers: Headers; body: Record<string, unknown> }[] =
    [];
  byToken = new Map<string, Script | ((jwt: string) => Script)>();
  onSend?: () => void;

  fetch = (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    this.requests.push({ url, headers, body: JSON.parse(String(init?.body)) });
    this.onSend?.();
    const token = url.split("/").pop()!;
    const entry = this.byToken.get(token) ?? { status: 200 };
    const script = typeof entry === "function"
      ? entry(headers.get("authorization")!.slice(7))
      : entry;
    if (script === "network") {
      return Promise.reject(new TypeError("connection reset"));
    }
    if (script === "hang") {
      return new Promise((_, reject) =>
        init!.signal!.addEventListener(
          "abort",
          () => reject(init!.signal!.reason),
        )
      );
    }
    const body = script.status === 200
      ? ""
      : JSON.stringify({ reason: script.reason });
    return Promise.resolve(new Response(body, { status: script.status }));
  };
}

const HOSTS = {
  development: "https://sandbox.apns.test",
  production: "https://prod.apns.test",
};

function setup(clock = { t: T0 }) {
  const now = () => new Date(clock.t);
  const store = new MemoryStore(now);
  const apns = new MockApns();
  const deps: Deps = {
    env: { secret: SECRET, keyId: KEY_ID, teamId: TEAM_ID, privateKey: PEM },
    store,
    fetch: apns.fetch,
    now,
    hosts: HOSTS,
    pushTimeoutMs: 50,
  };
  let n = 0;
  const add = (
    opts: Partial<Row> & {
      token?: string | null;
      env?: Device["apns_env"];
      topic?: string | null;
    } = {},
  ): string => {
    n++;
    const id = `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
    const deviceId = opts.device_id ??
      `00000000-0000-7000-9000-${String(n).padStart(12, "0")}`;
    if (!store.devices.has(deviceId)) {
      store.devices.set(deviceId, {
        apns_token: opts.token === undefined ? `token${n}` : opts.token,
        apns_env: opts.env === undefined ? "development" : opts.env,
        apns_topic: opts.topic === undefined ? "com.saver.ios" : opts.topic,
      });
    }
    store.rows.set(id, {
      id,
      user_id: "00000000-0000-7000-a000-000000000001",
      reminder_id: `00000000-0000-7000-b000-${String(n).padStart(12, "0")}`,
      occurrence_rev: 1,
      device_id: deviceId,
      channel: "apns_alert",
      device_deleted: false,
      reminder_deleted: false,
      fire_at: new Date(clock.t).toISOString(),
      kind: "relative",
      lead_seconds: 1800,
      anchor: "ends_at",
      item_title: "Walnut chair",
      state: "queued",
      ...opts,
    });
    return id;
  };
  const call = async (ids: string[], secret: string | null = SECRET) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (secret !== null) headers[SECRET_HEADER] = secret;
    const res = await handle(
      new Request("http://fn.test/send-apns", {
        method: "POST",
        headers,
        body: JSON.stringify({ delivery_ids: ids }),
      }),
      deps,
    );
    return { status: res.status, body: await res.json() };
  };
  return { clock, store, apns, deps, add, call };
}

const tokenOf = (s: ReturnType<typeof setup>, i: number) =>
  s.apns.requests[i].headers.get("authorization")!.replace(/^bearer /, "");

function decode(part: string): Record<string, unknown> {
  return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
}

async function verifyJwt(jwt: string): Promise<boolean> {
  const [h, p, s] = jwt.split(".");
  const sig = Uint8Array.from(
    atob(s.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
  return await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    pair.publicKey,
    sig,
    new TextEncoder().encode(`${h}.${p}`),
  );
}

Deno.test("shared secret is required", async () => {
  const s = setup();
  const id = s.add();
  assertEquals((await s.call([id], null)).status, 401);
  assertEquals((await s.call([id], "wrong")).status, 401);
  assertEquals(s.store.loads, 0);
  assertEquals(s.apns.requests.length, 0);
  s.deps.env.secret = "";
  assertEquals((await s.call([id], "")).status, 500);
});

Deno.test("rejects bad batches", async () => {
  const s = setup();
  assertEquals((await s.call(["not-a-uuid"])).status, 400);
  const many = Array.from({ length: 501 }, () => crypto.randomUUID());
  assertEquals((await s.call(many)).status, 400);
  const get = await handle(new Request("http://fn.test/send-apns"), s.deps);
  assertEquals(get.status, 405);
  const empty = await s.call([]);
  assertEquals([empty.status, empty.body.results.length], [200, 0]);
});

Deno.test("ES256 provider token is valid and reused across calls for 50 min", async () => {
  const s = setup();
  const a = s.add();
  await s.call([a]);
  const first = tokenOf(s, 0);
  assert(await verifyJwt(first), "signature verifies with the public key");
  const [h, p] = first.split(".");
  assertEquals(decode(h), { alg: "ES256", kid: KEY_ID });
  assertEquals(decode(p), { iss: TEAM_ID, iat: T0 / 1000 });
  assertEquals(s.store.puts, 1);

  s.clock.t = T0 + 49 * MIN; // another invocation, possibly another instance: same cache row
  await s.call([s.add(), s.add(), s.add()]);
  assertEquals(s.apns.requests.slice(1).map((_, i) => tokenOf(s, i + 1)), [
    first,
    first,
    first,
  ]);
  assertEquals(s.store.puts, 1);

  s.clock.t = T0 + 51 * MIN;
  await s.call([s.add()]);
  const second = tokenOf(s, 4);
  assert(second !== first, "a token older than 50 min is replaced");
  assertEquals(decode(second.split(".")[1]).iat, (T0 + 51 * MIN) / 1000);
  assertEquals(s.store.puts, 2);
});

Deno.test("a batch mints at most one token", async () => {
  const s = setup();
  const ids = Array.from({ length: 6 }, () => s.add());
  await s.call(ids);
  assertEquals(s.store.puts, 1);
  assertEquals(new Set(s.apns.requests.map((_, i) => tokenOf(s, i))).size, 1);
});

Deno.test("headers and payload per channel", async () => {
  const s = setup();
  const alert = s.add({ fire_at: new Date(T0 - 2 * MIN).toISOString() });
  const wake = s.add({
    channel: "apns_wake",
    env: "production",
    topic: "com.saver.mac",
  });
  const { body } = await s.call([alert, wake]);
  assertEquals(body.results.map((r: DeliveryResult) => r.state), [
    "accepted",
    "accepted",
  ]);

  const [a, w] = s.apns.requests;
  const rowA = s.store.rows.get(alert)!;
  assertEquals(a.url, `${HOSTS.development}/3/device/token1`);
  assertEquals(a.headers.get("apns-push-type"), "alert");
  assertEquals(a.headers.get("apns-priority"), "10");
  assertEquals(
    a.headers.get("apns-collapse-id"),
    `reminder:${rowA.reminder_id}`,
  );
  assertEquals(a.headers.get("apns-topic"), "com.saver.ios");
  assertEquals(
    a.headers.get("apns-expiration"),
    String((T0 - 2 * MIN + 10 * MIN) / 1000),
  );
  assertEquals(a.body, {
    aps: {
      alert: {
        title: "Walnut chair",
        "loc-key": "reminder_push_ends_in",
        "loc-args": ["28"],
      },
      sound: "default",
    },
    reminder_id: rowA.reminder_id,
    occurrence_rev: 1,
    user_id: rowA.user_id,
  });

  const rowW = s.store.rows.get(wake)!;
  assertEquals(w.url, `${HOSTS.production}/3/device/token2`);
  assertEquals(w.headers.get("apns-push-type"), "background");
  assertEquals(w.headers.get("apns-priority"), "5");
  assertEquals(w.headers.get("apns-collapse-id"), null);
  assertEquals(w.headers.get("apns-topic"), "com.saver.mac");
  assertEquals(w.body, {
    aps: { "content-available": 1 },
    reminder_id: rowW.reminder_id,
    occurrence_rev: 1,
    user_id: rowW.user_id,
  });
});

Deno.test("410 and BadDeviceToken clear the token; other 4xx do not", async () => {
  const s = setup();
  const gone = s.add({ token: "gone" });
  const bad = s.add({ token: "bad" });
  const topic = s.add({ token: "topic" });
  s.apns.byToken.set("gone", { status: 410, reason: "Unregistered" });
  s.apns.byToken.set("bad", { status: 400, reason: "BadDeviceToken" });
  s.apns.byToken.set("topic", {
    status: 400,
    reason: "DeviceTokenNotForTopic",
  });
  const { body } = await s.call([gone, bad, topic]);
  assertEquals(
    body.results.map((
      r: DeliveryResult,
    ) => [r.state, r.error, r.clear_token, r.apns_token]),
    [
      ["failed", "410 Unregistered", true, "gone"],
      ["failed", "400 BadDeviceToken", true, "bad"],
      ["failed", "400 DeviceTokenNotForTopic", false, "topic"],
    ],
  );
  const tokens = [gone, bad, topic].map((id) =>
    s.store.devices.get(s.store.rows.get(id)!.device_id)!.apns_token
  );
  assertEquals(tokens, [null, null, "topic"]);

  const again = s.add({ device_id: s.store.rows.get(gone)!.device_id });
  const second = await s.call([again]);
  assertEquals(second.body.results[0].state, "skipped_no_token");
  assertEquals(s.apns.requests.length, 3);
});

Deno.test("retryable errors stay queued inside the window; terminal errors fail", async () => {
  const s = setup();
  const cases: [
    string,
    Parameters<MockApns["byToken"]["set"]>[1],
    string,
    string,
  ][] = [
    [
      "busy",
      { status: 429, reason: "TooManyRequests" },
      "queued",
      "429 TooManyRequests",
    ],
    [
      "down",
      { status: 503, reason: "ServiceUnavailable" },
      "queued",
      "503 ServiceUnavailable",
    ],
    [
      "oops",
      { status: 500, reason: "InternalServerError" },
      "queued",
      "500 InternalServerError",
    ],
    ["reset", "network", "queued", "network: connection reset"],
    ["slow", "hang", "queued", "timeout"],
    ["topicx", { status: 400, reason: "BadTopic" }, "failed", "400 BadTopic"],
    [
      "huge",
      { status: 413, reason: "PayloadTooLarge" },
      "failed",
      "413 PayloadTooLarge",
    ],
    ["path", { status: 404, reason: "BadPath" }, "failed", "404 BadPath"],
  ];
  const ids = cases.map(([token, script]) => {
    s.apns.byToken.set(token, script);
    return s.add({ token });
  });
  const { body } = await s.call(ids);
  assertEquals(
    body.results.map((r: DeliveryResult) => [r.state, r.error, r.clear_token]),
    cases.map(([, , state, error]) => [state, error, false]),
  );
  assertEquals(
    ids.map((id) => s.store.rows.get(id)!.state),
    cases.map(([, , state]) => state),
  );
});

Deno.test("a retryable error after the window closes expires the delivery", async () => {
  const s = setup();
  const id = s.add({ token: "down" });
  s.apns.byToken.set("down", { status: 503, reason: "ServiceUnavailable" });
  s.apns.onSend = () => (s.clock.t = T0 + 10 * MIN); // the window ends while the push is in flight
  const { body } = await s.call([id]);
  assertEquals([body.results[0].state, body.results[0].error], [
    "expired",
    "503 ServiceUnavailable",
  ]);
});

Deno.test("rows that should not be pushed are not sent", async () => {
  const s = setup();
  const late = s.add({ fire_at: new Date(T0 - 11 * MIN).toISOString() });
  const noToken = s.add({ token: null });
  const deleted = s.add({ reminder_deleted: true });
  const accepted = s.add({ state: "accepted" });
  const local = s.add({ channel: "apns_alert", state: "skipped_denied" });
  const unknown = "00000000-0000-7000-8000-ffffffffffff";
  const { body } = await s.call([
    late,
    noToken,
    deleted,
    accepted,
    local,
    unknown,
  ]);
  assertEquals(
    body.results.map((r: DeliveryResult) => [r.delivery_id, r.state]),
    [
      [late, "expired"],
      [noToken, "skipped_no_token"],
      [deleted, "failed"],
    ],
  );
  assertEquals(body.ignored, [accepted, local, unknown]);
  assertEquals(s.apns.requests.length, 0);
  assertEquals(s.store.puts, 0);
});

Deno.test("a rejected provider token is replaced once, only when older than 20 min", async () => {
  const s = setup();
  s.apns.byToken.set(
    "t",
    (jwt) =>
      decode(jwt.split(".")[1]).iat === T0 / 1000
        ? { status: 403, reason: "ExpiredProviderToken" }
        : { status: 200 },
  );
  const first = s.add({ token: "t" });
  // Cache a token minted at T0 by an earlier call.
  s.apns.byToken.set("warm", { status: 200 });
  await s.call([s.add({ token: "warm" })]);
  assertEquals(s.store.puts, 1);

  s.clock.t = T0 + 5 * MIN; // too young to replace: fail without minting
  let res = await s.call([first]);
  assertEquals([res.body.results[0].state, res.body.results[0].error], [
    "failed",
    "403 ExpiredProviderToken",
  ]);
  assertEquals(s.store.puts, 1);

  s.clock.t = T0 + 25 * MIN; // old enough: one refresh for the whole batch, then resend
  const batch = [
    s.add({ device_id: s.store.rows.get(first)!.device_id }),
    s.add({ token: "t" }),
  ];
  res = await s.call(batch);
  assertEquals(res.body.results.map((r: DeliveryResult) => r.state), [
    "accepted",
    "accepted",
  ]);
  assertEquals(s.store.puts, 2);
});

Deno.test("PostgrestStore: reads with the service role and writes through RPCs", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const row = {
    id: "d1",
    user_id: "u1",
    reminder_id: "r1",
    occurrence_rev: 2,
    device_id: "dev1",
    channel: "apns_alert",
    device: {
      apns_token: "tok",
      apns_env: "production",
      apns_topic: "com.saver.mac",
      deleted_at: null,
    },
    reminder: {
      fire_at: "2026-10-05T12:00:00Z",
      kind: "absolute",
      lead_seconds: null,
      anchor: null,
      deleted_at: null,
      item: { title: "Lamp" },
    },
  };
  const fetchMock = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("/rest/v1/reminder_deliveries")) {
      return Promise.resolve(Response.json([row]));
    }
    if (url.endsWith("/rpc/apns_jwt_get")) {
      return Promise.resolve(Response.json(null));
    }
    if (url.endsWith("/rpc/apns_jwt_put")) {
      return Promise.resolve(
        Response.json({ jwt: "j", issued_at: "2026-10-05T12:00:00Z" }),
      );
    }
    return Promise.resolve(
      Response.json({
        code: "PGRST202",
        message: "Could not find the function",
      }, { status: 404 }),
    );
  };
  const store = new PostgrestStore(
    "http://stack.test",
    "service-key",
    fetchMock,
  );

  const [d] = await store.loadDeliveries(["d1"]);
  assertEquals(d, {
    id: "d1",
    user_id: "u1",
    reminder_id: "r1",
    occurrence_rev: 2,
    device_id: "dev1",
    channel: "apns_alert",
    apns_token: "tok",
    apns_env: "production",
    apns_topic: "com.saver.mac",
    device_deleted: false,
    reminder_deleted: false,
    fire_at: "2026-10-05T12:00:00Z",
    kind: "absolute",
    lead_seconds: null,
    anchor: null,
    item_title: "Lamp",
  });
  const read = new URL(calls[0].url);
  assertEquals(read.searchParams.get("id"), "in.(d1)");
  assertEquals(read.searchParams.get("state"), "eq.queued");
  assertEquals(read.searchParams.get("channel"), "in.(apns_alert,apns_wake)");
  const h = new Headers(calls[0].init?.headers);
  assertEquals([h.get("apikey"), h.get("authorization")], [
    "service-key",
    "Bearer service-key",
  ]);

  assertEquals(await store.getJwt(KEY_ID), null);
  assertEquals(JSON.parse(String(calls[1].init?.body)), { p: { id: KEY_ID } });
  await store.putJwt(
    KEY_ID,
    { jwt: "j", issued_at: "2026-10-05T12:00:00Z" },
    3000,
  );
  assertEquals(JSON.parse(String(calls[2].init?.body)), {
    p: {
      id: KEY_ID,
      jwt: "j",
      issued_at: "2026-10-05T12:00:00Z",
      replace_older_than_seconds: 3000,
    },
  });

  const result: DeliveryResult = {
    delivery_id: "d1",
    device_id: "dev1",
    state: "failed",
    error: "410 Unregistered",
    clear_token: true,
    apns_token: "tok",
  };
  let thrown: unknown;
  await store.recordResults([result]).catch((e) => (thrown = e));
  assert(
    thrown instanceof StoreError &&
      thrown.message.includes("RPC not deployed yet"),
  );
  assertEquals(
    calls[3].url,
    "http://stack.test/rest/v1/rpc/apns_record_results",
  );
  assertEquals(JSON.parse(String(calls[3].init?.body)), {
    p: { results: [result] },
  });
});

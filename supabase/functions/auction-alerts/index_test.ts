// deno:auction-alerts. A mock push service (an injected fetch) that decrypts what it receives as a
// browser would, and an in-memory store; test VAPID keys made here. No permissions needed.
import { assert, assertEquals } from "../_shared/assert.ts";
import { type Deps, handle, payloadFor, SECRET_HEADER } from "./handler.ts";
import type {
  PendingAlert,
  PendingSubscription,
  RecordSummary,
  Store,
  SubscriptionResult,
} from "./store.ts";
import {
  b64u,
  type Bytes,
  concat,
  ecdhKeys,
  encrypt,
  pushEndpoint,
  unb64u,
  vapidAuthorization,
  vapidKeys,
} from "./webpush.ts";

const SECRET = "test-secret";
const T0 = Date.parse("2026-11-08T16:00:00Z");
const enc = new TextEncoder();

// --- RFC 8291 §5: the example message ------------------------------------------------------

Deno.test("encrypt reproduces the RFC 8291 example", async () => {
  const as = await ecdhKeys(
    unb64u(
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
    ),
    unb64u("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
  );
  const body = await encrypt(
    enc.encode("When I grow up, I want to be a watermelon"),
    unb64u(
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    ),
    unb64u("BTBZMqHH6r4Tts7J_aSIgg"),
    { as, salt: unb64u("DGv6ra1nlYgDCS1FRnbzlw") },
  );
  assertEquals(
    b64u(body),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

// --- A browser: its subscription keys, and decryption of what reaches it -------------------

interface Browser {
  sub: { endpoint: string; p256dh: string; auth: string };
  privateKey: CryptoKey;
  publicKey: Bytes;
  authSecret: Bytes;
}

async function browser(endpoint: string): Promise<Browser> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  ) as CryptoKeyPair;
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  return {
    sub: { endpoint, p256dh: b64u(publicKey), auth: b64u(authSecret) },
    privateKey: pair.privateKey,
    publicKey,
    authSecret,
  };
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const k = await crypto.subtle.importKey(
    "raw",
    concat(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, concat(data)));
}

/** RFC 8291 decryption on the receiving side. */
async function decrypt(b: Browser, body: Uint8Array): Promise<unknown> {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const record = body.slice(21 + idlen);
  const as = await crypto.subtle.importKey(
    "raw",
    asPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: as },
      b.privateKey,
      256,
    ),
  );
  const prkKey = await hmac(b.authSecret, ecdh);
  const ikm = await hmac(
    prkKey,
    concat(
      enc.encode("WebPush: info\0"),
      b.publicKey,
      asPublic,
      Uint8Array.of(1),
    ),
  );
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(
    prk,
    enc.encode("Content-Encoding: aes128gcm\0\x01"),
  )).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01")))
    .slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
    "decrypt",
  ]);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, record),
  );
  assertEquals(plain[plain.length - 1], 2, "last record delimiter");
  return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
}

// --- VAPID ---------------------------------------------------------------------------------

const vapidPair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
) as CryptoKeyPair;
const VAPID_PUBLIC = b64u(
  new Uint8Array(await crypto.subtle.exportKey("raw", vapidPair.publicKey)),
);
const VAPID_PRIVATE =
  (await crypto.subtle.exportKey("jwk", vapidPair.privateKey)).d!;
const SUBJECT = "mailto:alerts@example.test";

Deno.test("the VAPID header is a JWT for the push service's origin, signed by the key", async () => {
  const keys = await vapidKeys(VAPID_PUBLIC, VAPID_PRIVATE, SUBJECT);
  const header = await vapidAuthorization(
    "https://fcm.googleapis.com/fcm/send/abc",
    keys,
    T0,
  );
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert(m, header);
  assertEquals(m[4], VAPID_PUBLIC);
  const claims = JSON.parse(new TextDecoder().decode(unb64u(m[2])));
  assertEquals(claims, {
    aud: "https://fcm.googleapis.com",
    exp: T0 / 1000 + 12 * 3600,
    sub: SUBJECT,
  });
  assert(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapidPair.publicKey,
      unb64u(m[3]),
      enc.encode(`${m[1]}.${m[2]}`),
    ),
    "signature verifies",
  );
});

// --- The handler ---------------------------------------------------------------------------

class MemoryStore implements Store {
  recorded: SubscriptionResult[][] = [];
  constructor(public subs: PendingSubscription[]) {}
  pending() {
    return Promise.resolve(this.subs);
  }
  record(results: SubscriptionResult[]): Promise<RecordSummary> {
    this.recorded.push(results);
    return Promise.resolve({
      recorded: results.filter((r) =>
        r.status === "sent"
      ).flatMap((r) => r.alerts.flatMap((a) => a.covered)).length,
      disabled: results.filter((r) =>
        r.status === "gone"
      ).length,
      failed: results.filter((r) => r.status === "failed").length,
    });
  }
}

interface Received {
  url: string;
  headers: Record<string, string>;
  payload: unknown;
}

/** A push service: answers `status(url)` and decrypts each body for its browser. */
function pushService(
  browsers: Browser[],
  status: (url: string) => number | Error = () => 201,
) {
  const received: Received[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const s = status(url);
    if (s instanceof Error) throw s;
    const b = browsers.find((x) => x.sub.endpoint === url)!;
    received.push({
      url,
      headers: init?.headers as Record<string, string>,
      payload: await decrypt(b, init?.body as Uint8Array),
    });
    return new Response(null, { status: s });
  };
  return { fetch, received };
}

const alert = (
  item: string,
  threshold: number,
  endsInMin: number,
  extra: Partial<PendingAlert> = {},
): PendingAlert => ({
  item_id: item,
  title: `Lot ${item}`,
  threshold,
  covered: [threshold],
  ends_at: new Date(T0 + endsInMin * 60_000).toISOString(),
  as_of: new Date(T0 - 10 * 60_000).toISOString(),
  ...extra,
});

function deps(store: Store, fetch: Deps["fetch"]): Deps {
  return {
    env: {
      secret: SECRET,
      vapidPublicKey: VAPID_PUBLIC,
      vapidPrivateKey: VAPID_PRIVATE,
      vapidSubject: SUBJECT,
    },
    store,
    fetch,
    now: () => new Date(T0),
  };
}

const post = (secret = SECRET) =>
  new Request("http://localhost/auction-alerts", {
    method: "POST",
    headers: { [SECRET_HEADER]: secret, "content-type": "application/json" },
    body: "{}",
  });

Deno.test("refuses other methods, a wrong secret and a missing configuration", async () => {
  const store = new MemoryStore([]);
  const svc = pushService([]);
  const d = deps(store, svc.fetch);
  assertEquals(
    (await handle(new Request("http://localhost/", { method: "GET" }), d))
      .status,
    405,
  );
  assertEquals((await handle(post("nope"), d)).status, 401);
  assertEquals(
    (await handle(post(), { ...d, env: { ...d.env, secret: "" } })).status,
    500,
  );
  assertEquals(
    (await handle(post(), { ...d, env: { ...d.env, vapidPrivateKey: "" } }))
      .status,
    500,
  );
  assertEquals(store.recorded.length, 0);
});

Deno.test("one lot: a tagged push the browser can read, then recorded with every covered threshold", async () => {
  const b = await browser("https://fcm.googleapis.com/fcm/send/one");
  const store = new MemoryStore([{
    id: "sub-1",
    ...b.sub,
    alerts: [alert("item-1", 600, 9, { covered: [600, 3600] })],
  }]);
  const svc = pushService([b]);
  const res = await handle(post(), deps(store, svc.fetch));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).sent, 1);
  assertEquals(svc.received.length, 1);
  const r = svc.received[0];
  assertEquals(r.payload, {
    title: "Lot item-1",
    body: "Ends within 10 minutes",
    url: "/#/auctions?item=item-1",
    tag: "lot:item-1",
  });
  assertEquals(r.headers["content-encoding"], "aes128gcm");
  assertEquals(r.headers.ttl, String(9 * 60));
  assertEquals(r.headers.topic, "lotitem-1");
  assert(r.headers.authorization.startsWith("vapid t="), "VAPID");
  assertEquals(store.recorded, [[{
    subscription_id: "sub-1",
    status: "sent",
    error: null,
    alerts: [{
      item_id: "item-1",
      covered: [600, 3600],
      ends_at: alert("item-1", 600, 9).ends_at,
    }],
  }]]);
});

Deno.test("lots due at one threshold coalesce; another threshold is its own push", async () => {
  const b = await browser(
    "https://updates.push.services.mozilla.com/wpush/v2/x",
  );
  const store = new MemoryStore([{
    id: "sub-1",
    ...b.sub,
    alerts: [
      alert("c", 3600, 50),
      alert("a", 3600, 40),
      alert("b", 3600, 45),
      alert("d", 3600, 55),
      alert("z", 600, 8),
    ],
  }]);
  const svc = pushService([b]);
  await handle(post(), deps(store, svc.fetch));
  assertEquals(svc.received.map((r) => r.payload), [
    {
      title: "Lot z",
      body: "Ends within 10 minutes",
      url: "/#/auctions?item=z",
      tag: "lot:z",
    },
    {
      title: "4 lots end within 1 hour",
      body: "Lot a, Lot b, Lot c and 1 more",
      url: "/#/auctions",
      tag: "lots:3600",
    },
  ]);
  assertEquals(store.recorded[0][0].alerts.map((a) => a.item_id), [
    "z",
    "a",
    "b",
    "c",
    "d",
  ]);
});

Deno.test("an end time read more than an hour ago carries as_of", () => {
  const stale = alert("s", 600, 9, {
    as_of: new Date(T0 - 2 * 3600_000).toISOString(),
  });
  assertEquals(payloadFor([stale], 600, T0).as_of, stale.as_of);
  assertEquals(payloadFor([alert("f", 600, 9)], 600, T0).as_of, undefined);
});

Deno.test("404 and 410 disable, other failures count, a timeout fails, and sent alerts still record", async () => {
  const gone = await browser("https://fcm.googleapis.com/fcm/send/gone");
  const busy = await browser("https://fcm.googleapis.com/fcm/send/busy");
  const down = await browser("https://fcm.googleapis.com/fcm/send/down");
  const half = await browser("https://fcm.googleapis.com/fcm/send/half");
  let halfCalls = 0;
  const svc = pushService([gone, busy, down, half], (url) => {
    if (url.endsWith("/gone")) return 410;
    if (url.endsWith("/busy")) return 503;
    if (url.endsWith("/down")) {
      return Object.assign(new Error("t"), { name: "TimeoutError" });
    }
    return ++halfCalls === 1 ? 201 : 429;
  });
  const store = new MemoryStore([
    { id: "g", ...gone.sub, alerts: [alert("1", 600, 9)] },
    { id: "b", ...busy.sub, alerts: [alert("2", 600, 9)] },
    { id: "d", ...down.sub, alerts: [alert("3", 600, 9)] },
    {
      id: "h",
      ...half.sub,
      alerts: [alert("4", 600, 9), alert("5", 3600, 50)],
    },
  ]);
  const res = await handle(post(), deps(store, svc.fetch));
  assertEquals(await res.json(), {
    subscriptions: 4,
    sent: 1,
    gone: 1,
    failed: 3,
    recorded: 1,
    disabled: 1,
  });
  assertEquals(
    store.recorded[0].map((r) => [r.subscription_id, r.status, r.error]),
    [
      ["g", "gone", "HTTP 410"],
      ["b", "failed", "HTTP 503"],
      ["d", "failed", "timeout"],
      ["h", "sent", null],
      ["h", "failed", "HTTP 429"],
    ],
  );
  assertEquals(store.recorded[0][3].alerts.map((a) => a.item_id), ["4"]);
});

Deno.test("posts only to a push service host, never follows a redirect, and drops any other endpoint", async () => {
  const good = await browser("https://fcm.googleapis.com/fcm/send/ok");
  // push_endpoint_ok's old host pattern let a backslash through; WHATWG URL reads it as a path separator.
  const bad = [
    "https://attacker.example\\.push.apple.com/x",
    "https://10.0.0.1\\.fcm.googleapis.com/",
    "https://fcm.googleapis.com:8443/x",
    "https://u:p@fcm.googleapis.com/x",
    "http://fcm.googleapis.com/x",
    "https://fcm.googleapis.com.evil.example/x",
  ];
  const evil = await Promise.all(bad.map((e) => browser(e)));
  const inits: RequestInit[] = [];
  const svc = pushService([good]);
  const fetch: Deps["fetch"] = (url, init) => {
    inits.push(init ?? {});
    return svc.fetch(url as string, init);
  };
  const store = new MemoryStore([
    { id: "ok", ...good.sub, alerts: [alert("1", 600, 9)] },
    ...evil.map((b, i) => ({
      id: `e${i}`,
      ...b.sub,
      alerts: [alert(`${i + 2}`, 600, 9)],
    })),
  ]);
  await handle(post(), deps(store, fetch));
  assertEquals(svc.received.map((r) => r.url), [good.sub.endpoint]);
  assertEquals(inits.map((i) => i.redirect), ["error"]);
  assertEquals(
    store.recorded[0].filter((r) => r.subscription_id !== "ok").map((r) =>
      r.status
    ),
    bad.map(() => "gone"),
  );
  assertEquals(
    pushEndpoint("https://wns2-by3p.notify.windows.com/w/?token=BQYAAA%3d%3d")
      ?.hostname,
    "wns2-by3p.notify.windows.com",
  );
  for (const e of bad) assertEquals(pushEndpoint(e), null, e);
});

Deno.test("nothing due: no push, an empty record", async () => {
  const store = new MemoryStore([]);
  const svc = pushService([]);
  const res = await handle(post(), deps(store, svc.fetch));
  assertEquals((await res.json()).subscriptions, 0);
  assertEquals(svc.received.length, 0);
  assertEquals(store.recorded, [[]]);
});

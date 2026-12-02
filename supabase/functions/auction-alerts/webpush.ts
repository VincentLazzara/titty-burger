// Web Push with WebCrypto only (WP-10.26): message encryption (RFC 8291, the aes128gcm content coding
// of RFC 8188) and VAPID (RFC 8292). No dependency: the edge runtime has WebCrypto, and the tests can
// check the RFC 8291 example and decrypt what they receive. Keys are base64url: the VAPID public key
// is the uncompressed P-256 point (65 bytes), the private key its 32-byte scalar, as web-push and
// the browsers' applicationServerKey use them.

export type Bytes = Uint8Array<ArrayBuffer>;

const enc = new TextEncoder();

export function bytes(n: number): Bytes {
  return new Uint8Array(new ArrayBuffer(n));
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = bytes(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function b64u(data: Uint8Array): string {
  let s = "";
  for (const b of data) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(text: string): Bytes {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = bytes(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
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

/** A P-256 public point (65 bytes) as a JWK with optional private scalar. */
function pointJwk(point: Uint8Array, d?: Uint8Array): JsonWebKey {
  if (point.length !== 65 || point[0] !== 4) {
    throw new WebPushError("a P-256 public key is 65 bytes, uncompressed");
  }
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: b64u(point.slice(1, 33)),
    y: b64u(point.slice(33, 65)),
    ext: true,
  };
  if (d) jwk.d = b64u(d);
  return jwk;
}

export class WebPushError extends Error {}

export interface EcdhKeys {
  publicKey: Bytes;
  privateKey: CryptoKey;
}

async function newEcdhKeys(): Promise<EcdhKeys> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  ) as CryptoKeyPair;
  return {
    publicKey: new Uint8Array(
      await crypto.subtle.exportKey("raw", pair.publicKey),
    ),
    privateKey: pair.privateKey,
  };
}

/** ECDH keys from a public point and private scalar (tests use the RFC 8291 example's). */
export async function ecdhKeys(
  publicKey: Uint8Array,
  privateKey: Uint8Array,
): Promise<EcdhKeys> {
  return {
    publicKey: concat(publicKey),
    privateKey: await crypto.subtle.importKey(
      "jwk",
      pointJwk(publicKey, privateKey),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    ),
  };
}

/** Record size written in the header; one record holds any alert payload. */
const RECORD_SIZE = 4096;

/**
 * Encrypts `plaintext` for a subscription (RFC 8291 §3.4): the body is the RFC 8188 header (salt,
 * record size, the sender's public key) and one record. `as` and `salt` are for tests.
 */
export async function encrypt(
  plaintext: Uint8Array,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
  options: { as?: EcdhKeys; salt?: Uint8Array } = {},
): Promise<Bytes> {
  if (plaintext.length + 1 + 16 > RECORD_SIZE - 86) {
    throw new WebPushError("payload too large");
  }
  const as = options.as ?? await newEcdhKeys();
  const salt = options.salt ?? crypto.getRandomValues(bytes(16));
  const ua = await crypto.subtle.importKey(
    "jwk",
    pointJwk(uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: ua },
      as.privateKey,
      256,
    ),
  );
  const keyInfo = concat(
    enc.encode("WebPush: info\0"),
    uaPublic,
    as.publicKey,
  );
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(keyInfo, Uint8Array.of(1)));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(
    prk,
    enc.encode("Content-Encoding: aes128gcm\0\x01"),
  )).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01")))
    .slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
    "encrypt",
  ]);
  // One record, so it is the last: the padding delimiter is 2.
  const record = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      concat(plaintext, Uint8Array.of(2)),
    ),
  );
  const header = bytes(16 + 4 + 1);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = as.publicKey.length;
  return concat(header, as.publicKey, record);
}

export interface VapidKeys {
  /** base64url of the 65-byte public point. */
  publicKey: string;
  signer: CryptoKey;
  subject: string;
}

export async function vapidKeys(
  publicKey: string,
  privateKey: string,
  subject: string,
): Promise<VapidKeys> {
  if (!/^(mailto:|https:)/.test(subject)) {
    throw new WebPushError("VAPID_SUBJECT is a mailto: or https: URL");
  }
  const signer = await crypto.subtle.importKey(
    "jwk",
    pointJwk(unb64u(publicKey), unb64u(privateKey)),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return { publicKey, signer, subject };
}

/** The push services the function posts to (push_endpoint_ok in 0029 keeps the same list). */
const PUSH_HOSTS =
  /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

/**
 * The endpoint as a URL when it is an https URL of a known push service on the default port, else
 * null. Checked again here although push_subscribe checked it: a stored row the database let
 * through must never make the function post anywhere else (SSRF). A backslash, a control character
 * or a space is refused before parsing, since WHATWG URL reads a backslash as a path separator.
 */
export function pushEndpoint(raw: string): URL | null {
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (c <= 0x20 || c === 0x7f || ch === "\\") return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" || url.port !== "" || url.username || url.password
  ) return null;
  return PUSH_HOSTS.test(url.hostname) ? url : null;
}

/** The Authorization header of RFC 8292 for the push service of `endpoint`. */
export async function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  nowMs: number,
): Promise<string> {
  const header = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1000) + 12 * 3600,
    sub: keys.subject,
  })));
  const signed = `${header}.${claims}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      keys.signer,
      enc.encode(signed),
    ),
  );
  return `vapid t=${signed}.${b64u(sig)}, k=${keys.publicKey}`;
}

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The POST that delivers `payload` (RFC 8030): encrypted body, VAPID, TTL and urgency. */
export async function pushRequest(
  sub: Subscription,
  payload: unknown,
  keys: VapidKeys,
  { nowMs, ttl, topic }: { nowMs: number; ttl: number; topic?: string },
): Promise<{ url: string; init: RequestInit }> {
  const body = await encrypt(
    enc.encode(JSON.stringify(payload)),
    unb64u(sub.p256dh),
    unb64u(sub.auth),
  );
  const headers: Record<string, string> = {
    authorization: await vapidAuthorization(sub.endpoint, keys, nowMs),
    "content-encoding": "aes128gcm",
    "content-type": "application/octet-stream",
    ttl: String(Math.max(0, Math.round(ttl))),
    urgency: "high",
  };
  if (topic) headers.topic = topic;
  return { url: sub.endpoint, init: { method: "POST", headers, body } };
}

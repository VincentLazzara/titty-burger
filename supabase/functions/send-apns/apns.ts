// APNs provider token, request building and response classification (docs/dev-plan/04).

export type Channel = "apns_alert" | "apns_wake";
export type ApnsEnv = "development" | "production";

/** A queued delivery joined with its device, reminder and item. */
export interface Delivery {
  id: string;
  user_id: string;
  reminder_id: string;
  occurrence_rev: number;
  device_id: string;
  channel: Channel;
  apns_token: string | null;
  apns_env: ApnsEnv | null;
  apns_topic: string | null;
  device_deleted: boolean;
  reminder_deleted: boolean;
  fire_at: string | null;
  kind: "relative" | "absolute" | null;
  lead_seconds: number | null;
  anchor: "ends_at" | "starts_at" | null;
  item_title: string | null;
}

export const APNS_HOSTS: Record<ApnsEnv, string> = {
  development: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};

/** A delivery is useful until fire_at + 10 min. */
export const WINDOW_MS = 10 * 60_000;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/, "");
const b64urlJson = (v: unknown) =>
  b64url(new TextEncoder().encode(JSON.stringify(v)));

/** Imports the .p8 key (PKCS#8 PEM). Accepts literal "\n" sequences from secret stores. */
export function importApnsKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/\\n/g, "\n").replace(
    /-----(BEGIN|END) PRIVATE KEY-----/g,
    "",
  )
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    [
      "sign",
    ],
  );
}

/** ES256 provider token. WebCrypto returns the raw r||s signature that JWS uses. */
export async function signProviderToken(
  key: CryptoKey,
  keyId: string,
  teamId: string,
  issuedAtSeconds: number,
): Promise<string> {
  const input = `${b64urlJson({ alg: "ES256", kid: keyId })}.${
    b64urlJson({ iss: teamId, iat: issuedAtSeconds })
  }`;
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** The iat claim of a provider token, in seconds; 0 when unreadable. */
export function tokenIssuedAt(jwt: string): number {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return Number(JSON.parse(atob(part)).iat) || 0;
  } catch {
    return 0;
  }
}

// Visible text. WP-3.4 owns the final wording and the Localizable.xcstrings keys.
function alertText(d: Delivery, now: Date): Record<string, unknown> {
  const alert: Record<string, unknown> = {};
  if (d.item_title) alert.title = d.item_title.slice(0, 200);
  else alert["title-loc-key"] = "reminder_push_untitled";
  if (d.kind === "relative" && d.lead_seconds !== null && d.fire_at) {
    const anchorMs = Date.parse(d.fire_at) + d.lead_seconds * 1000;
    const minutes = Math.max(
      0,
      Math.round((anchorMs - now.getTime()) / 60_000),
    );
    alert["loc-key"] = d.anchor === "starts_at"
      ? "reminder_push_starts_in"
      : "reminder_push_ends_in";
    alert["loc-args"] = [String(minutes)];
  } else {
    alert["loc-key"] = "reminder_push_due";
  }
  return alert;
}

export interface ApnsRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Headers per channel from docs/dev-plan/04. Expects a token, env, topic and fire_at. */
export function buildRequest(
  d: Delivery,
  jwt: string,
  now: Date,
  hosts: Record<ApnsEnv, string> = APNS_HOSTS,
): ApnsRequest {
  const expiration = String(
    Math.floor((Date.parse(d.fire_at!) + WINDOW_MS) / 1000),
  );
  const data = {
    reminder_id: d.reminder_id,
    occurrence_rev: d.occurrence_rev,
    user_id: d.user_id,
  };
  const headers: Record<string, string> = {
    authorization: `bearer ${jwt}`,
    "apns-topic": d.apns_topic!,
    "apns-expiration": expiration,
    "content-type": "application/json",
  };
  let payload: Record<string, unknown>;
  if (d.channel === "apns_alert") {
    headers["apns-push-type"] = "alert";
    headers["apns-priority"] = "10";
    headers["apns-collapse-id"] = `reminder:${d.reminder_id}`;
    payload = { aps: { alert: alertText(d, now), sound: "default" }, ...data };
  } else {
    headers["apns-push-type"] = "background";
    headers["apns-priority"] = "5";
    payload = { aps: { "content-available": 1 }, ...data };
  }
  return {
    url: `${hosts[d.apns_env!]}/3/device/${d.apns_token}`,
    headers,
    body: JSON.stringify(payload),
  };
}

export type Outcome =
  | { kind: "accepted" }
  | { kind: "terminal"; error: string; clearToken: boolean }
  | { kind: "retryable"; error: string }
  | { kind: "provider_token"; error: string };

const RETRYABLE_REASONS = new Set([
  "IdleTimeout",
  "TooManyProviderTokenUpdates",
]);
const PROVIDER_TOKEN_REASONS = new Set([
  "ExpiredProviderToken",
  "InvalidProviderToken",
]);

export function classify(status: number, reason: string | null): Outcome {
  if (status === 200) return { kind: "accepted" };
  const error = `${status} ${reason ?? ""}`.trim();
  if (status === 410 || (status === 400 && reason === "BadDeviceToken")) {
    return { kind: "terminal", error, clearToken: true };
  }
  if (status === 403 && reason && PROVIDER_TOKEN_REASONS.has(reason)) {
    return { kind: "provider_token", error };
  }
  if (
    status === 429 || status >= 500 || (reason && RETRYABLE_REASONS.has(reason))
  ) {
    return { kind: "retryable", error };
  }
  return { kind: "terminal", error, clearToken: false };
}

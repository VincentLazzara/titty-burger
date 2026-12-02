// auction-alerts (WP-10.26, R-38 to R-40, docs/dev-plan/07 §5): called every minute by pg_cron
// through pg_net (app_private.auction_alerts_dispatch) with the shared secret. Reads the due alerts
// of every live push subscription, sends one Web Push per (subscription, threshold): one lot names
// the lot, several coalesce ("3 lots end within 1 hour"). Records what was sent, so each alert goes
// once per (lot, threshold, end time); 404 and 410 from the push service disable the subscription,
// other failures count up and disable it at 5 (in auction_alerts_record).
//
// The words mirror web/src/messages/en.json (alerts.*): the server has no message catalog. When the
// end time was read more than an hour ago the payload carries `as_of`, and the service worker adds
// "as of 4:05 PM" in the browser's own time zone (never stale as fresh). Nothing secret is logged:
// no keys, no endpoints (a push endpoint is a capability URL), no payloads.

import {
  pushEndpoint,
  pushRequest,
  type VapidKeys,
  vapidKeys,
} from "./webpush.ts";
import type {
  PendingAlert,
  PendingSubscription,
  Store,
  SubscriptionResult,
} from "./store.ts";

export const SECRET_HEADER = "x-auction-alerts-secret";
/** An end time read longer ago than this is shown with "as of". */
export const STALE_MS = 3600_000;
const PUSH_TIMEOUT_MS = 10_000;
const TITLE_MAX = 200;

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface Env {
  secret: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

export interface Deps {
  env: Env;
  store: Store;
  fetch: FetchFn;
  now: () => Date;
  pushTimeoutMs?: number;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  /** When the end time was read, only when that is more than an hour ago (ISO). */
  as_of?: string;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

async function secretMatches(
  given: string,
  expected: string,
): Promise<boolean> {
  const digest = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const WITHIN: Record<number, string> = {
  86400: "24 hours",
  3600: "1 hour",
  600: "10 minutes",
};
const within = (threshold: number) => WITHIN[threshold] ?? "10 minutes";

const titleOf = (a: PendingAlert) =>
  (a.title ?? "").trim().slice(0, TITLE_MAX) || "Untitled";

function staleAsOf(a: PendingAlert, nowMs: number): string | undefined {
  const at = a.as_of ? Date.parse(a.as_of) : NaN;
  return Number.isFinite(at) && nowMs - at > STALE_MS ? a.as_of! : undefined;
}

/** The notification for alerts of one threshold (07 §5 "Push payload"). */
export function payloadFor(
  alerts: PendingAlert[],
  threshold: number,
  nowMs: number,
): PushPayload {
  if (alerts.length === 1) {
    const a = alerts[0];
    const asOf = staleAsOf(a, nowMs);
    return {
      title: titleOf(a),
      body: `Ends within ${within(threshold)}`,
      url: `/#/auctions?item=${encodeURIComponent(a.item_id)}`,
      tag: `lot:${a.item_id}`,
      ...(asOf ? { as_of: asOf } : {}),
    };
  }
  const titles = alerts.slice(0, 3).map(titleOf).join(", ");
  const more = alerts.length - Math.min(3, alerts.length);
  return {
    title: `${alerts.length} lots end within ${within(threshold)}`,
    body: more ? `${titles} and ${more} more` : titles,
    url: "/#/auctions",
    tag: `lots:${threshold}`,
  };
}

/** One notice per threshold, smallest first; its lots by end time. */
export function groupByThreshold(
  alerts: PendingAlert[],
): [number, PendingAlert[]][] {
  const by = new Map<number, PendingAlert[]>();
  for (const a of alerts) {
    by.set(a.threshold, [...(by.get(a.threshold) ?? []), a]);
  }
  return [...by]
    .sort((a, b) => a[0] - b[0])
    .map(([t, list]) => [
      t,
      [...list].sort((x, y) => Date.parse(x.ends_at) - Date.parse(y.ends_at)),
    ]);
}

/** RFC 8030 Topic: at most 32 base64url characters; a newer push with it replaces a queued one. */
function topicOf(payload: PushPayload): string {
  return payload.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
}

type Outcome = { kind: "ok" } | { kind: "gone" | "failed"; error: string };

async function send(
  sub: PendingSubscription,
  payload: PushPayload,
  ttlSeconds: number,
  keys: VapidKeys,
  deps: Deps,
): Promise<Outcome> {
  // Not a push service (push_endpoint_ok missed it): never post there, and stop trying.
  const endpoint = pushEndpoint(sub.endpoint);
  if (!endpoint) return { kind: "gone", error: "endpoint refused" };
  let req;
  try {
    req = await pushRequest(sub, payload, keys, {
      nowMs: deps.now().getTime(),
      ttl: ttlSeconds,
      topic: topicOf(payload),
    });
  } catch (e) {
    // A malformed key of this subscription: nothing will ever reach it.
    return { kind: "failed", error: `encrypt: ${(e as Error).name}` };
  }
  try {
    const res = await deps.fetch(endpoint.href, {
      ...req.init,
      // A push service answers; it never sends us on. A redirect could point anywhere.
      redirect: "error",
      signal: AbortSignal.timeout(deps.pushTimeoutMs ?? PUSH_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (res.ok) return { kind: "ok" };
    if (res.status === 404 || res.status === 410) {
      return { kind: "gone", error: `HTTP ${res.status}` };
    }
    return { kind: "failed", error: `HTTP ${res.status}` };
  } catch (e) {
    const name = (e as Error).name;
    return {
      kind: "failed",
      error: name === "TimeoutError" ? "timeout" : `network: ${name}`,
    };
  }
}

const recordOf = (a: PendingAlert) => ({
  item_id: a.item_id,
  covered: a.covered?.length ? a.covered : [a.threshold],
  ends_at: a.ends_at,
});

/** Sends every notice of one subscription; stops at the first failure. */
async function deliver(
  sub: PendingSubscription,
  keys: VapidKeys,
  deps: Deps,
): Promise<SubscriptionResult[]> {
  const nowMs = deps.now().getTime();
  const sent: PendingAlert[] = [];
  const out: SubscriptionResult[] = [];
  for (const [threshold, alerts] of groupByThreshold(sub.alerts ?? [])) {
    const lastEnd = Math.max(...alerts.map((a) => Date.parse(a.ends_at)));
    const ttl = Math.max(60, Math.round((lastEnd - nowMs) / 1000));
    const outcome = await send(
      sub,
      payloadFor(alerts, threshold, nowMs),
      ttl,
      keys,
      deps,
    );
    if (outcome.kind === "ok") {
      sent.push(...alerts);
      continue;
    }
    out.push({
      subscription_id: sub.id,
      status: outcome.kind,
      error: outcome.error,
      alerts: [],
    });
    break;
  }
  if (sent.length > 0) {
    // Recorded first, so a later failure in the same run still counts.
    out.unshift({
      subscription_id: sub.id,
      status: "sent",
      error: null,
      alerts: sent.map(recordOf),
    });
  }
  return out;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") {
    return json(405, { error: "method_not_allowed" });
  }
  const { env } = deps;
  if (!env.secret) return json(500, { error: "not_configured" });
  if (
    !(await secretMatches(req.headers.get(SECRET_HEADER) ?? "", env.secret))
  ) {
    return json(401, { error: "unauthorized" });
  }
  if (!env.vapidPublicKey || !env.vapidPrivateKey || !env.vapidSubject) {
    return json(500, { error: "not_configured" });
  }
  let keys: VapidKeys;
  try {
    keys = await vapidKeys(
      env.vapidPublicKey,
      env.vapidPrivateKey,
      env.vapidSubject,
    );
  } catch {
    return json(500, { error: "bad_vapid_keys" });
  }
  await req.body?.cancel();

  const subs = await deps.store.pending();
  const results: SubscriptionResult[] = [];
  for (const sub of subs) results.push(...await deliver(sub, keys, deps));
  const summary = await deps.store.record(results);
  const count = (s: SubscriptionResult["status"]) =>
    results.filter((r) => r.status === s).length;
  const body = {
    subscriptions: subs.length,
    sent: count("sent"),
    gone: count("gone"),
    failed: count("failed"),
    recorded: summary.recorded,
    disabled: summary.disabled,
  };
  console.log("auction-alerts", JSON.stringify(body));
  return json(200, body);
}

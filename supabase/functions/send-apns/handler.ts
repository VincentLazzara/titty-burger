// send-apns: called by the reminder dispatcher through pg_net with a batch of delivery ids.
// Sends each queued push and records accepted, failed, queued (retry) or expired.

import {
  APNS_HOSTS,
  type ApnsEnv,
  buildRequest,
  classify,
  type Delivery,
  importApnsKey,
  type Outcome,
  signProviderToken,
  tokenIssuedAt,
  WINDOW_MS,
} from "./apns.ts";
import type { DeliveryResult, Store } from "./store.ts";

export const SECRET_HEADER = "x-send-apns-secret";
export const MAX_BATCH = 500;
/** Reuse limit for a provider token. APNs accepts a token for 60 min. */
export const JWT_REUSE_SECONDS = 50 * 60;
/** APNs rejects provider tokens refreshed more often than this. */
export const JWT_MIN_REFRESH_SECONDS = 20 * 60;
const PUSH_TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface Env {
  secret: string;
  keyId: string;
  teamId: string;
  privateKey: string;
}

export interface Deps {
  env: Env;
  store: Store;
  fetch: FetchFn;
  now: () => Date;
  hosts?: Record<ApnsEnv, string>;
  concurrency?: number;
  pushTimeoutMs?: number;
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

/** One provider token per invocation, shared through apns_jwt_cache. */
class ProviderTokens {
  private current?: Promise<string>;
  private refreshed?: Promise<string | null>;
  private key?: Promise<CryptoKey>;

  constructor(private readonly deps: Deps) {}

  get(): Promise<string> {
    this.current ??= (async () => {
      const cached = await this.deps.store.getJwt(this.deps.env.keyId);
      const age = cached
        ? this.nowSeconds() - Date.parse(cached.issued_at) / 1000
        : Infinity;
      return cached && age < JWT_REUSE_SECONDS
        ? cached.jwt
        : this.mint(JWT_REUSE_SECONDS);
    })();
    return this.current;
  }

  /** After APNs rejected `used`: a new token if `used` is old enough to replace, else null. */
  refresh(used: string): Promise<string | null> {
    this.refreshed ??= (async () => {
      if (this.nowSeconds() - tokenIssuedAt(used) < JWT_MIN_REFRESH_SECONDS) {
        return null;
      }
      const fresh = await this.mint(JWT_MIN_REFRESH_SECONDS);
      return fresh === used ? null : fresh;
    })();
    return this.refreshed;
  }

  private nowSeconds(): number {
    return Math.floor(this.deps.now().getTime() / 1000);
  }

  private async mint(replaceOlderThanSeconds: number): Promise<string> {
    const { env, store } = this.deps;
    this.key ??= importApnsKey(env.privateKey);
    const iat = this.nowSeconds();
    const jwt = await signProviderToken(
      await this.key,
      env.keyId,
      env.teamId,
      iat,
    );
    const issuedAt = new Date(iat * 1000).toISOString();
    // Another instance may have stored a token first; use whatever the cache holds.
    const stored = await store.putJwt(
      env.keyId,
      { jwt, issued_at: issuedAt },
      replaceOlderThanSeconds,
    );
    return stored.jwt;
  }
}

async function send(d: Delivery, jwt: string, deps: Deps): Promise<Outcome> {
  const req = buildRequest(d, jwt, deps.now(), deps.hosts ?? APNS_HOSTS);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    deps.pushTimeoutMs ?? PUSH_TIMEOUT_MS,
  );
  try {
    const res = await deps.fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      signal: controller.signal,
    });
    const text = await res.text();
    let reason: string | null = null;
    if (res.status !== 200) {
      try {
        reason = JSON.parse(text).reason ?? null;
      } catch {
        reason = null;
      }
    }
    return classify(res.status, reason);
  } catch (e) {
    const error = controller.signal.aborted
      ? "timeout"
      : `network: ${(e as Error).message}`;
    return { kind: "retryable", error };
  } finally {
    clearTimeout(timer);
  }
}

async function deliver(
  d: Delivery,
  tokens: ProviderTokens,
  deps: Deps,
): Promise<DeliveryResult> {
  const base = {
    delivery_id: d.id,
    device_id: d.device_id,
    apns_token: d.apns_token,
    clear_token: false,
    error: null,
  };
  const now = deps.now().getTime();
  if (d.reminder_deleted) {
    return { ...base, state: "failed", error: "reminder_deleted" };
  }
  if (!d.apns_token || d.device_deleted) {
    return { ...base, state: "skipped_no_token" };
  }
  if (!d.apns_env || !d.apns_topic) {
    return { ...base, state: "failed", error: "device_not_registered" };
  }
  const windowEnd = d.fire_at ? Date.parse(d.fire_at) + WINDOW_MS : -Infinity;
  if (now >= windowEnd) {
    return { ...base, state: "expired", error: "window_passed" };
  }

  const jwt = await tokens.get();
  let outcome = await send(d, jwt, deps);
  if (outcome.kind === "provider_token") {
    const fresh = await tokens.refresh(jwt);
    if (fresh) outcome = await send(d, fresh, deps);
  }
  switch (outcome.kind) {
    case "accepted":
      return { ...base, state: "accepted" };
    case "retryable":
      // The dispatcher sends queued rows again on its next run while the window lasts.
      return {
        ...base,
        state: deps.now().getTime() >= windowEnd ? "expired" : "queued",
        error: outcome.error,
      };
    case "provider_token":
      return { ...base, state: "failed", error: outcome.error };
    case "terminal":
      return {
        ...base,
        state: "failed",
        error: outcome.error,
        clear_token: outcome.clearToken,
      };
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (t: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!deps.env.secret) return json(500, { error: "not_configured" });
  if (
    !(await secretMatches(
      req.headers.get(SECRET_HEADER) ?? "",
      deps.env.secret,
    ))
  ) {
    return json(401, { error: "unauthorized" });
  }

  let ids: unknown;
  try {
    ids = (await req.json() as { delivery_ids?: unknown }).delivery_ids;
  } catch {
    return json(400, { error: "invalid_body" });
  }
  if (
    !Array.isArray(ids) || ids.length > MAX_BATCH ||
    !ids.every((id) => typeof id === "string" && UUID.test(id))
  ) {
    return json(400, { error: "invalid_delivery_ids" });
  }
  const unique = [...new Set(ids.map((id: string) => id.toLowerCase()))];
  if (unique.length === 0) return json(200, { results: [], ignored: [] });

  const deliveries = await deps.store.loadDeliveries(unique);
  const tokens = new ProviderTokens(deps);
  const results = await mapLimit(
    deliveries,
    deps.concurrency ?? 8,
    (d) => deliver(d, tokens, deps),
  );
  await deps.store.recordResults(results);
  const loaded = new Set(deliveries.map((d) => d.id));
  return json(200, {
    results,
    ignored: unique.filter((id) => !loaded.has(id)),
  });
}

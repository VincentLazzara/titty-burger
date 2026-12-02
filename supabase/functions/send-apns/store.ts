// Database access for send-apns. Reads use PostgREST with the service role. Writes go through
// service_role RPCs that call app_private.apply_change; see the WP-0.10 open item in
// docs/dev-plan/21-decisions-and-risks.md for their contract.

import type { ApnsEnv, Channel, Delivery } from "./apns.ts";

export interface CachedJwt {
  jwt: string;
  issued_at: string;
}

export type ResultState =
  | "accepted"
  | "failed"
  | "queued"
  | "expired"
  | "skipped_no_token";

export interface DeliveryResult {
  delivery_id: string;
  device_id: string;
  state: ResultState;
  error: string | null;
  /** Clear the device token, but only while it still equals apns_token. */
  clear_token: boolean;
  apns_token: string | null;
}

export interface Store {
  /** Queued apns_alert and apns_wake deliveries among ids. Other ids are left out. */
  loadDeliveries(ids: string[]): Promise<Delivery[]>;
  getJwt(id: string): Promise<CachedJwt | null>;
  /** Stores jwt unless the cached row is younger than replaceOlderThanSeconds; returns the cached row. */
  putJwt(
    id: string,
    jwt: CachedJwt,
    replaceOlderThanSeconds: number,
  ): Promise<CachedJwt>;
  recordResults(results: DeliveryResult[]): Promise<void>;
}

export class StoreError extends Error {}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

interface Row {
  id: string;
  user_id: string;
  reminder_id: string;
  occurrence_rev: number;
  device_id: string;
  channel: Channel;
  device: {
    apns_token: string | null;
    apns_env: ApnsEnv | null;
    apns_topic: string | null;
    deleted_at: string | null;
  } | null;
  reminder: {
    fire_at: string | null;
    kind: "relative" | "absolute";
    lead_seconds: number | null;
    anchor: "ends_at" | "starts_at" | null;
    deleted_at: string | null;
    item: { title: string | null } | null;
  } | null;
}

const SELECT = [
  "id,user_id,reminder_id,occurrence_rev,device_id,channel",
  "device:devices(apns_token,apns_env,apns_topic,deleted_at)",
  "reminder:reminders(fire_at,kind,lead_seconds,anchor,deleted_at,item:items(title))",
].join(",");
const READ_CHUNK = 100;

export class PostgrestStore implements Store {
  constructor(
    private readonly url: string,
    private readonly serviceKey: string,
    private readonly fetch: FetchFn = globalThis.fetch,
  ) {}

  private headers(): Record<string, string> {
    return {
      apikey: this.serviceKey,
      authorization: `Bearer ${this.serviceKey}`,
      "content-type": "application/json",
    };
  }

  private async rpc<T>(name: string, p: unknown): Promise<T> {
    const res = await this.fetch(`${this.url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ p }),
    });
    const text = await res.text();
    if (!res.ok) {
      const missing = res.status === 404 && text.includes("PGRST202");
      throw new StoreError(
        `${name}: HTTP ${res.status} ${text}${
          missing ? " (RPC not deployed yet)" : ""
        }`,
      );
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  async loadDeliveries(ids: string[]): Promise<Delivery[]> {
    const out: Delivery[] = [];
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const query = new URLSearchParams({
        select: SELECT,
        id: `in.(${ids.slice(i, i + READ_CHUNK).join(",")})`,
        state: "eq.queued",
        channel: "in.(apns_alert,apns_wake)",
      });
      const res = await this.fetch(
        `${this.url}/rest/v1/reminder_deliveries?${query}`,
        {
          headers: this.headers(),
        },
      );
      if (!res.ok) {
        throw new StoreError(
          `reminder_deliveries: HTTP ${res.status} ${await res.text()}`,
        );
      }
      for (const r of await res.json() as Row[]) {
        out.push({
          id: r.id,
          user_id: r.user_id,
          reminder_id: r.reminder_id,
          occurrence_rev: r.occurrence_rev,
          device_id: r.device_id,
          channel: r.channel,
          apns_token: r.device?.apns_token ?? null,
          apns_env: r.device?.apns_env ?? null,
          apns_topic: r.device?.apns_topic ?? null,
          device_deleted: !r.device || r.device.deleted_at !== null,
          reminder_deleted: !r.reminder || r.reminder.deleted_at !== null,
          fire_at: r.reminder?.fire_at ?? null,
          kind: r.reminder?.kind ?? null,
          lead_seconds: r.reminder?.lead_seconds ?? null,
          anchor: r.reminder?.anchor ?? null,
          item_title: r.reminder?.item?.title ?? null,
        });
      }
    }
    return out;
  }

  async getJwt(id: string): Promise<CachedJwt | null> {
    const row = await this.rpc<Partial<CachedJwt> | null>("apns_jwt_get", {
      id,
    });
    return row?.jwt && row.issued_at
      ? { jwt: row.jwt, issued_at: row.issued_at }
      : null;
  }

  async putJwt(
    id: string,
    jwt: CachedJwt,
    replaceOlderThanSeconds: number,
  ): Promise<CachedJwt> {
    const row = await this.rpc<CachedJwt>("apns_jwt_put", {
      id,
      ...jwt,
      replace_older_than_seconds: replaceOlderThanSeconds,
    });
    if (!row?.jwt) throw new StoreError("apns_jwt_put: no row returned");
    return row;
  }

  async recordResults(results: DeliveryResult[]): Promise<void> {
    if (results.length > 0) await this.rpc("apns_record_results", { results });
  }
}

// Database access for auction-alerts: two service_role RPCs of migration 0029. auction_alerts_pending
// returns the due alerts of every live push subscription (scope applied); auction_alerts_record
// records what was sent and disables subscriptions the push service no longer knows.

/** A due alert of one lot. threshold and covered are seconds before the end. */
export interface PendingAlert {
  item_id: string;
  title: string | null;
  threshold: number;
  covered: number[];
  ends_at: string;
  as_of: string | null;
}

export interface PendingSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  alerts: PendingAlert[];
}

export interface RecordAlert {
  item_id: string;
  covered: number[];
  ends_at: string;
}

export interface SubscriptionResult {
  subscription_id: string;
  status: "sent" | "gone" | "failed";
  error: string | null;
  alerts: RecordAlert[];
}

export interface RecordSummary {
  recorded: number;
  disabled: number;
  failed: number;
}

export interface Store {
  pending(): Promise<PendingSubscription[]>;
  record(results: SubscriptionResult[]): Promise<RecordSummary>;
}

export class StoreError extends Error {}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class PostgrestStore implements Store {
  constructor(
    private readonly url: string,
    private readonly serviceKey: string,
    private readonly fetch: FetchFn = globalThis.fetch,
  ) {}

  private async rpc<T>(name: string, p: unknown): Promise<T> {
    const res = await this.fetch(`${this.url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: this.serviceKey,
        authorization: `Bearer ${this.serviceKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ p }),
    });
    const text = await res.text();
    if (!res.ok) {
      // The body is PostgREST's error (code and message); it never holds a key or an endpoint.
      const missing = res.status === 404 && text.includes("PGRST202");
      throw new StoreError(
        `${name}: HTTP ${res.status}${
          missing ? " (RPC not deployed yet)" : ""
        }`,
      );
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  async pending(): Promise<PendingSubscription[]> {
    const out = await this.rpc<{ subscriptions?: PendingSubscription[] }>(
      "auction_alerts_pending",
      {},
    );
    return Array.isArray(out?.subscriptions) ? out.subscriptions : [];
  }

  async record(results: SubscriptionResult[]): Promise<RecordSummary> {
    if (results.length === 0) return { recorded: 0, disabled: 0, failed: 0 };
    return await this.rpc<RecordSummary>("auction_alerts_record", { results });
  }
}

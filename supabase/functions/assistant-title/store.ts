// Database and Storage access for assistant-title, with the service role (ADR-0019: the function is
// started by pg_cron, not by a user, so there is no user JWT). Every write goes through the
// worker RPCs of migration 0033, which take the user from the job row and use apply_change.

import type { NoteCollection } from "./prompt.ts";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface TitleImage {
  asset_id: string;
  role: string;
  bucket: string;
  path: string;
  mime: string;
  bytes: number;
}

/** What job_claim hands over for a title job (job_inputs, 0033). */
export interface TitleJob {
  job_id: string;
  claim_token: string;
  user_id: string;
  item_id: string;
  input_key: string;
  attempts: number;
  inputs: {
    item?: {
      type?: string;
      title?: string;
      source_title?: string;
      source_url?: string;
      source_domain?: string;
      source_site_name?: string;
      source_description?: string;
      note?: string;
      note_length?: number;
      /** Pinterest (0042, I3): the board a "Pin on <board>" title or page title named. */
      board?: string;
    };
    product?: Record<string, string>;
    /** Notes (0036): the user's tags and collections. */
    tags?: string[];
    collections?: NoteCollection[];
    /** Notes (0042, I5): the collections the note is already in. */
    member_of?: string[];
    image?: TitleImage;
    /** The parts of the answer the user's switches ask for (0038); a missing one is wanted. */
    want?: Want;
    /** The error the job's previous attempt failed with (0042), on a second or later attempt. */
    previous_error?: string;
  };
}

/** The user's AI switches for this item (user_settings.ai_features, 0038). */
export interface Want {
  title?: boolean;
  tags?: boolean;
  collection?: boolean;
  formatted?: boolean;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

/** What ai_title_log records beside the tokens and cost (assistant_calls, 0042). */
export interface CallMeta {
  latency_ms?: number;
  /** The host that served the call (OpenRouter's provider), when known. */
  provider?: string | null;
  prompt_version?: string;
  /** Whether the picture reached the model (a failed download or a 400 drops it). */
  picture_sent?: boolean;
  /** Why an answer was not used (model_output_invalid's reason, H16). */
  reason?: string;
}

export interface Completion {
  title: string;
  facts: Record<string, unknown> | null;
  /** Notes only: tags ai_title_complete writes on the item (0036). */
  tags?: string[];
  basis: string | null;
  model: string;
  usage: Usage;
  meta?: CallMeta;
}

export interface Failure {
  error: string;
  retryable: boolean;
  model?: string;
  usage?: Usage;
  meta?: CallMeta;
}

export interface Store {
  claim(max: number, vtSeconds: number): Promise<TitleJob[]>;
  complete(job: TitleJob, done: Completion): Promise<string>;
  fail(job: TitleJob, failure: Failure): Promise<string>;
  /** The object's bytes, or null when it is missing, too large or unreadable. */
  download(image: TitleImage, maxBytes: number): Promise<Uint8Array | null>;
}

export class StoreError extends Error {}

export class SupabaseStore implements Store {
  constructor(
    private readonly url: string,
    private readonly serviceKey: string,
    private readonly fetch: FetchFn = globalThis.fetch,
  ) {}

  private headers(): Record<string, string> {
    return {
      apikey: this.serviceKey,
      authorization: `Bearer ${this.serviceKey}`,
    };
  }

  private async rpc<T>(name: string, p: unknown): Promise<T> {
    const res = await this.fetch(`${this.url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify({ p }),
    });
    const text = await res.text();
    if (!res.ok) {
      // PostgREST's error body names the RPC and the problem, never a key.
      throw new StoreError(`${name}: HTTP ${res.status}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  async claim(max: number, vtSeconds: number): Promise<TitleJob[]> {
    const out = await this.rpc<{ jobs?: TitleJob[] }>("job_claim", {
      queue: "title",
      max,
      vt_seconds: vtSeconds,
    });
    return Array.isArray(out?.jobs) ? out.jobs : [];
  }

  async complete(job: TitleJob, done: Completion): Promise<string> {
    const out = await this.rpc<{ status?: string }>("ai_title_complete", {
      job_id: job.job_id,
      claim_token: job.claim_token,
      input_key: job.input_key,
      ...done,
    });
    return out?.status ?? "unknown";
  }

  async fail(job: TitleJob, failure: Failure): Promise<string> {
    const out = await this.rpc<{ status?: string }>("ai_title_fail", {
      job_id: job.job_id,
      claim_token: job.claim_token,
      ...failure,
    });
    return out?.status ?? "unknown";
  }

  async download(
    image: TitleImage,
    maxBytes: number,
  ): Promise<Uint8Array | null> {
    if (image.bytes > maxBytes) return null;
    const path = image.path.split("/").map(encodeURIComponent).join("/");
    const res = await this.fetch(
      `${this.url}/storage/v1/object/authenticated/${
        encodeURIComponent(image.bucket)
      }/${path}`,
      { headers: this.headers() },
    );
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

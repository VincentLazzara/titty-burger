// Database and Storage access for reader, with the service role: the function is started by
// pg_cron, not by a user, so there is no user JWT. It uses the worker's job protocol (migration
// 0010, docs/dev-plan/03 "Claim and completion"): job_claim on queue archive, job_complete with the
// outputs, job_fail; the server takes the user from the job row and writes through apply_change.
// Objects go to derived/{user_id}/{sha256}, as the worker's Storage.upload_derived puts them.

import { type FetchFn, sha256Hex } from "../fetch-url/handler.ts";

export interface JobAsset {
  asset_id: string;
  role: string;
  bucket: string;
  path: string;
  mime: string;
  bytes: number;
  sha256: string;
}

/** What job_claim hands over for an archive job (job_inputs, 0010). */
export interface ArchiveJob {
  job_id: string;
  claim_token: string;
  kind: string;
  user_id: string;
  item_id: string;
  input_key: string;
  attempts: number;
  inputs: {
    /** The newest snapshot asset (input_key 'asset:<id>'), when the extension saved one. */
    assets?: JobAsset[];
    source_url?: string;
  };
}

/** A job_complete output: {entity, id, fields}. */
export interface Output {
  entity: string;
  id?: string;
  fields: Record<string, unknown>;
}

export interface Failure {
  /** Shown to the user (reading_content.error for an unsupported outcome). */
  error: string;
  retryable: boolean;
  outcome?: "unsupported";
}

export interface Completed {
  status: string;
  /** job_complete's error for an invalid output: {index, field, detail, ...}. */
  error?: Record<string, unknown>;
}

export interface Stored {
  path: string;
  sha256: string;
  bytes: number;
}

export interface Store {
  claim(max: number, vtSeconds: number): Promise<ArchiveJob[]>;
  complete(job: ArchiveJob, outputs: Output[]): Promise<Completed>;
  fail(job: ArchiveJob, failure: Failure): Promise<string>;
  /**
   * An object's bytes. Throws ObjectTooLarge past `maxBytes` (read no further) and StoreError when
   * it cannot be read.
   */
  download(bucket: string, path: string, maxBytes: number): Promise<Uint8Array>;
  /** Puts bytes at derived/{userId}/{sha256}; an object already there (same bytes) is kept. */
  upload(userId: string, bytes: Uint8Array, mime: string): Promise<Stored>;
}

export class StoreError extends Error {}
/** The object holds more bytes than the caller allowed. */
export class ObjectTooLarge extends StoreError {}

/** Each RPC and Storage call, body included, is aborted after this. */
export const STORE_TIMEOUT_MS = 20_000;

/** A response body of at most `max` bytes; reading stops at the first byte past it. */
async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? NaN);
  if (declared > max) {
    await res.body?.cancel();
    throw new ObjectTooLarge(`storage_download: > ${max}`);
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new ObjectTooLarge(`storage_download: > ${max}`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** A legacy service_role JWT goes in both headers; an sb_secret_ key only in apikey (jobs.py). */
export function authHeaders(key: string): Record<string, string> {
  const headers: Record<string, string> = { apikey: key };
  if (key.split(".").length === 3) headers.authorization = `Bearer ${key}`;
  return headers;
}

const objectPath = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");

export class SupabaseStore implements Store {
  constructor(
    private readonly url: string,
    private readonly serviceKey: string,
    private readonly fetch: FetchFn = globalThis.fetch,
    private readonly timeoutMs = STORE_TIMEOUT_MS,
  ) {}

  private async rpc<T>(name: string, p: unknown): Promise<T> {
    const res = await this.fetch(`${this.url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        ...authHeaders(this.serviceKey),
        "content-type": "application/json",
      },
      body: JSON.stringify({ p }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      // PostgREST's error body names the RPC and the problem, never a key.
      throw new StoreError(`${name}: HTTP ${res.status}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  async claim(max: number, vtSeconds: number): Promise<ArchiveJob[]> {
    const out = await this.rpc<{ jobs?: ArchiveJob[] }>("job_claim", {
      queue: "archive",
      max,
      vt_seconds: vtSeconds,
    });
    return Array.isArray(out?.jobs) ? out.jobs : [];
  }

  async complete(job: ArchiveJob, outputs: Output[]): Promise<Completed> {
    const out = await this.rpc<Completed>("job_complete", {
      job_id: job.job_id,
      claim_token: job.claim_token,
      input_key: job.input_key,
      outputs,
    });
    return { status: out?.status ?? "unknown", error: out?.error };
  }

  async fail(job: ArchiveJob, failure: Failure): Promise<string> {
    const out = await this.rpc<{ status?: string }>("job_fail", {
      job_id: job.job_id,
      claim_token: job.claim_token,
      error: failure.error,
      retryable: failure.retryable,
      ...(failure.outcome ? { outcome: failure.outcome } : {}),
    });
    return out?.status ?? "unknown";
  }

  async download(
    bucket: string,
    path: string,
    maxBytes: number,
  ): Promise<Uint8Array> {
    const res = await this.fetch(
      `${this.url}/storage/v1/object/authenticated/${
        encodeURIComponent(bucket)
      }/${objectPath(path)}`,
      {
        headers: authHeaders(this.serviceKey),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!res.ok) {
      await res.body?.cancel();
      throw new StoreError(`storage_download: HTTP ${res.status}`);
    }
    return await readCapped(res, maxBytes);
  }

  async upload(
    userId: string,
    bytes: Uint8Array,
    mime: string,
  ): Promise<Stored> {
    const sha256 = await sha256Hex(bytes);
    const path = `${userId}/${sha256}`;
    const res = await this.fetch(
      `${this.url}/storage/v1/object/derived/${objectPath(path)}`,
      {
        method: "POST",
        headers: {
          ...authHeaders(this.serviceKey),
          "content-type": mime,
          "x-upsert": "false",
        },
        body: bytes as Uint8Array<ArrayBuffer>,
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    const body = await res.text();
    // Storage answers some errors with HTTP 400 and the real status in the body. Paths are content
    // hashes, so an object that is already there holds these bytes.
    const exists = res.status === 409 ||
      /"statusCode"\s*:\s*"?409"?/.test(body);
    if (!res.ok && !exists) {
      throw new StoreError(`storage_upload: HTTP ${res.status}`);
    }
    return { path, sha256, bytes: bytes.byteLength };
  }
}

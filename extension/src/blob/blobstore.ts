// Blob uploads and downloads for one account (docs/dev-plan/02 §8, 03 Storage).
// Upload: TUS resumable upload to `{bucket}/{user_id}/{sha256}` with the user's JWT, then
// asset_mark_uploaded. Progress lives in the UploadJournal, so a suspended event page resumes
// where it stopped. Download: signed URLs, cached until shortly before they expire.
import type { UploadEntry, UploadJournal } from './journal';
import { sha256Hex } from './sha256';

/** Supabase requires 6 MiB TUS chunks on the hosted project (verify at build time: 21). */
export const TUS_CHUNK_SIZE = 6 * 1024 * 1024;
export const SIGNED_URL_TTL_SECONDS = 3600;
/** A cached signed URL is renewed this long before it expires (at most a tenth of its TTL). */
export const SIGNED_URL_MARGIN_MS = 60_000;
/**
 * The longest a signing request may wait for its answer (phase 8): one that never answers fails
 * like a network error, so its caller goes on.
 */
export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * A download fails when no bytes arrive for this long, its headers included (phase 9). It has no
 * limit on the whole transfer: a 40 MiB cover on a slow link takes as long as it takes.
 */
export const DOWNLOAD_STALL_MS = 30_000;
export const PROTOCOL_VERSION = 2;

export type AssetRole =
  | 'original'
  | 'screenshot'
  | 'thumbnail'
  | 'polished'
  | 'article_image'
  | 'article_html'
  | 'transcript'
  | 'snapshot'
  // A saved website's preview image and site icon (WP-10.12, ADR-0013 §2).
  | 'preview'
  | 'icon'
  // A note's pictures, and its sketches as a PNG and their strokes (WP-10.25, ADR-0017, 0030).
  | 'note_image'
  | 'sketch'
  | 'sketch_data'
  // Image versions (WP-10.63, ADR-0021 §1, 0045): the raw cut-out and a baked effect (derived).
  | 'cutout'
  | 'effect';
export type Bucket = 'originals' | 'derived';

export function bucketForRole(role: AssetRole): Bucket {
  return role === 'original' ||
    role === 'screenshot' ||
    role === 'snapshot' ||
    role === 'note_image'
    ? 'originals'
    : 'derived';
}

/**
 * The asset row fields the BlobStore reads. `kind: 'media'` is a collection_media row (a page
 * cover, WP-10.35, ADR-0018 §7, migration 0032): role `cover`, bucket originals, verified with
 * media_mark_uploaded, since asset_mark_uploaded only knows assets rows.
 */
export interface AssetRef {
  id: string;
  kind?: 'asset' | 'media';
  role: AssetRole | 'cover';
  sha256: string;
  bytes: number;
  mime: string;
  bucket: Bucket;
  storage_path: string;
}

/** Local bytes of an asset: the account's blob store (WP-0.9, WP-1.1). Null when they are gone. */
export interface BytesSource {
  read(asset: AssetRef): Promise<Blob | null>;
}

/** The session's access token; `refresh` asks for a new one. Null when there is no valid session. */
export type AccessTokenProvider = (options?: { refresh: boolean }) => Promise<string | null>;

export interface BlobStoreOptions {
  supabaseUrl: string;
  anonKey: string;
  userId: string;
  accessToken: AccessTokenProvider;
  journal: UploadJournal;
  source: BytesSource;
  fetch?: typeof fetch;
  chunkSize?: number;
  /** Defaults to `{supabaseUrl}/storage/v1/upload/resumable`. */
  tusEndpoint?: string;
  signedUrlTtlSeconds?: number;
  now?: () => number;
}

/** Work the caller runs while one upload is in progress. */
export interface UploadHooks {
  /**
   * Called before each TUS PATCH, the first and only one of a small blob too. It is not awaited:
   * the caller's work (the engine pushes writes saved meanwhile) runs next to the PATCH.
   */
  beforeChunk?: () => void;
}

export type RejectReason =
  | 'size_mismatch'
  | 'forbidden_reference'
  | 'target_deleted'
  | 'account_deleted'
  | 'upgrade_required'
  | 'too_large'
  | 'forbidden'
  | 'invalid';

/**
 * - `uploaded`: asset_mark_uploaded applied; `asset` is the server row.
 * - `retry`: network or server failure; progress is kept, call again later.
 * - `paused`: no valid session; progress is kept.
 * - `bytes_missing`: the local bytes are gone or differ from the row and the server has no
 *   object; mark the asset `failed`.
 * - `rejected`: the server refused (02 §3 actions). The journal keeps a `forbidden_reference`
 *   upload, so it is verified again after the asset row is pushed.
 */
export type UploadResult =
  | { status: 'uploaded'; seq: number; asset: Record<string, unknown> }
  | { status: 'retry'; reason: string }
  | { status: 'paused'; reason: 'session' }
  | { status: 'bytes_missing'; reason: 'missing' | 'size' | 'hash' }
  | { status: 'rejected'; reason: RejectReason; detail?: Record<string, unknown> };

type Outcome = Exclude<UploadResult, { status: 'uploaded' }>;

class Stop extends Error {
  constructor(readonly outcome: Outcome) {
    super(outcome.status);
  }
}

function outcomeOf(error: unknown): Outcome {
  if (error instanceof Stop) return error.outcome;
  return { status: 'retry', reason: error instanceof Error ? error.message : String(error) };
}

export type BlobErrorKind = 'session' | 'not_found' | 'hash_mismatch' | 'http';

export class BlobError extends Error {
  constructor(
    readonly kind: BlobErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const TUS = { 'tus-resumable': '1.0.0' };
const MAX_ROUNDS = 6;

async function bodyJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await res.clone().text());
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Storage answers a bad or expired JWT with HTTP 400 and `code: AccessDenied`; PostgREST with 401. */
async function isAuthFailure(res: Response): Promise<boolean> {
  if (res.status === 401) return true;
  if (res.status !== 400 && res.status !== 403) return false;
  return (await bodyJson(res))?.code === 'AccessDenied';
}

/** HEAD responses carry no body, so any 400, 401 or 403 may be an expired JWT. */
async function isHeadAuthFailure(res: Response): Promise<boolean> {
  return res.status === 400 || res.status === 401 || res.status === 403;
}

function retryable(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

function b64(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
}

export class BlobStore {
  private readonly base: string;
  private readonly tusEndpoint: string;
  private readonly chunkSize: number;
  private readonly ttl: number;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly urls = new Map<string, { url: string; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<UploadResult>>();

  constructor(private readonly options: BlobStoreOptions) {
    this.base = options.supabaseUrl.replace(/\/+$/, '');
    this.tusEndpoint = options.tusEndpoint ?? `${this.base}/storage/v1/upload/resumable`;
    this.chunkSize = options.chunkSize ?? TUS_CHUNK_SIZE;
    this.ttl = options.signedUrlTtlSeconds ?? SIGNED_URL_TTL_SECONDS;
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
  }

  /** Uploads that have not finished, for resuming after the event page starts again. */
  async pending(): Promise<UploadEntry[]> {
    return (await this.options.journal.list()).filter((e) => e.userId === this.options.userId);
  }

  /**
   * Uploads the asset's bytes and verifies them. Call it after `sync_push` acked the asset row.
   * `beforeChunk` is called before each TUS chunk (the engine pushes writes saved meanwhile next
   * to it, WP-10.11); a failure in it never stops the upload.
   */
  upload(asset: AssetRef, hooks: UploadHooks = {}): Promise<UploadResult> {
    const running = this.inflight.get(asset.id);
    if (running) return running;
    const task = this.runUpload(asset, hooks).finally(() => this.inflight.delete(asset.id));
    this.inflight.set(asset.id, task);
    return task;
  }

  /** Downloads an object through a signed URL and checks its sha256. */
  async download(asset: Pick<AssetRef, 'bucket' | 'storage_path' | 'sha256'>): Promise<Blob> {
    for (const refresh of [false, true]) {
      const url = await this.signedUrl(asset, refresh);
      const got = await this.fetchUnlessStalled(url);
      if (got.blob) {
        if ((await sha256Hex(got.blob)) !== asset.sha256) {
          throw new BlobError('hash_mismatch', `${asset.storage_path}: bytes differ from sha256`);
        }
        return got.blob;
      }
      // An expired signed URL gets HTTP 400 InvalidJWT: sign again once.
      if (refresh || ![400, 401, 403].includes(got.status)) {
        throw new BlobError('http', `download ${asset.storage_path}: HTTP ${got.status}`);
      }
    }
    throw new BlobError('http', 'unreachable');
  }

  /**
   * GETs the URL and reads its body as a stream. Fails with a TimeoutError when no bytes arrive
   * for DOWNLOAD_STALL_MS (waiting for the headers counts too); each chunk restarts the clock.
   * Returns the body of a 2xx answer, else only the status.
   */
  private async fetchUnlessStalled(url: string): Promise<{ status: number; blob?: Blob }> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
        once: true,
      });
    });
    stalled.catch(() => undefined);
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new DOMException('download stalled', 'TimeoutError')),
        DOWNLOAD_STALL_MS,
      );
    };
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      arm();
      const res = await Promise.race([this.fetch(url, { signal: controller.signal }), stalled]);
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { status: res.status };
      }
      const type = res.headers.get('content-type') ?? '';
      if (!res.body) return { status: res.status, blob: new Blob([], { type }) };
      reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        arm();
        const { done, value } = await Promise.race([reader.read(), stalled]);
        if (done) break;
        chunks.push(value);
      }
      reader = undefined;
      return { status: res.status, blob: new Blob(chunks as BlobPart[], { type }) };
    } finally {
      clearTimeout(timer);
      if (reader) void reader.cancel().catch(() => undefined);
    }
  }

  /** A signed download URL valid for `signedUrlTtlSeconds`, from the cache while it stays valid. */
  async signedUrl(
    asset: Pick<AssetRef, 'bucket' | 'storage_path'>,
    refresh = false,
  ): Promise<string> {
    const key = `${asset.bucket}/${asset.storage_path}`;
    const cached = this.urls.get(key);
    const margin = Math.min(SIGNED_URL_MARGIN_MS, this.ttl * 100);
    if (!refresh && cached && cached.expiresAt - margin > this.now()) {
      return cached.url;
    }
    this.urls.delete(key);
    let res: Response;
    try {
      res = await this.authed(
        `${this.base}/storage/v1/object/sign/${key}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expiresIn: this.ttl }),
        },
        false,
        REQUEST_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof Stop) throw new BlobError('session', 'no valid session');
      throw error;
    }
    const body = await bodyJson(res);
    if (!res.ok) {
      const kind = body?.statusCode === '404' ? 'not_found' : 'http';
      throw new BlobError(kind, `sign ${key}: HTTP ${res.status} ${String(body?.message ?? '')}`);
    }
    const url = `${this.base}/storage/v1${String(body?.signedURL)}`;
    this.urls.set(key, { url, expiresAt: this.now() + this.ttl * 1000 });
    return url;
  }

  private async runUpload(asset: AssetRef, hooks: UploadHooks): Promise<UploadResult> {
    let result: UploadResult;
    try {
      this.check(asset);
      let entry = await this.entry(asset);
      for (let pass = 0; ; pass++) {
        if (entry.phase === 'uploading') entry = await this.transfer(asset, entry, hooks);
        const verified = await this.verify(asset);
        if (verified !== 'object_missing') {
          result = verified;
          break;
        }
        // A 409 or a finished upload without the object: upload again once, then report it.
        entry = await this.save({ ...entry, phase: 'uploading', uploadUrl: null, offset: 0 });
        if (pass > 0) throw new Stop({ status: 'retry', reason: 'object_missing' });
      }
    } catch (error) {
      result = outcomeOf(error);
    }
    if (result.status === 'bytes_missing') result = await this.verifyWithoutBytes(asset, result);
    await this.finish(asset.id, result);
    return result;
  }

  /**
   * The object can be on the server without local bytes (the same bytes in another asset, or a
   * last PATCH whose answer was lost). Report `bytes_missing` only when the server lacks it too.
   */
  private async verifyWithoutBytes(asset: AssetRef, missing: UploadResult): Promise<UploadResult> {
    try {
      const verified = await this.verify(asset);
      return verified === 'object_missing' ? missing : verified;
    } catch (error) {
      return outcomeOf(error);
    }
  }

  /** Keeps the journal entry for outcomes that can still finish; drops it otherwise. */
  private async finish(assetId: string, result: UploadResult) {
    const entry = await this.options.journal.get(assetId);
    if (!entry) return;
    const keep =
      result.status === 'retry' ||
      result.status === 'paused' ||
      (result.status === 'rejected' &&
        (result.reason === 'forbidden_reference' || result.reason === 'upgrade_required'));
    if (!keep) {
      await this.options.journal.delete(assetId);
    } else if (result.status !== 'paused') {
      await this.save({ ...entry, attempts: entry.attempts + 1, lastError: result.reason });
    }
  }

  private check(asset: AssetRef) {
    const path = `${this.options.userId}/${asset.sha256}`;
    if (
      !/^[0-9a-f]{64}$/.test(asset.sha256) ||
      asset.storage_path !== path ||
      asset.bucket !==
        (asset.kind === 'media' ? 'originals' : bucketForRole(asset.role as AssetRole))
    ) {
      throw new Stop({
        status: 'rejected',
        reason: 'invalid',
        detail: { expected_path: path, storage_path: asset.storage_path, bucket: asset.bucket },
      });
    }
  }

  private async entry(asset: AssetRef): Promise<UploadEntry> {
    const saved = await this.options.journal.get(asset.id);
    if (saved && saved.userId === this.options.userId && saved.path === asset.storage_path) {
      return saved;
    }
    return this.save({
      assetId: asset.id,
      userId: this.options.userId,
      bucket: asset.bucket,
      path: asset.storage_path,
      size: asset.bytes,
      phase: 'uploading',
      uploadUrl: null,
      offset: 0,
      attempts: 0,
      lastError: null,
      updatedAt: '',
    });
  }

  private async save(entry: UploadEntry): Promise<UploadEntry> {
    const row = { ...entry, updatedAt: new Date(this.now()).toISOString() };
    await this.options.journal.put(row);
    return row;
  }

  private async readBytes(asset: AssetRef): Promise<Blob> {
    const bytes = await this.options.source.read(asset);
    if (!bytes) throw new Stop({ status: 'bytes_missing', reason: 'missing' });
    if (bytes.size !== asset.bytes) throw new Stop({ status: 'bytes_missing', reason: 'size' });
    if ((await sha256Hex(bytes)) !== asset.sha256) {
      throw new Stop({ status: 'bytes_missing', reason: 'hash' });
    }
    return bytes;
  }

  /** TUS: create (409 = the object exists), or HEAD for the server's offset, then PATCH chunks. */
  private async transfer(
    asset: AssetRef,
    start: UploadEntry,
    hooks: UploadHooks,
  ): Promise<UploadEntry> {
    const bytes = await this.readBytes(asset);
    const done = (e: UploadEntry) =>
      this.save({ ...e, phase: 'transferred', uploadUrl: null, offset: e.size });
    let entry = start;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (!entry.uploadUrl) {
        const res = await this.authed(this.tusEndpoint, {
          method: 'POST',
          headers: {
            ...TUS,
            'upload-length': String(asset.bytes),
            'upload-metadata': [
              `bucketName ${b64(asset.bucket)}`,
              `objectName ${b64(asset.storage_path)}`,
              `contentType ${b64(asset.mime)}`,
            ].join(','),
            'x-upsert': 'false',
          },
        });
        if (res.status === 409) return done(entry);
        const location = res.headers.get('location');
        if (res.status !== 201 || !location) throw await this.failure(res, 'create');
        const uploadUrl = new URL(location, this.tusEndpoint).href;
        entry = await this.save({ ...entry, uploadUrl, offset: 0 });
      } else {
        const res = await this.authed(entry.uploadUrl, { method: 'HEAD', headers: TUS }, true);
        const offset = Number(res.headers.get('upload-offset'));
        if (res.status !== 200 || !Number.isInteger(offset) || offset > entry.size) {
          // Expired (404, 410) or unreadable upload: start a new one.
          if (retryable(res.status)) throw await this.failure(res, 'head');
          entry = await this.save({ ...entry, uploadUrl: null, offset: 0 });
          continue;
        }
        entry = await this.save({ ...entry, offset });
      }
      const result = await this.patchChunks(entry, bytes, hooks);
      if (result === 'exists') return done(entry);
      if (result.offset === result.size) return done(result);
      entry = result;
    }
    throw new Stop({ status: 'retry', reason: 'upload made no progress' });
  }

  /** PATCH from `entry.offset` to the end. Returns the entry to resync from, or 'exists'. */
  private async patchChunks(
    start: UploadEntry,
    bytes: Blob,
    hooks: UploadHooks,
  ): Promise<UploadEntry | 'exists'> {
    let entry = start;
    while (entry.offset < entry.size && entry.uploadUrl) {
      const end = Math.min(entry.size, entry.offset + this.chunkSize);
      try {
        hooks.beforeChunk?.();
      } catch {
        // The caller's work never stops the upload.
      }
      const res = await this.authed(entry.uploadUrl, {
        method: 'PATCH',
        headers: {
          ...TUS,
          'upload-offset': String(entry.offset),
          'content-type': 'application/offset+octet-stream',
        },
        body: bytes.slice(entry.offset, end),
      });
      if (res.status === 204) {
        const offset = Number(res.headers.get('upload-offset'));
        if (!Number.isInteger(offset) || offset <= entry.offset || offset > entry.size) {
          throw new Error(`PATCH answered upload-offset ${res.headers.get('upload-offset')}`);
        }
        entry = await this.save({ ...entry, offset });
      } else if (res.status === 409) {
        // "The resource already exists" (another upload finished first) or an offset conflict.
        if (/exists/i.test(await res.text())) return 'exists';
        return entry;
      } else if (res.status === 404 || res.status === 410) {
        return this.save({ ...entry, uploadUrl: null, offset: 0 });
      } else {
        throw await this.failure(res, 'patch');
      }
    }
    return entry;
  }

  private async failure(res: Response, step: string): Promise<Error> {
    const text = (await res.text()).slice(0, 200);
    if (retryable(res.status)) return new Error(`${step}: HTTP ${res.status} ${text}`);
    const detail = { step, http: res.status, body: text };
    if (res.status === 413) return new Stop({ status: 'rejected', reason: 'too_large', detail });
    if (res.status === 403) return new Stop({ status: 'rejected', reason: 'forbidden', detail });
    return new Stop({ status: 'rejected', reason: 'invalid', detail });
  }

  private async verify(asset: AssetRef): Promise<UploadResult | 'object_missing'> {
    const media = asset.kind === 'media';
    const name = media ? 'media_mark_uploaded' : 'asset_mark_uploaded';
    const res = await this.authed(`${this.base}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        p: { protocol_version: PROTOCOL_VERSION, [media ? 'media_id' : 'asset_id']: asset.id },
      }),
    });
    if (!res.ok) throw await this.failure(res, name);
    const body = (await res.json()) as Record<string, unknown>;
    const status = body.status;
    if (body.upgrade_required === true) {
      return { status: 'rejected', reason: 'upgrade_required', detail: body };
    }
    if (status === 'object_missing') return 'object_missing';
    if (status === 'applied') {
      return {
        status: 'uploaded',
        seq: Number(body.seq),
        asset: (media ? body.media : body.asset) as Record<string, unknown>,
      };
    }
    if (
      status === 'forbidden_reference' ||
      status === 'size_mismatch' ||
      status === 'target_deleted' ||
      status === 'account_deleted'
    ) {
      return { status: 'rejected', reason: status, detail: body };
    }
    return { status: 'rejected', reason: 'invalid', detail: body };
  }

  /**
   * Sends the request with the access token; on an auth failure gets a new token and sends it
   * again. With `timeoutMs`, each attempt fails after that long.
   */
  private async authed(
    url: string,
    init: RequestInit,
    head = false,
    timeoutMs?: number,
  ): Promise<Response> {
    for (const refresh of [false, true]) {
      const token = await this.options.accessToken(refresh ? { refresh } : undefined);
      if (!token) break;
      const res = await this.fetch(url, {
        ...init,
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        headers: {
          ...(init.headers as Record<string, string>),
          apikey: this.options.anonKey,
          authorization: `Bearer ${token}`,
        },
      });
      if (!(await (head ? isHeadAuthFailure(res) : isAuthFailure(res)))) return res;
    }
    // A lost upload answers HEAD with 404, so a refused HEAD keeps the upload URL for later.
    throw new Stop({ status: 'paused', reason: 'session' });
  }
}

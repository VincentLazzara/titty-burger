// reader: the archive job's work (the worker's worker/saver_worker/handlers/archive.py) as an Edge
// Function, for a project where the Python worker does not run (hosted). pg_cron
// (app_private.reader_tick, migration 0043) POSTs {} through pg_net with the shared secret when an
// archive message is visible. The function claims archive jobs one at a time with job_claim, works
// each, and answers through job_complete or job_fail: the same protocol and the same outputs as
// the worker, so a worker and this function can share the queue.
//
// Input is a Firefox `snapshot` asset (sanitized again here; extracted_by extension_dom) or the
// item's source_url, fetched under the fetch policy and extracted with Readability (extracted_by
// server_fetch); a JSON-LD Recipe on the page is put first as its ingredients and steps. Output:
// `article_image` assets (at most MAX_IMAGES, each at most IMAGE_MAX_BYTES, fetched through the
// policy), one `article_html` asset that points at them with `saver-asset://<asset_id>` (an image
// that could not be rehosted is removed), and the `reading_content` row.
//
// Hosted Edge Functions have about 2 s of CPU per request: the parsed HTML is capped (article.ts
// PARSE_MAX_CHARS, PARSE_MAX_TAGS; Readability only reads a page within READABILITY_MAX_DEPTH),
// and another job is claimed only while the extraction time left in CPU_BUDGET_MS covers a worst
// case (WORST_JOB_MS) and the request has run less than BUDGET_MS. Logs hold counts and error codes
// only: never a URL, a token or page content.

import {
  type FetchFn,
  fetchImage,
  imageSize,
  sha256Hex,
} from "../fetch-url/handler.ts";
import { PolicyError, type Resolver } from "../fetch-url/policy.ts";
import {
  type Article,
  finalHtml,
  fromPage,
  fromSnapshot,
  imageUrls,
  plainText,
  wordCount,
} from "./article.ts";
import { fetchPage, NotHtml, PAGE_MAX_BYTES, withHeaders } from "./fetch.ts";
import {
  type ArchiveJob,
  type Failure,
  ObjectTooLarge,
  type Output,
  type Store,
} from "./store.ts";

export const SECRET_HEADER = "x-reader-secret";
/** Jobs per request, at most; each is claimed on its own, so no job waits behind a slow one. */
export const MAX_JOBS = 3;
/** No job is claimed after the request has run this long (pg_net waits 60 s). */
export const BUDGET_MS = 30_000;
/**
 * The extractions of one request may use this much time (they are what spends the CPU; a hosted
 * request has about 2 s of it, and the rest of the work needs some).
 */
export const CPU_BUDGET_MS = 1_500;
/**
 * The most one extraction may take hosted: article.ts caps the parse so that the worst case takes
 * about 600 ms here (a long Wikipedia article about 200 ms), and hosted CPUs are slower. Another job
 * is claimed only while what is left of CPU_BUDGET_MS covers it.
 */
export const WORST_JOB_MS = 1_000;
/**
 * Empty claims per request, at most. job_claim on the archive queue reads one message, and returns
 * nothing when that message is stale (a superseded or cancelled job, a busy row, a job out of
 * attempts), so an empty claim does not mean the queue is empty.
 */
export const MAX_EMPTY_CLAIMS = 5;
/** The claim's lease: a crashed run's job comes back after this. */
export const VT_SECONDS = 180;
export const MAX_IMAGES = 20;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_CONCURRENCY = 4;
/** All of one job's image fetches together. */
export const IMAGES_MS = 15_000;
/** Postgres refuses a tsvector over 1 MB; the full text stays in article_html. */
export const CONTENT_TEXT_LIMIT = 400_000;
const MAX_IMAGE_PIXELS = 50_000_000;
/** The worker's image Accept header (archive.py). */
const IMAGE_ACCEPT = "image/avif,image/webp,image/*";

export const HINT = "Open it in Firefox and save again.";
/** Shown to the user through reading_content.error; details go to the log. */
export const UNEXPECTED_ERROR = "The worker could not finish this job.";
/** Policy refusals that no retry fixes, shown as "unsupported" (not a failure). */
export const UNSUPPORTED: Record<string, string> = {
  denied_host: `Saver does not read this site on the server. ${HINT}`,
  not_html: "This link is not a web page, so Saver cannot archive it.",
  scheme: "Saver can archive only http and https links.",
  port: "Saver can archive only links on the standard web ports.",
  invalid_url: "This link is not a valid web address.",
  private_address: "Saver cannot archive pages on private network addresses.",
};
const FORBIDDEN_STATUSES = new Set([401, 402, 403, 451]);
const RETRYABLE_STATUSES = new Set([408, 425, 429]);

export interface Deps {
  secret: string;
  store: Store;
  /** Fetches pages and images (the network; a fake in tests). */
  fetch: FetchFn;
  resolve: Resolver;
  now?: () => number;
  /** The clock that times the extractions (performance.now; a fake in tests). */
  cpuNow?: () => number;
}

/** A job's failure. `message` is shown to the user; `code` goes to the log. */
export class JobError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable = true,
    readonly outcome?: "unsupported",
  ) {
    super(message);
  }
}

/** Maps a failed page fetch to the job outcome the user sees (DEC-10; archive.py fetch_failure). */
export function fetchFailure(error: unknown): JobError {
  if (error instanceof NotHtml) {
    return new JobError(
      UNSUPPORTED.not_html,
      "not_html",
      false,
      "unsupported",
    );
  }
  if (!(error instanceof PolicyError)) {
    return new JobError(
      `The page could not be downloaded. ${HINT}`,
      "fetch_network",
    );
  }
  const reason = error.reason;
  if (reason in UNSUPPORTED) {
    return new JobError(UNSUPPORTED[reason], reason, false, "unsupported");
  }
  if (reason === "too_large") {
    return new JobError(
      `The page is too large to archive. ${HINT}`,
      reason,
      false,
    );
  }
  if (reason === "too_many_redirects") {
    return new JobError(
      `The link redirects too many times. ${HINT}`,
      reason,
      false,
    );
  }
  if (reason === "timeout") {
    return new JobError(`The page took too long to download. ${HINT}`, reason);
  }
  if (reason === "upstream_status") {
    const status = Number(/: (\d+)$/.exec(error.message)?.[1] ?? 0);
    const code = `${reason}_${status}`;
    if (FORBIDDEN_STATUSES.has(status)) {
      return new JobError(
        `The site did not allow the download. ${HINT}`,
        code,
        false,
      );
    }
    return new JobError(
      `The page could not be downloaded. ${HINT}`,
      code,
      status >= 500 || RETRYABLE_STATUSES.has(status),
    );
  }
  return new JobError(`The page could not be downloaded. ${HINT}`, reason);
}

/** Time-ordered ids, as the clients make them (docs/dev-plan/02, section 1; archive.py uuid7). */
export function uuid7(now = Date.now()): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b.subarray(6));
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${
    hex.slice(16, 20)
  }-${hex.slice(20)}`;
}

/** Where an AVIF file's image sizes (`ispe` boxes) are looked for. */
const AVIF_HEAD = 64 * 1024;

/**
 * An AVIF image's size: the `ftyp` box names an AVIF brand, and the largest `ispe` (image spatial
 * extents) box is the image (the others are tiles, thumbnails or alpha planes). Null otherwise.
 */
export function avifSize(
  b: Uint8Array,
): { width: number; height: number } | null {
  const ascii = (o: number, n: number) =>
    String.fromCharCode(...b.subarray(o, o + n));
  if (b.length < 16 || ascii(4, 4) !== "ftyp") return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ftypEnd = Math.min(v.getUint32(0), b.length, 256);
  let avif = false;
  for (let o = 8; o + 4 <= ftypEnd; o += 4) {
    if (o === 12) continue; // minor_version
    const brand = ascii(o, 4);
    if (brand === "avif" || brand === "avis") avif = true;
  }
  if (!avif) return null;
  let best: { width: number; height: number } | null = null;
  const end = Math.min(b.length, AVIF_HEAD) - 16;
  for (let i = 4; i <= end; i++) {
    // "ispe", then version and flags, width and height.
    if (
      b[i] !== 0x69 || b[i + 1] !== 0x73 || b[i + 2] !== 0x70 ||
      b[i + 3] !== 0x65
    ) continue;
    const width = v.getUint32(i + 8);
    const height = v.getUint32(i + 12);
    if (!best || width * height > best.width * best.height) {
      best = { width, height };
    }
  }
  return best;
}

/** The type of a raster image clients can show, from its bytes; null for anything else (SVG). */
export function imageInfo(
  b: Uint8Array,
): { mime: string; width: number; height: number } | null {
  const ascii = (o: number, n: number) =>
    String.fromCharCode(...b.subarray(o, o + n));
  const avif = avifSize(b);
  if (avif) {
    const { width, height } = avif;
    if (Math.min(width, height) < 2 || width * height > MAX_IMAGE_PIXELS) {
      return null;
    }
    return { mime: "image/avif", width, height };
  }
  const mime = b[0] === 0x89 && ascii(1, 3) === "PNG"
    ? "image/png"
    : ascii(0, 4) === "GIF8"
    ? "image/gif"
    : b[0] === 0xff && b[1] === 0xd8
    ? "image/jpeg"
    : ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP"
    ? "image/webp"
    : null;
  const size = mime ? imageSize(b) : null;
  if (!mime || !size) return null;
  const { width, height } = size;
  if (Math.min(width, height) < 2 || width * height > MAX_IMAGE_PIXELS) {
    return null;
  }
  return { mime, width, height };
}

interface Rehosted {
  asset_id: string;
  url: string;
  sha256: string;
  bytes: number;
  mime: string;
  width: number;
  height: number;
}

/** Runs fn over items with at most `limit` at once. */
async function pool<T, R>(
  items: T[],
  limit: number,
  fn: (t: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    },
  );
  await Promise.all(lanes);
  return out;
}

/**
 * Fetches and stores the images. An image that cannot be fetched, is not a plain raster image or
 * comes too late is skipped: the article stays readable without it. A Storage failure fails the
 * job (retryable).
 */
async function rehost(
  job: ArchiveJob,
  urls: string[],
  deps: Deps,
): Promise<Map<string, Rehosted>> {
  const now = deps.now ?? Date.now;
  const deadline = now() + IMAGES_MS;
  const wanted = urls.slice(0, MAX_IMAGES);
  const fetch = withHeaders(deps.fetch, IMAGE_ACCEPT);
  let storageFailed = false;
  const results = await pool(wanted, IMAGE_CONCURRENCY, async (url) => {
    const left = deadline - now();
    if (left < 500 || storageFailed) return null;
    let bytes: Uint8Array;
    try {
      bytes = (await fetchImage(url, { fetch, resolve: deps.resolve }, {
        maxBytes: IMAGE_MAX_BYTES,
        timeoutMs: Math.min(10_000, left),
      })).bytes;
    } catch {
      return null;
    }
    const info = imageInfo(bytes);
    if (!info) return null;
    try {
      const stored = await deps.store.upload(job.user_id, bytes, info.mime);
      return {
        asset_id: uuid7(),
        url,
        sha256: stored.sha256,
        bytes: stored.bytes,
        ...info,
      } satisfies Rehosted;
    } catch {
      storageFailed = true;
      return null;
    }
  });
  if (storageFailed) {
    throw new JobError("An image could not be stored.", "image_storage");
  }
  // Two URLs with the same bytes share one asset.
  const bySha = new Map<string, Rehosted>();
  const done = new Map<string, Rehosted>();
  wanted.forEach((url, i) => {
    const r = results[i];
    if (!r) return;
    if (!bySha.has(r.sha256)) bySha.set(r.sha256, r);
    done.set(url, bySha.get(r.sha256)!);
  });
  return done;
}

/** Measures synchronous work (parsing), which is what spends the CPU budget. */
interface Meter {
  ms: number;
  clock?: () => number;
}

function timed<T>(meter: Meter, fn: () => T): T {
  const clock = meter.clock ?? (() => performance.now());
  const t0 = clock();
  try {
    return fn();
  } finally {
    meter.ms += clock() - t0;
  }
}

async function fromSnapshotAsset(
  job: ArchiveJob,
  snapshot: { bucket: string; path: string; bytes: number; sha256: string },
  deps: Deps,
  meter: Meter,
): Promise<Article> {
  if (snapshot.bytes > PAGE_MAX_BYTES) {
    throw new JobError(
      "The saved page is too large to archive.",
      "snapshot_too_large",
      false,
      "unsupported",
    );
  }
  let raw: Uint8Array;
  try {
    raw = await deps.store.download(
      snapshot.bucket,
      snapshot.path,
      snapshot.bytes,
    );
  } catch (e) {
    if (!(e instanceof ObjectTooLarge)) throw e;
    // More bytes than the asset row says: not the saved page.
    throw new JobError("The saved page could not be read.", "snapshot_corrupt");
  }
  if (
    raw.byteLength !== snapshot.bytes ||
    await sha256Hex(raw) !== snapshot.sha256.toLowerCase()
  ) {
    throw new JobError("The saved page could not be read.", "snapshot_corrupt");
  }
  const html = new TextDecoder().decode(raw);
  const article = parseSafely(
    meter,
    () => fromSnapshot(html, job.inputs.source_url ?? null),
  );
  if (!article) {
    throw new JobError(
      `The saved page has no article text. ${HINT}`,
      "no_content",
      false,
    );
  }
  return article;
}

/** A parser crash counts as "no article text", because the same page crashes it again. */
function parseSafely(meter: Meter, fn: () => Article | null): Article | null {
  try {
    return timed(meter, fn);
  } catch (e) {
    console.error("reader: parse failed", (e as Error).name);
    return null;
  }
}

async function fromUrl(
  sourceUrl: string | undefined,
  deps: Deps,
  meter: Meter,
): Promise<Article> {
  if (!sourceUrl) {
    throw new JobError(
      "This item has no web address to archive.",
      "no_url",
      false,
      "unsupported",
    );
  }
  let page;
  try {
    page = await fetchPage(sourceUrl, deps);
  } catch (e) {
    throw fetchFailure(e);
  }
  const article = parseSafely(meter, () => fromPage(page.html, page.url));
  if (!article) {
    throw new JobError(
      `No article text was found on the page. ${HINT}`,
      "no_content",
      false,
    );
  }
  return article;
}

/** The job_complete outputs of one archive job. Throws JobError. */
export async function archive(
  job: ArchiveJob,
  deps: Deps,
  meter: Meter = { ms: 0 },
): Promise<Output[]> {
  const snapshot = job.inputs.assets?.find((a) => a.role === "snapshot");
  const article = snapshot
    ? await fromSnapshotAsset(job, snapshot, deps, meter)
    : await fromUrl(job.inputs.source_url, deps, meter);
  const extractedBy = snapshot ? "extension_dom" : "server_fetch";

  const text = timed(meter, () => plainText(article.root));
  const images = await rehost(job, imageUrls(article.root), deps);
  const html = timed(
    meter,
    () =>
      finalHtml(
        article.root,
        new Map([...images].map(([url, r]) => [url, r.asset_id])),
      ),
  );
  let stored;
  try {
    stored = await deps.store.upload(
      job.user_id,
      new TextEncoder().encode(html),
      "text/html; charset=utf-8",
    );
  } catch {
    throw new JobError(UNEXPECTED_ERROR, "html_storage");
  }

  const htmlId = uuid7();
  const outputs: Output[] = [];
  for (
    const image of new Map([...images.values()].map((r) => [r.asset_id, r]))
      .values()
  ) {
    outputs.push({
      entity: "assets",
      id: image.asset_id,
      fields: {
        role: "article_image",
        mime: image.mime,
        bytes: image.bytes,
        sha256: image.sha256,
        width: image.width,
        height: image.height,
        source_image_url: image.url,
      },
    });
  }
  outputs.push({
    entity: "assets",
    id: htmlId,
    fields: {
      role: "article_html",
      mime: "text/html",
      bytes: stored.bytes,
      sha256: stored.sha256,
    },
  });
  outputs.push({
    entity: "reading_content",
    fields: {
      state: "available",
      extracted_by: extractedBy,
      html_asset_id: htmlId,
      word_count: wordCount(text),
      byline: article.byline,
      content_text: headOf(text, CONTENT_TEXT_LIMIT),
    },
  });
  return outputs;
}

/** At most `max` UTF-16 units, never ending in half a surrogate pair. */
function headOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

type Outcome = "done" | "queued" | "failed" | "stopped" | "error";

/** One claimed job to its end: job_complete, or job_fail with the user's message. */
async function runJob(
  job: ArchiveJob,
  deps: Deps,
  meter: Meter,
): Promise<string> {
  let outputs: Output[];
  try {
    outputs = await archive(job, deps, meter);
  } catch (e) {
    const failure: Failure = e instanceof JobError
      ? {
        error: e.message,
        retryable: e.retryable,
        ...(e.outcome ? { outcome: e.outcome } : {}),
      }
      : { error: UNEXPECTED_ERROR, retryable: true };
    console.error(
      "reader: job failed",
      e instanceof JobError ? e.code : `crashed ${(e as Error).name}`,
    );
    return await deps.store.fail(job, failure);
  }
  const res = await deps.store.complete(job, outputs);
  if (res.status === "invalid") {
    // An output was refused and the job is still running: retry it with backoff.
    const { index, field } = res.error ?? {};
    console.error("reader: output refused", index, field);
    return await deps.store.fail(job, {
      error: UNEXPECTED_ERROR,
      retryable: true,
    });
  }
  return res.status;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

async function secretMatches(given: string, expected: string) {
  const digest = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const given = req.headers.get(SECRET_HEADER) ?? "";
  if (!deps.secret || !given || !(await secretMatches(given, deps.secret))) {
    return json(401, { error: "unauthorized" });
  }
  await req.body?.cancel();

  const now = deps.now ?? Date.now;
  const started = now();
  const meter: Meter = { ms: 0, clock: deps.cpuNow };
  const counts = { claimed: 0, done: 0, queued: 0, failed: 0, stopped: 0 };
  let errors = 0;
  let empty = 0;
  while (counts.claimed < MAX_JOBS && empty < MAX_EMPTY_CLAIMS) {
    if (now() - started > BUDGET_MS) break;
    if (meter.ms + WORST_JOB_MS > CPU_BUDGET_MS) break;
    const [job] = await deps.store.claim(1, VT_SECONDS);
    if (!job) {
      empty++;
      continue;
    }
    counts.claimed++;
    let outcome: Outcome;
    try {
      const status = await runJob(job, deps, meter);
      outcome = status === "done" || status === "queued" || status === "failed"
        ? status
        : status === "superseded" || status === "cancelled"
        ? "stopped"
        : "error";
    } catch (e) {
      // The claim lapses and job_claim hands the job out again (the attempt counts).
      console.error("reader: job not recorded", (e as Error).name);
      outcome = "error";
    }
    if (outcome === "error") errors++;
    else counts[outcome]++;
  }
  if (errors) console.error(`reader: ${errors} job(s) not recorded`);
  const body = { ...counts, parse_ms: Math.round(meter.ms) };
  return json(200, errors ? { ...body, errors } : body);
}

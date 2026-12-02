// cutout (WP-10.63, ADR-0021 §2): the mask of one product photo, for a polish job the caller's library tab holds.
// The browser flattens and orients the cover at work size (<= 2048 px), posts it as a JPEG data URI with the job
// and its claim, and gets fal.ai's BiRefNet mask back; it composes the cut-out from the cover's own RGB (SHOP-07),
// uploads it and completes the job itself. This function writes no row and touches no Storage.
//
// POST {protocol_version: 2, job_id, claim_token, image: "data:image/jpeg|png|webp;base64,..."} (at most 12 MiB),
// with the user's JWT. Steps: the caller (GoTrue); polish_cutout_begin_mine with the caller's JWT (the running
// claim, the daily cap, the attempt recorded before the call); fal (fal.ts, 60 s); polish_cutout_end_mine (the
// outcome, the time, the billable units). Replies:
//   200 {mask: "data:image/png;base64,..." (8-bit grey, the image's size), width, height, remaining}
//   409 {error: "superseded"}                      the claim is gone (superseded, cancelled, not the caller's job)
//   429 {error: "daily_cap", retry_at}             the user's cut-outs for the UTC day are used up
//   429 {error: "busy", retry_after_s}             fal's concurrency limit
//   503 {error: "cutout_unavailable"}              no FAL_KEY, or fal refuses the key (401, 403, 404)
//   422 {error: "unreadable" | "too_large", retryable: false}   this image can never be cut out
//   502 {error: "cutout_failed" | "bad_output", retryable: true} and 504 {error: "timeout", retryable: true}
//   400 {error: "invalid_body" | "unsupported_protocol"}, 401 {error: "unauthorized"}, 405
// The browser releases the claim for daily_cap, busy and cutout_unavailable (no attempt used), fails the job for
// good for unreadable and too_large, and fails it as passing (the job's backoff) for the retryable ones.
// Logs: the outcome, fal's status and request id, the time and billable units. Never the key, the JWT or image data.
import { authenticate, UUID } from "../_shared/assistant/auth.ts";
import { rpc, RpcError } from "../_shared/assistant/rpc.ts";
import { corsHeaders } from "../link-preview/handler.ts";
import {
  base64Prefix,
  FAL_TIMEOUT_MS,
  falCutout,
  type FalResult,
  type FetchFn,
} from "./fal.ts";

export interface Deps {
  env: {
    supabaseUrl: string;
    anonKey: string;
    falKey: string;
    falBaseUrl?: string;
  };
  fetch: FetchFn;
  /** Milliseconds, for the call's duration; default performance.now. */
  clock?: () => number;
  /** One JSON line per request; default console.log. */
  log?: (line: string) => void;
  /** Timeouts, shortened by tests. */
  limits?: { falMs?: number; rpcMs?: number; deadlineMs?: number };
}

export const PROTOCOL_VERSION = 2;
/** The request body: a 2048 px JPEG at quality 0.92 is a few MiB as base64; 12 MiB leaves room. */
export const MAX_BODY = 12 * 1024 * 1024;
/** Each PostgREST call (begin, end). */
export const RPC_TIMEOUT_MS = 10_000;
/** The whole request stays under the browser's 100 s timeout and the gateway's 150 s idle limit. */
export const DEADLINE_MS = 95_000;

const IMAGE_PREFIX = /^data:image\/(jpeg|png|webp);base64,/;

class TooLarge extends Error {}

/** The body as text, at most `max` bytes, read as it streams in (a larger body is refused unread). */
async function readCapped(req: Request, max: number): Promise<string> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new TooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The first bytes match the declared type (JPEG, PNG or WebP), decoding 16 base64 characters only. */
function imageLooksRight(uri: string): boolean {
  const m = IMAGE_PREFIX.exec(uri);
  if (!m) return false;
  const b = base64Prefix(uri.slice(m[0].length), 12);
  if (!b) return false;
  if (m[1] === "jpeg") return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (m[1] === "png") {
    return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  }
  const ascii = String.fromCharCode(...b);
  return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP";
}

/** polish_cutout_end_mine's outcome for each fal result. */
const OUTCOME: Record<FalResult["kind"], string> = {
  ok: "ok",
  unavailable: "unavailable",
  busy: "busy",
  unreadable: "unreadable",
  too_large: "too_large",
  failed: "failed",
  bad_output: "bad_output",
  timeout: "timeout",
};

async function withTimeout<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await run(ctl.signal);
  } finally {
    clearTimeout(timer);
  }
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const cors = corsHeaders(req);
  const json = (status: number, body: unknown) =>
    Response.json(body, { status, headers: cors });
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const clock = deps.clock ?? (() => performance.now());
  const started = clock();
  const log = deps.log ?? ((line: string) => console.log(line));
  const limits = deps.limits ?? {};
  const deadlineMs = limits.deadlineMs ?? DEADLINE_MS;
  const rpcMs = limits.rpcMs ?? RPC_TIMEOUT_MS;
  const note = (fields: Record<string, unknown>) =>
    log(
      JSON.stringify({
        fn: "cutout",
        ms: Math.round(clock() - started),
        ...fields,
      }),
    );

  // GoTrue gets the same limit as each RPC, so a slow auth server cannot hold the request past the
  // browser's 100 s (WP-10.63 review). Nothing is recorded yet: a passing failure.
  let caller: Awaited<ReturnType<typeof authenticate>>;
  try {
    caller = await withTimeout(rpcMs, (signal) =>
      authenticate(req, {
        env: deps.env,
        fetch: (url, init) => deps.fetch(url, { ...init, signal }),
      }));
  } catch (e) {
    note({ outcome: "failed", stage: "auth", error: (e as Error).name });
    return json(502, { error: "cutout_failed", retryable: true });
  }
  if (!caller) return json(401, { error: "unauthorized" });

  let text: string;
  try {
    text = await readCapped(req, MAX_BODY);
  } catch (e) {
    if (e instanceof TooLarge) {
      note({ outcome: "too_large", stage: "body" });
      return json(422, { error: "too_large", retryable: false });
    }
    throw e;
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { error: "invalid_body" });
  }
  if (body.protocol_version !== PROTOCOL_VERSION) {
    return json(400, { error: "unsupported_protocol" });
  }
  const { job_id: jobId, claim_token: claimToken, image } = body;
  if (
    typeof jobId !== "string" || !UUID.test(jobId) ||
    typeof claimToken !== "string" || !UUID.test(claimToken)
  ) {
    return json(400, { error: "invalid_body" });
  }
  if (typeof image !== "string" || !imageLooksRight(image)) {
    note({ outcome: "unreadable", stage: "body" });
    return json(422, { error: "unreadable", retryable: false });
  }
  // No key: nothing is recorded and no attempt is used (the browser releases the claim and pauses).
  if (!deps.env.falKey) {
    note({ outcome: "unavailable", stage: "config" });
    return json(503, { error: "cutout_unavailable" });
  }

  let begin: Record<string, unknown>;
  try {
    begin = await withTimeout(rpcMs, (signal) =>
      rpc(
        {
          env: deps.env,
          fetch: (url, init) => deps.fetch(url, { ...init, signal }),
        },
        caller.jwt,
        "polish_cutout_begin_mine",
        {
          protocol_version: PROTOCOL_VERSION,
          job_id: jobId,
          claim_token: claimToken,
        },
      ));
  } catch (e) {
    note({
      outcome: "failed",
      stage: "begin",
      error: e instanceof RpcError ? e.status : (e as Error).name,
    });
    return json(502, { error: "cutout_failed", retryable: true });
  }
  if (begin.status === "cap_reached") {
    note({ outcome: "daily_cap" });
    return json(429, { error: "daily_cap", retry_at: begin.retry_at });
  }
  if (begin.status !== "ok" || typeof begin.call_id !== "string") {
    if (["invalid", "superseded", "cancelled"].includes(String(begin.status))) {
      note({ outcome: "superseded", status: begin.status });
      return json(409, { error: "superseded" });
    }
    note({ outcome: "failed", stage: "begin", status: String(begin.status) });
    return json(502, { error: "cutout_failed", retryable: true });
  }

  const falMs = Math.min(
    limits.falMs ?? FAL_TIMEOUT_MS,
    Math.max(deadlineMs - rpcMs - (clock() - started), 1),
  );
  const falStarted = clock();
  const result = await withTimeout(
    falMs,
    (signal) =>
      falCutout(
        {
          fetch: deps.fetch,
          falKey: deps.env.falKey,
          falBaseUrl: deps.env.falBaseUrl,
        },
        image,
        signal,
      ),
  );
  const ms = Math.round(clock() - falStarted);
  const units = result.kind === "ok" ? result.billableUnits : null;

  // The outcome is best effort: a lost end leaves the attempt counted with no outcome, never a wrong reply.
  let endStatus: unknown = null;
  try {
    endStatus = (await withTimeout(rpcMs, (signal) =>
      rpc(
        {
          env: deps.env,
          fetch: (url, init) => deps.fetch(url, { ...init, signal }),
        },
        caller.jwt,
        "polish_cutout_end_mine",
        {
          protocol_version: PROTOCOL_VERSION,
          call_id: begin.call_id,
          outcome: OUTCOME[result.kind],
          ms,
          billable_units: units,
        },
      ))).status;
  } catch (e) {
    endStatus = e instanceof RpcError ? e.status : (e as Error).name;
  }
  note({
    outcome: OUTCOME[result.kind],
    fal_status: result.status,
    fal_request_id: result.requestId,
    fal_ms: ms,
    billable_units: units,
    end: endStatus,
  });

  switch (result.kind) {
    case "ok":
      return json(200, {
        mask: result.mask,
        width: result.width,
        height: result.height,
        remaining: begin.remaining,
      });
    case "unavailable":
      return json(503, { error: "cutout_unavailable" });
    case "busy":
      return json(429, { error: "busy", retry_after_s: result.retryAfterS });
    case "unreadable":
    case "too_large":
      return json(422, { error: result.kind, retryable: false });
    case "timeout":
      return json(504, { error: "timeout", retryable: true });
    case "bad_output":
      return json(502, { error: "bad_output", retryable: true });
    default:
      return json(502, { error: "cutout_failed", retryable: true });
  }
}

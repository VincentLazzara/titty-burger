// The fal.ai call (WP-10.63, ADR-0021 §2): BiRefNet v2, synchronous, one data URI in, one mask out.
//
// Model choice, measured 2026-11-16 with 18 real calls (scratch probe, not in the repo) on the three CC0
// photos of the old cutout bench (a leather chair 801x1024, a suede shoe 1024x576, a watch on a pillow
// 1022x1024), each sent as a JPEG data URI at operating_resolution 1024x1024:
//   model                    mask_only  output                     PNG size        latency (warm)
//   General Use (Light)      true       8-bit grey, input size     25-46 KB        0.60-0.76 s
//   General Use (Heavy)      true       8-bit grey, input size     25-45 KB        0.55-0.94 s
//   General Use (Light 2K)   true       8-bit grey, input size     23-42 KB        0.65-1.42 s
//   any of the three         false      8-bit RGBA, input size     0.77-1.11 MB    0.88-2.44 s
//                            (refine_foreground false)
// - The mask is the RGBA mode's alpha bit for bit (mean |difference| 0.00 on all nine pairs), so mask_only loses
//   nothing, is ~25x smaller, faster, and leaves the cover's colours to the browser (SHOP-07).
// - Chair and shoe: the three models agree to within 0.3% of pixels. The watch on a black pillow: Heavy keeps the
//   watch head and lugs only (17% foreground), Light adds a ragged piece of strap (21%), Light 2K takes the whole
//   pillow (56%). Heavy is the cleanest single product, so it is the default.
// - The sync reply carries the mask twice (image and mask_image), about 2.7x the PNG as base64 JSON: well under a
//   megabyte at work size, cheap to parse.
// - No call answered with X-Fal-Billable-Units or a price header (only x-fal-request-id and x-fal-served-from);
//   the units are recorded when the header is there, else null. The price is checked on the fal dashboard.
// The function forwards the browser's data URI unchanged and checks only the reply's PNG signature and IHDR
// (decoding about 40 base64 characters), because of the 2 s CPU limit of the edge runtime.

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export const FAL_BASE_URL = "https://fal.run";
export const FAL_PATH = "/fal-ai/birefnet/v2";
export const FAL_MODEL = "General Use (Heavy)";
/** The fal call's own cap; the request as a whole stays under 100 s (handler.ts). */
export const FAL_TIMEOUT_MS = 60_000;
/** fal's reply is read up to this size (a 2048 px mask reply is well under 1 MiB). */
export const FAL_REPLY_MAX_BYTES = 16 * 1024 * 1024;
export const MAX_SIDE = 8192;
/** How long a fal 429 asks us to wait when it does not say. */
export const BUSY_RETRY_S = 30;

export interface FalDeps {
  fetch: FetchFn;
  falKey: string;
  /** Tests and local e2e point this at a stub (env FAL_BASE_URL); default fal.run. */
  falBaseUrl?: string;
}

export type FalResult =
  | {
    kind: "ok";
    mask: string;
    width: number;
    height: number;
    requestId: string | null;
    billableUnits: number | null;
    status: number;
  }
  | { kind: "unavailable"; status: number; requestId: string | null }
  | {
    kind: "busy";
    retryAfterS: number;
    status: number;
    requestId: string | null;
  }
  | {
    kind: "unreadable" | "too_large";
    status: number;
    requestId: string | null;
  }
  | { kind: "failed" | "bad_output"; status: number; requestId: string | null }
  | { kind: "timeout"; status: 0; requestId: null };

/** The request body fal gets: the data URI unchanged, the mask only, the reply inline (sync_mode). */
export function falBody(image: string): Record<string, unknown> {
  return {
    image_url: image,
    model: FAL_MODEL,
    operating_resolution: "1024x1024",
    output_format: "png",
    sync_mode: true,
    mask_only: true,
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_PREFIX = "data:image/png;base64,";

/** The first `bytes` bytes of a base64 payload, decoding only the characters they need. */
export function base64Prefix(b64: string, bytes: number): Uint8Array | null {
  const chars = Math.ceil(bytes / 3) * 4;
  const head = b64.slice(0, chars);
  if (head.length < chars || !/^[A-Za-z0-9+/]+={0,2}$/.test(head)) return null;
  try {
    return Uint8Array.from(atob(head), (c) => c.charCodeAt(0)).subarray(
      0,
      bytes,
    );
  } catch {
    return null;
  }
}

/**
 * The size of a mask data URI from its PNG signature and IHDR: an 8-bit greyscale PNG (colour type 0, what
 * mask_only returns) of 1 to 8192 px a side; null otherwise.
 */
export function maskSize(
  uri: string,
): { width: number; height: number } | null {
  if (!uri.startsWith(PNG_PREFIX)) return null;
  const b = base64Prefix(uri.slice(PNG_PREFIX.length), 26);
  if (!b || PNG_SIGNATURE.some((v, i) => b[i] !== v)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (
    view.getUint32(8) !== 13 ||
    String.fromCharCode(...b.subarray(12, 16)) !== "IHDR"
  ) return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const depth = b[24];
  const colour = b[25];
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) {
    return null;
  }
  if (depth !== 8 || colour !== 0) return null;
  return { width, height };
}

/** fal's 422 detail types (errors.md) that mean this image can never be cut out. */
const UNREADABLE = new Set([
  "image_load_error",
  "image_too_small",
  "unsupported_image_format",
  "invalid_image",
  "file_download_error",
]);
const TOO_LARGE = new Set([
  "image_too_large",
  "file_too_large",
  "request_too_large",
]);

async function readCapped(res: Response, max: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel();
      return null;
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

/** The 422's detail types; fal answers {detail: [{type, ...}]} (or a string for infrastructure errors). */
function detailTypes(text: string | null): string[] {
  try {
    const body = JSON.parse(text ?? "") as { detail?: unknown };
    return Array.isArray(body.detail)
      ? body.detail.map((d) => String((d as { type?: unknown })?.type ?? ""))
      : [];
  } catch {
    return [];
  }
}

/** One BiRefNet call. Never throws for fal's answers or the network; `signal` aborts it (timeout). */
export async function falCutout(
  deps: FalDeps,
  image: string,
  signal: AbortSignal,
): Promise<FalResult> {
  let res: Response;
  try {
    res = await deps.fetch(`${deps.falBaseUrl || FAL_BASE_URL}${FAL_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Key ${deps.falKey}`,
        "content-type": "application/json",
        // fal keeps neither the input nor the output (ADR-0021 §2): no payload storage, and a short life for
        // any CDN object (sync_mode returns the mask inline, so none should be written).
        "x-fal-store-io": "0",
        "x-fal-object-lifecycle-preference": JSON.stringify({
          expiration_duration_seconds: 3600,
        }),
      },
      body: JSON.stringify(falBody(image)),
      signal,
    });
  } catch (e) {
    if (signal.aborted) return { kind: "timeout", status: 0, requestId: null };
    console.error("cutout: fal unreachable", (e as Error).name);
    return { kind: "failed", status: 0, requestId: null };
  }
  const requestId = res.headers.get("x-fal-request-id");
  const status = res.status;
  let text: string | null;
  try {
    text = await readCapped(res, FAL_REPLY_MAX_BYTES);
  } catch {
    return signal.aborted
      ? { kind: "timeout", status: 0, requestId: null }
      : { kind: "failed", status, requestId };
  }
  if (status === 401 || status === 403 || status === 404) {
    return { kind: "unavailable", status, requestId };
  }
  if (status === 429) {
    const after = Number(res.headers.get("retry-after"));
    return {
      kind: "busy",
      retryAfterS: Number.isFinite(after) && after > 0
        ? Math.min(Math.ceil(after), 3600)
        : BUSY_RETRY_S,
      status,
      requestId,
    };
  }
  if (status === 413) return { kind: "too_large", status, requestId };
  if (status === 422) {
    const types = detailTypes(text);
    if (types.some((t) => TOO_LARGE.has(t))) {
      return { kind: "too_large", status, requestId };
    }
    if (types.some((t) => UNREADABLE.has(t))) {
      return { kind: "unreadable", status, requestId };
    }
    // Any other 422 rejects our request, not the image: a passing failure, bounded by the job's attempts.
    return { kind: "failed", status, requestId };
  }
  if (status === 504) return { kind: "timeout", status: 0, requestId: null };
  if (status !== 200) return { kind: "failed", status, requestId };
  if (text === null) return { kind: "bad_output", status, requestId };
  let mask: unknown;
  try {
    mask = (JSON.parse(text) as { image?: { url?: unknown } }).image?.url;
  } catch {
    mask = null;
  }
  const size = typeof mask === "string" ? maskSize(mask) : null;
  if (!size) return { kind: "bad_output", status, requestId };
  const units = Number(res.headers.get("x-fal-billable-units"));
  return {
    kind: "ok",
    mask: mask as string,
    ...size,
    requestId,
    billableUnits:
      res.headers.has("x-fal-billable-units") && Number.isFinite(units) &&
        units >= 0
        ? units
        : null,
    status,
  };
}

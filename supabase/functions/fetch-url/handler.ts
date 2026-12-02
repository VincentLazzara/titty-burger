// fetch-url: fetches one public image under the server fetch policy and stores it under the
// caller's Storage prefix. It returns asset metadata; the client creates the asset row.

import {
  checkUrl,
  MAX_REDIRECTS,
  PolicyError,
  type Resolver,
} from "./policy.ts";

export const MAX_BYTES = 25 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface FetchedImage {
  bytes: Uint8Array;
  mime: string;
  finalUrl: string;
}

export interface FetchLimits {
  maxBytes: number;
  timeoutMs: number;
}

/** Follows at most 3 redirects and re-checks the policy on every hop. Throws PolicyError. */
export async function fetchImage(
  rawUrl: string,
  deps: { fetch: FetchFn; resolve: Resolver; listingHosts?: boolean },
  limits: FetchLimits = { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS },
): Promise<FetchedImage> {
  const controller = new AbortController();
  const signal = controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new DOMException("fetch-url time cap", "TimeoutError"));
      reject(new PolicyError("timeout"));
    }, limits.timeoutMs);
  });
  const run = async (): Promise<FetchedImage> => {
    let current = rawUrl;
    for (let hop = 0;; hop++) {
      const { url } = await checkUrl(current, deps.resolve, {
        listingHosts: deps.listingHosts,
      });
      const res = await deps.fetch(url.href, { redirect: "manual", signal });
      if (REDIRECTS.has(res.status)) {
        await res.body?.cancel();
        const location = res.headers.get("location");
        if (!location) {
          throw new PolicyError("upstream_status", String(res.status));
        }
        if (hop >= MAX_REDIRECTS) throw new PolicyError("too_many_redirects");
        current = new URL(location, url).href;
        continue;
      }
      if (res.status < 200 || res.status > 299) {
        await res.body?.cancel();
        throw new PolicyError("upstream_status", String(res.status));
      }
      const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim()
        .toLowerCase();
      if (!mime.startsWith("image/")) {
        await res.body?.cancel();
        throw new PolicyError("not_image", mime || "none");
      }
      const declared = Number(res.headers.get("content-length") ?? NaN);
      if (declared > limits.maxBytes) {
        await res.body?.cancel();
        throw new PolicyError("too_large", String(declared));
      }
      const bytes = await readCapped(res, limits.maxBytes);
      return { bytes, mime, finalUrl: url.href };
    }
  };
  const work = run();
  work.catch(() => {}); // the race reports the error; a late rejection must not go unhandled
  try {
    return await Promise.race([work, timedOut]);
  } catch (e) {
    controller.abort();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new PolicyError("too_large", `> ${max}`);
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

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Width and height from PNG, GIF, JPEG or WebP headers; null when unknown. */
export function imageSize(
  b: Uint8Array,
): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ascii = (o: number, n: number) =>
    String.fromCharCode(...b.subarray(o, o + n));
  if (
    b.length >= 24 && v.getUint32(0) === 0x89504e47 && ascii(12, 4) === "IHDR"
  ) {
    return { width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (b.length >= 10 && ascii(0, 4) === "GIF8") {
    return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
  }
  if (b.length >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const kind = ascii(12, 4);
    if (kind === "VP8X") {
      const u24 = (o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
      return { width: u24(24) + 1, height: u24(27) + 1 };
    }
    if (kind === "VP8L") {
      const bits = v.getUint32(21, true);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (kind === "VP8 ") {
      return {
        width: v.getUint16(26, true) & 0x3fff,
        height: v.getUint16(28, true) & 0x3fff,
      };
    }
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return null;
      const marker = b[o + 1];
      const len = v.getUint16(o + 2);
      const sof = marker >= 0xc0 && marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker);
      if (sof) return { width: v.getUint16(o + 7), height: v.getUint16(o + 5) };
      o += 2 + len;
    }
  }
  return null;
}

export interface Env {
  supabaseUrl: string;
  anonKey: string;
}

export interface Deps {
  env: Env;
  fetch: FetchFn;
  resolve: Resolver;
  limits?: FetchLimits;
}

const STATUS: Record<string, number> = {
  invalid_url: 400,
  scheme: 403,
  port: 403,
  denied_host: 403,
  private_address: 403,
  dns_failed: 422,
  too_many_redirects: 422,
  upstream_status: 502,
  not_image: 422,
  too_large: 413,
  timeout: 504,
};

const json = (status: number, body: unknown) => Response.json(body, { status });

/** User id for the bearer token, from GoTrue; null when the token is missing or invalid. */
async function authenticate(
  req: Request,
  deps: Deps,
): Promise<{ uid: string; jwt: string } | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const res = await deps.fetch(`${deps.env.supabaseUrl}/auth/v1/user`, {
    headers: { authorization: `Bearer ${m[1]}`, apikey: deps.env.anonKey },
  });
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const user = await res.json() as { id?: string };
  return user.id ? { uid: user.id, jwt: m[1] } : null;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const caller = await authenticate(req, deps);
  if (!caller) return json(401, { error: "unauthorized" });

  let url: unknown;
  try {
    url = (await req.json() as { url?: unknown }).url;
  } catch {
    return json(400, { error: "invalid_body" });
  }
  if (typeof url !== "string" || url.length > 8192) {
    return json(400, { error: "invalid_url" });
  }

  let image: FetchedImage;
  try {
    image = await fetchImage(url, deps, deps.limits);
  } catch (e) {
    if (e instanceof PolicyError) {
      return json(STATUS[e.reason], { error: e.reason });
    }
    return json(502, { error: "fetch_failed" });
  }

  const sha256 = await sha256Hex(image.bytes);
  const storagePath = `${caller.uid}/${sha256}`;
  const put = await deps.fetch(
    `${deps.env.supabaseUrl}/storage/v1/object/originals/${storagePath}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${caller.jwt}`,
        apikey: deps.env.anonKey,
        "content-type": image.mime,
        "x-upsert": "false",
      },
      body: image.bytes as Uint8Array<ArrayBuffer>,
    },
  );
  const putBody = await put.text();
  // The path is the content hash, so "already exists" means the same bytes are stored.
  const duplicate = put.status === 409 ||
    /"statusCode"\s*:\s*"409"/.test(putBody);
  if (!put.ok && !duplicate) {
    console.error("fetch-url: storage upload failed", put.status, putBody);
    return json(502, { error: "storage_failed" });
  }

  const size = imageSize(image.bytes);
  return json(200, {
    role: "original",
    acquisition: "server_fetch",
    bucket: "originals",
    storage_path: storagePath,
    sha256,
    bytes: image.bytes.byteLength,
    mime: image.mime,
    width: size?.width ?? null,
    height: size?.height ?? null,
    source_image_url: url,
    final_url: image.finalUrl,
  });
}

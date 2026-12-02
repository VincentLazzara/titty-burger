// The page fetch for reader, under the server fetch policy (fetch-url/policy.ts): every hop's URL
// and resolved addresses are checked (listing and shopping sites and private addresses are
// refused), at most MAX_REDIRECTS redirects, a time cap for the whole fetch and a size cap on the
// body. Images go through fetch-url's fetchImage, which applies the same rules.

import type { FetchFn } from "../fetch-url/handler.ts";
import {
  checkUrl,
  MAX_REDIRECTS,
  PolicyError,
  type Resolver,
} from "../fetch-url/policy.ts";
import { decodeHtml } from "../link-preview/handler.ts";

/** The worker's ARCHIVE_HTML limits (worker/saver_worker/fetch_policy.py). */
export const PAGE_MAX_BYTES = 5 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;
export const USER_AGENT = "Mozilla/5.0 (compatible; SaverArchiver/1.0)";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Only text/html is read, as the worker's ARCHIVE_HTML does: anything else is not_html. */
const HTML = /^\s*text\/html\s*(;|$)/i;

/** The response is not a web page (a PDF, an image): `mime` is its type, or "none". */
export class NotHtml extends Error {
  constructor(readonly mime: string) {
    super(`not_html: ${mime}`);
  }
}

export interface FetchDeps {
  fetch: FetchFn;
  resolve: Resolver;
}

/** `fetch` with the archiver's User-Agent and an Accept header. */
export function withHeaders(fetch: FetchFn, accept: string): FetchFn {
  return (input, init) =>
    fetch(input, {
      ...init,
      headers: {
        ...(init?.headers as Record<string, string> | undefined),
        "user-agent": USER_AGENT,
        accept,
      },
    });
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
      await reader.cancel().catch(() => {});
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

/**
 * A web page as text and its address after redirects. Throws PolicyError (the policy, a status,
 * the size or time cap) or NotHtml; a network error is thrown as it is.
 */
export async function fetchPage(
  rawUrl: string,
  deps: FetchDeps,
  limits = { maxBytes: PAGE_MAX_BYTES, timeoutMs: TIMEOUT_MS },
): Promise<{ html: string; url: string }> {
  const fetch = withHeaders(deps.fetch, "text/html,application/xhtml+xml");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new DOMException("reader time cap", "TimeoutError"));
      reject(new PolicyError("timeout"));
    }, limits.timeoutMs);
  });
  const run = async () => {
    let current = rawUrl;
    for (let hop = 0;; hop++) {
      const { url } = await checkUrl(current, deps.resolve);
      const res = await fetch(url.href, {
        redirect: "manual",
        signal: controller.signal,
      });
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
      const type = res.headers.get("content-type");
      if (!type || !HTML.test(type)) {
        await res.body?.cancel();
        throw new NotHtml(type?.split(";")[0].trim().toLowerCase() || "none");
      }
      const declared = Number(res.headers.get("content-length") ?? NaN);
      if (declared > limits.maxBytes) {
        await res.body?.cancel();
        throw new PolicyError("too_large", String(declared));
      }
      const bytes = await readCapped(res, limits.maxBytes);
      return { html: decodeHtml(bytes, type), url: url.href };
    }
  };
  const work = run();
  work.catch(() => {}); // the race reports the error
  try {
    return await Promise.race([work, timedOut]);
  } catch (e) {
    controller.abort();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

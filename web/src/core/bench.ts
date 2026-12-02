// "Make Bench project" (WP-10.69; Bench's plan docs/dev/plans/library.md, "Saver"): one item becomes a
// project in Bench, the user's project app on the same Supabase project. Bench's import route reads the
// item and its pictures with the user's own access token (RLS proves ownership), so the request carries
// the session's token and nothing else. Bench never trashes on this path (`trash_after` is always
// false): when the user asked for it, Saver moves the item to Trash itself, through its own outbox
// (Organizer.moveToTrash), so every device syncs it as any other delete. An answer with `partial: true`
// (Bench could not copy `skipped` of the item's pictures; its import stays open for a retry) is never
// followed by the trash.
//
// The address is the build's __BENCH_URL__ (vite.config.ts: VITE_BENCH_URL, default below); the CSP's
// connect-src names its origin (lib/headers.ts).

declare const __BENCH_URL__: string;

export const DEFAULT_BENCH_URL = 'https://bench.bench-hub.workers.dev';
const TIMEOUT_MS = 60_000;

/** Bench's address without a trailing slash. */
export function benchUrl(): string {
  const own =
    typeof __BENCH_URL__ === 'string' && __BENCH_URL__ ? __BENCH_URL__ : DEFAULT_BENCH_URL;
  return own.replace(/\/+$/, '');
}

export interface BenchDeps {
  /** Bench's address (benchUrl()). */
  base: string;
  fetch: typeof fetch;
  /** The session's access token (a fresh one when `refresh`); null when signed out. */
  token(refresh: boolean): Promise<string | null>;
}

/** What the dialog can say about a failed import (`bench.error.<code>`). */
export type BenchError = 'signed_out' | 'not_found' | 'offline' | 'unavailable' | 'failed';
export const BENCH_ERRORS: readonly BenchError[] = [
  'signed_out',
  'not_found',
  'offline',
  'unavailable',
  'failed',
];

export type BenchResult =
  | {
      ok: true;
      projectId: string;
      url: string;
      created: boolean;
      media: number;
      /** Some pictures were not copied (`skipped` of them): keep the item; a retry copies them. */
      partial: boolean;
      skipped: number;
    }
  | { ok: false; error: BenchError };

/** The project's address from the reply: an http(s) URL, else Bench's home. */
function projectUrl(base: string, raw: unknown): string {
  if (typeof raw === 'string') {
    try {
      const url = new URL(raw, `${base}/`);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    } catch {
      // Not a URL: Bench's home below.
    }
  }
  return `${base}/`;
}

/**
 * Asks Bench to make a project from the item. A 401 is tried once more with a fresh token. Never
 * throws: a failure is a code the dialog words.
 */
export async function makeBenchProject(deps: BenchDeps, itemId: string): Promise<BenchResult> {
  const fail = (error: BenchError): BenchResult => ({ ok: false, error });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let res: Response | null = null;
    for (const refresh of [false, true]) {
      const token = await deps.token(refresh);
      if (!token) return fail('signed_out');
      res = await deps.fetch(`${deps.base}/v1/import/saver`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ saver_item_id: itemId, trash_after: false }),
        signal: controller.signal,
      });
      if (res.status !== 401) break;
      await res.body?.cancel().catch(() => undefined);
    }
    if (!res) return fail('signed_out');
    if (res.status === 401) return fail('signed_out');
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && body && typeof body.project_id === 'string') {
      return {
        ok: true,
        projectId: body.project_id,
        url: projectUrl(deps.base, body.url),
        created: body.created !== false,
        media: typeof body.media === 'number' ? body.media : 0,
        partial: body.partial === true,
        skipped: typeof body.skipped === 'number' ? body.skipped : 0,
      };
    }
    if (res.status === 403 || res.status === 404) return fail('not_found');
    if (res.status >= 500) return fail('unavailable');
    return fail('failed');
  } catch {
    return fail(controller.signal.aborted ? 'unavailable' : 'offline');
  } finally {
    clearTimeout(timer);
  }
}

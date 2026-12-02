// A sentence to a smart space rule (WP-10.55): the assistant-rule Edge Function (supabase/functions/
// README.md "assistant-rule"), asked only when the user presses the button, and only while the
// smart_spaces switch is on. The reply is a suggestion the user confirms: the editor shows the rule
// as chips, with the summary and what could not be used, and nothing is written until Save.
import type { Row } from '@saver/extension/sync/merge';
import type { LibraryIndex } from './scope';
import { validRule, type SmartRule } from './smart_rule';

export const PROTOCOL_VERSION = 2;
export const MAX_SENTENCE = 300;
export const MAX_COLLECTIONS = 200;
export const MAX_TAGS = 500;
export const MAX_SITES = 200;
const TIMEOUT_MS = 30_000;

export interface AskDeps {
  /** `<supabase url>/functions/v1/assistant-rule` */
  endpoint: string;
  anonKey?: string;
  fetch: typeof fetch;
  /** The session's access token (a fresh one when `refresh`); null when signed out. */
  token(refresh: boolean): Promise<string | null>;
}

export interface AskInput {
  sentence: string;
  collections: { id: string; name: string }[];
  tags: string[];
  sites: string[];
}

/** What the editor can say about a failed ask (`smart.ask.error.<code>`). */
export type AskError =
  | 'not_a_rule'
  | 'refused'
  | 'budget_exhausted'
  | 'unavailable'
  | 'signed_out'
  | 'offline'
  | 'failed';

export type AskResult =
  | { ok: true; rule: SmartRule; summary: string; unmatched: string[] }
  | { ok: false; error: AskError; unmatched: string[] };

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];

/**
 * What the model may refer to: the user's collections (but not the space itself), tag names and
 * sites, most used first, within the function's limits.
 */
export function askContext(index: LibraryIndex, selfId: string): Omit<AskInput, 'sentence'> {
  const collections = index.collections
    .filter((c) => c.id !== selfId)
    .slice(0, MAX_COLLECTIONS)
    .map((c) => ({ id: c.id, name: String(c.name ?? '') }));
  const tags = index
    .tagNames()
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_TAGS)
    .map((n) => n.norm);
  const counts = new Map<string, number>();
  for (const item of index.items as Row[]) {
    if (item.deleted_at != null || item.purged_at != null) continue;
    const d = item.source_domain;
    if (typeof d === 'string' && d) counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  const sites = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_SITES)
    .map(([d]) => d);
  return { collections, tags, sites };
}

/** Asks the function for a rule. Never throws: a failure is a code the editor words. */
export async function askRule(deps: AskDeps, input: AskInput): Promise<AskResult> {
  const fail = (error: AskError, unmatched: string[] = []): AskResult => ({
    ok: false,
    error,
    unmatched,
  });
  const sentence = input.sentence.trim();
  if (!sentence) return fail('not_a_rule');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let res: Response | null = null;
    for (const refresh of [false, true]) {
      const token = await deps.token(refresh);
      if (!token) return fail('signed_out');
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      };
      if (deps.anonKey) headers.apikey = deps.anonKey;
      res = await deps.fetch(deps.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          protocol_version: PROTOCOL_VERSION,
          sentence: [...sentence].slice(0, MAX_SENTENCE).join(''),
          collections: input.collections.slice(0, MAX_COLLECTIONS),
          tags: input.tags.slice(0, MAX_TAGS),
          sites: input.sites.slice(0, MAX_SITES),
        }),
        signal: controller.signal,
      });
      if (res.status !== 401) break;
      await res.body?.cancel().catch(() => undefined);
    }
    if (!res) return fail('signed_out');
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const unmatched = strings(body?.unmatched);
    if (res.ok && body?.status === 'ok' && validRule(body.rule)) {
      return {
        ok: true,
        rule: body.rule,
        summary: typeof body.summary === 'string' ? body.summary : '',
        unmatched,
      };
    }
    const code = typeof body?.error === 'string' ? body.error : '';
    if (res.status === 401) return fail('signed_out');
    if (code === 'not_a_rule' || code === 'invalid_sentence') return fail('not_a_rule', unmatched);
    if (code === 'refused') return fail('refused', unmatched);
    if (code === 'budget_exhausted') return fail('budget_exhausted');
    if (res.status === 404 || res.status >= 500) return fail('unavailable');
    return fail('failed');
  } catch {
    return fail(controller.signal.aborted ? 'unavailable' : 'offline');
  } finally {
    clearTimeout(timer);
  }
}

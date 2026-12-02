// assistant-rule (smart spaces): one sentence to a collection rule (rule.ts, collections.rule,
// migration 0041), on the user's action. The model (DeepSeek V4.1 Flash through OpenRouter, the
// title job's client) fills schema.json; this module turns that into a rule, keeps only the tags,
// sites and collections the caller sent, and checks the result with validRule, the database's
// own check. It returns the rule and a summary for the user to confirm, written here from the rule
// itself (describeRule), never by the model, so the summary says what the rule does even when
// values were dropped; the client writes the rule like the collection's name. This function writes
// only the call log (assistant_log, mode rule), and serves no rule when that log fails.

import { authenticate, readBody, UUID } from "../_shared/assistant/auth.ts";
import { log, peek } from "../_shared/assistant/budget.ts";
import type { Claude, ClaudeUsage } from "../_shared/assistant/claude.ts";
import { textOf } from "../_shared/assistant/claude.ts";
import { type FetchFn, RpcError } from "../_shared/assistant/rpc.ts";
import { allowedOrigin } from "../link-preview/handler.ts";
import { type Ref, type RuleInput, SYSTEM, userText } from "./prompt.ts";
import {
  chars,
  type Condition,
  KINDS,
  MAX_CONDITIONS,
  MAX_DAYS,
  MAX_ENTRIES,
  MAX_TAG,
  MAX_TEXT,
  normHost,
  type Rule,
  storable,
  tagNorm,
  TYPES,
  validRule,
} from "./rule.ts";
import schema from "./schema.json" with { type: "json" };

export interface Deps {
  env: { supabaseUrl: string; anonKey: string };
  fetch: FetchFn;
  /** Null when no model key is configured: the function answers 503. */
  claude: Claude | null;
  model: string;
}

export const PROTOCOL_VERSION = 2;
export const MAX_BODY = 256 * 1024;
export const MAX_SENTENCE = 300;
export const MAX_COLLECTIONS = 200;
export const MAX_TAGS = 500;
export const MAX_SITES = 200;
export const MAX_SUMMARY = 120;
/** unmatched: at most this many phrases, each at most MAX_UNMATCHED_CHARS characters. */
export const MAX_UNMATCHED = 10;
export const MAX_UNMATCHED_CHARS = 80;
export const MAX_NAME = 200;
export const MAX_TOKENS = 1500;
/**
 * USD per million tokens, used only when OpenRouter's answer has no usage.cost (it asks for
 * usage.include, so it should always have one). Above DeepSeek V4.1 Flash's list price on purpose,
 * so a missing cost never under-counts the budget; never the Opus fallback of costUsd.
 */
export const FALLBACK_PRICE = { input: 0.5, output: 2.0 };

/** CORS for the library's origins (link-preview's list); other origins get no Allow-Origin. */
export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!allowedOrigin(origin)) return { vary: "Origin" };
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers":
      "authorization, apikey, content-type, x-client-info",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

const PAD = /^[ \t\n\r]+|[ \t\n\r]+$/g;
// C0 controls other than whitespace (U+0000 above all: jsonb cannot store it). Lone surrogates, which
// jsonb cannot store either, become U+FFFD.
// deno-lint-ignore no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u0008\u000e-\u001f\u007f]/g;
export const squash = (s: string) =>
  s.toWellFormed().replace(CONTROL, "").replace(/\s+/g, " ").replace(PAD, "");

/** The request, checked. A string is the error code. */
export function parseRequest(
  body: Record<string, unknown>,
): RuleInput | string {
  if (body.protocol_version !== PROTOCOL_VERSION) return "unsupported_protocol";
  const sentence = typeof body.sentence === "string"
    ? squash(body.sentence)
    : "";
  if (chars(sentence) < 1 || chars(sentence) > MAX_SENTENCE) {
    return "invalid_sentence";
  }

  const list = (k: string, max: number): unknown[] | string | null => {
    const v = body[k];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max) return null;
    return v;
  };

  const rawCollections = list("collections", MAX_COLLECTIONS);
  if (rawCollections === null) return "invalid_collections";
  const collections: Ref[] = [];
  const seen = new Set<string>();
  for (const raw of rawCollections as unknown[]) {
    const c = raw as { id?: unknown; name?: unknown } | null;
    if (
      !c || typeof c.id !== "string" || !UUID.test(c.id) ||
      typeof c.name !== "string"
    ) return "invalid_collections";
    const id = c.id.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const name = [...squash(c.name)].slice(0, MAX_NAME).join("");
    collections.push({ ref: `c${collections.length + 1}`, id, name });
  }

  const rawTags = list("tags", MAX_TAGS);
  if (rawTags === null) return "invalid_tags";
  if (!(rawTags as unknown[]).every((t) => typeof t === "string")) {
    return "invalid_tags";
  }
  const tags = [
    ...new Set(
      (rawTags as string[]).map(tagNorm).filter((t) =>
        storable(t) && chars(t) >= 1 && chars(t) <= MAX_TAG
      ),
    ),
  ];

  const rawSites = list("sites", MAX_SITES);
  if (rawSites === null) return "invalid_sites";
  if (!(rawSites as unknown[]).every((s) => typeof s === "string")) {
    return "invalid_sites";
  }
  const sites = [
    ...new Set(
      (rawSites as string[]).map(normHost).filter((s): s is string =>
        s !== null && validRule(siteRule(s))
      ),
    ),
  ];

  return { sentence, tags, sites, collections };
}

const siteRule = (s: string) => ({
  v: 1,
  match: "all",
  when: [{ field: "site", in: [s] }],
});

type ModelCondition = {
  field: string;
  negate: boolean;
  values: string[];
  text: string;
  days: number;
  read: boolean;
};
type ModelAnswer = {
  expressible: boolean;
  match: "all" | "any";
  conditions: ModelCondition[];
  unmatched: string[];
};

/** The model's answer in schema.json's shape; null when it is not. */
export function parseAnswer(value: unknown): ModelAnswer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const strings = (x: unknown) =>
    Array.isArray(x) && x.every((s) => typeof s === "string");
  if (
    typeof v.expressible !== "boolean" ||
    (v.match !== "all" && v.match !== "any") ||
    !Array.isArray(v.conditions) || !strings(v.unmatched)
  ) return null;
  for (const c of v.conditions as unknown[]) {
    const x = c as Record<string, unknown> | null;
    if (
      !x || typeof x.field !== "string" || typeof x.negate !== "boolean" ||
      !strings(x.values) || typeof x.text !== "string" ||
      typeof x.days !== "number" || typeof x.read !== "boolean"
    ) return null;
  }
  return v as unknown as ModelAnswer;
}

export type Built = { rule: Rule | null; unmatched: string[] };

/** One phrase of unmatched: squashed, at most MAX_UNMATCHED_CHARS characters. */
const phrase = (s: string) => {
  const t = squash(s);
  return chars(t) <= MAX_UNMATCHED_CHARS
    ? t
    : [...t].slice(0, MAX_UNMATCHED_CHARS - 1).join("").replace(PAD, "") + "…";
};

/** The model's unmatched phrases, cleaned and capped (MAX_UNMATCHED, MAX_UNMATCHED_CHARS). */
export function cleanUnmatched(list: string[]): string[] {
  const out: string[] = [];
  for (const s of list) {
    const t = phrase(s);
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_UNMATCHED);
}

/**
 * The rule from the model's answer. Values the caller's lists do not have are dropped (and named in
 * unmatched), as are values past MAX_ENTRIES in one condition; a condition left with nothing is
 * removed; a collection is only ever an id from the caller's list, and a value that is one
 * collection's ref and another's name is dropped. The rule is null when no condition is left or it
 * fails validRule. unmatched is capped (cleanUnmatched).
 */
export function buildRule(answer: ModelAnswer, input: RuleInput): Built {
  const unmatched: string[] = [...answer.unmatched];
  const drop = (s: string) => unmatched.push(s);
  const tags = new Set(input.tags);
  const sites = new Set(input.sites);
  const byRef = new Map(input.collections.map((c) => [c.ref.toLowerCase(), c]));
  const byId = new Map(input.collections.map((c) => [c.id, c]));
  const byName = new Map<string, Ref | null>();
  for (const c of input.collections) {
    const k = c.name.toLowerCase();
    byName.set(k, byName.has(k) ? null : c); // a name two collections share maps to neither
  }
  const pick = (
    values: string[],
    keep: (v: string) => string | null,
  ): string[] => {
    const out: string[] = [];
    for (const raw of values) {
      const v = keep(raw);
      if (v === null) drop(raw);
      else if (out.includes(v)) continue;
      else if (out.length < MAX_ENTRIES) out.push(v);
      else drop(raw); // the condition holds at most MAX_ENTRIES values
    }
    return out;
  };

  const when: Condition[] = [];
  for (const c of answer.conditions) {
    const not = c.negate ? { not: true } : {};
    let cond: Condition | null = null;
    switch (c.field) {
      case "kind":
      case "type": {
        const allowed: readonly string[] = c.field === "kind" ? KINDS : TYPES;
        const list = pick(c.values, (v) => {
          const x = v.trim().toLowerCase();
          return allowed.includes(x) ? x : null;
        });
        if (list.length) cond = { field: c.field, in: list, ...not };
        break;
      }
      case "tag": {
        const list = pick(c.values, (v) => {
          const x = tagNorm(v);
          return tags.has(x) ? x : null;
        });
        if (list.length) cond = { field: "tag", in: list, ...not };
        break;
      }
      case "site": {
        const list = pick(c.values, (v) => {
          const x = normHost(v);
          return x !== null && sites.has(x) ? x : null;
        });
        if (list.length) cond = { field: "site", in: list, ...not };
        break;
      }
      case "collection": {
        const list = pick(c.values, (v) => {
          const x = squash(v).toLowerCase();
          const ref = byRef.get(x);
          const named = byName.get(x);
          // "c2" as the ref of one collection and the name of another: neither is safe to pick.
          if (ref && named !== undefined && named?.id !== ref.id) return null;
          const hit = ref ?? byId.get(x) ?? named ?? null;
          return hit ? hit.id : null;
        });
        if (list.length) cond = { field: "collection", in: list, ...not };
        break;
      }
      case "text": {
        const has = squash(c.text);
        if (chars(has) > MAX_TEXT) drop(has);
        else if (has) cond = { field: "text", has, ...not };
        break;
      }
      case "saved": {
        if (Number.isInteger(c.days) && c.days >= 1) {
          cond = { field: "saved", days: Math.min(c.days, MAX_DAYS), ...not };
        }
        break;
      }
      case "read":
        cond = { field: "read", is: c.read, ...not };
        break;
    }
    if (cond && !when.some((w) => JSON.stringify(w) === JSON.stringify(cond))) {
      when.push(cond);
    }
  }
  if (!when.length || when.length > MAX_CONDITIONS) {
    return { rule: null, unmatched: cleanUnmatched(unmatched) };
  }
  const rule: Rule = { v: 1, match: answer.match, when };
  return {
    rule: validRule(rule) ? rule : null,
    unmatched: cleanUnmatched(unmatched),
  };
}

/** "a", "a or b", "a, b or c", "a, b, c or 2 more". */
function anyOf(values: string[]): string {
  if (values.length === 1) return values[0];
  if (values.length <= 3) {
    return `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;
  }
  return `${values.slice(0, 3).join(", ")} or ${values.length - 3} more`;
}

const short = (s: string, n = 40) =>
  chars(s) <= n ? s : [...s].slice(0, n - 1).join("").replace(PAD, "") + "…";

/**
 * The rule in plain English for the user to confirm, written from the rule (never from the model),
 * at most MAX_SUMMARY characters: "Kind recipe; unread; saved in the last 30 days". Collections go by
 * the names the caller sent.
 */
export function describeRule(rule: Rule, input: RuleInput): string {
  const names = new Map(input.collections.map((c) => [c.id, c.name]));
  const parts = rule.when.map((c): string => {
    const not = c.not === true;
    switch (c.field) {
      case "kind":
        return `kind ${not ? "not " : ""}${anyOf(c.in)}`;
      case "type":
        return `type ${not ? "not " : ""}${anyOf(c.in)}`;
      case "tag":
        return `${not ? "not " : ""}tagged ${anyOf(c.in)}`;
      case "site":
        return `${not ? "not " : ""}from ${anyOf(c.in)}`;
      case "collection":
        return `${not ? "not " : ""}in ${
          anyOf(c.in.map((id) => `"${short(names.get(id) || "Untitled")}"`))
        }`;
      case "text":
        return `${not ? "doesn't mention" : "mentions"} "${short(c.has)}"`;
      case "saved":
        return `${not ? "not " : ""}saved in the last ${
          c.days === 1 ? "day" : `${c.days} days`
        }`;
      case "read":
        return c.is !== not ? "read" : "unread";
    }
  });
  const text = rule.match === "any" && parts.length > 1
    ? `any of: ${parts.join("; ")}`
    : parts.join("; ");
  return cleanSummary(text.charAt(0).toUpperCase() + text.slice(1));
}

/** The summary, one line of at most MAX_SUMMARY characters (cut at a word, with an ellipsis). */
export function cleanSummary(s: string): string {
  const t = squash(s);
  if (chars(t) <= MAX_SUMMARY) return t;
  const cut = [...t].slice(0, MAX_SUMMARY - 1).join("");
  const space = cut.lastIndexOf(" ");
  return (space > 60 ? cut.slice(0, space) : cut).replace(/[ ,;:.-]+$/, "") +
    "…";
}

/** Rounded up to assistant_calls.cost_usd's 6 places (0042), so a cheap call is never logged as $0. */
const up6 = (usd: number) => Math.ceil(usd * 1_000_000 - 1e-9) / 1_000_000;

/** The call's cost: OpenRouter's own, else FALLBACK_PRICE. */
export function callCost(usage: ClaudeUsage): number {
  if (typeof usage.cost_usd === "number" && Number.isFinite(usage.cost_usd)) {
    return up6(usage.cost_usd);
  }
  const usd = (usage.input_tokens * FALLBACK_PRICE.input +
    usage.output_tokens * FALLBACK_PRICE.output) / 1_000_000;
  return up6(usd);
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const cors = corsHeaders(req);
  const json = (status: number, body: unknown) =>
    Response.json(body, { status, headers: cors });
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const caller = await authenticate(req, deps);
  if (!caller) return json(401, { error: "unauthorized" });
  const body = await readBody(req, MAX_BODY);
  if (!body) return json(400, { error: "invalid_body" });
  const input = parseRequest(body);
  if (typeof input === "string") return json(400, { error: input });
  if (!deps.claude) return json(503, { error: "model_not_configured" });

  try {
    const spend = await peek(deps, caller.jwt);
    if (spend.month_usd >= spend.cap_usd) {
      return json(402, { error: "budget_exhausted", ...spend });
    }
  } catch (e) {
    if (e instanceof RpcError) {
      return json(502, { error: "budget_unavailable" });
    }
    throw e;
  }

  let message;
  try {
    message = await deps.claude.create({
      model: deps.model,
      max_tokens: MAX_TOKENS,
      system: SYSTEM,
      // Effort low turns reasoning off on OpenRouter (openrouter.ts); the schema is strict.
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{
        role: "user",
        content: [{ type: "text", text: userText(input) }],
      }],
    });
  } catch (e) {
    console.error("assistant-rule: model failed", (e as Error).name);
    return json(502, { error: "model_unavailable" });
  }
  const cost = callCost(message.usage);
  // The call is paid for: a call the log did not count is never served, or a broken log (an RPC
  // error, a refused row) would hand out calls the monthly cap never sees.
  let spend;
  try {
    spend = await log(deps, caller.jwt, {
      mode: "rule",
      model: deps.model,
      usage: message.usage,
      cost_usd: cost,
      target_kind: "global",
      target_id: null,
    });
  } catch (e) {
    console.error("assistant-rule: log failed", (e as Error).name);
    return json(502, { error: "budget_unavailable" });
  }
  if (message.stop_reason === "refusal") return json(422, { error: "refused" });
  if (message.stop_reason === "max_tokens") {
    return json(502, { error: "model_output_invalid" });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(textOf(message));
  } catch {
    parsed = null;
  }
  const answer = parseAnswer(parsed);
  if (!answer) return json(502, { error: "model_output_invalid" });
  if (!answer.expressible) {
    return json(422, {
      error: "not_a_rule",
      unmatched: cleanUnmatched(answer.unmatched),
    });
  }
  const built = buildRule(answer, input);
  if (!built.rule) {
    return json(422, { error: "not_a_rule", unmatched: built.unmatched });
  }
  return json(200, {
    status: "ok",
    rule: built.rule,
    summary: describeRule(built.rule, input),
    unmatched: built.unmatched,
    model: deps.model,
    cost_usd: cost,
    month_usd: spend.month_usd,
  });
}

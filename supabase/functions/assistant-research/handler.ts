// assistant-research (WP-7.2, SHOP-11): a research report for one item or lot. Claude Opus 5.5 with a
// JSON schema per kind; quick (no search) by default, deep (web search, listing sites blocked) when the
// price or budget is at least DEEP_FROM or the user asks. The answer streams as SSE: status events, then
// one `report` (validated) or `error`. The device writes the research_reports row.

import {
  authenticate,
  json,
  readBody,
  UUID,
} from "../_shared/assistant/auth.ts";
import { costUsd, log, peek } from "../_shared/assistant/budget.ts";
import {
  type Claude,
  type ClaudeMessage,
  MODELS,
  textOf,
} from "../_shared/assistant/claude.ts";
import { webSearchTool } from "../_shared/assistant/policy.ts";
import { type FetchFn, rpc, RpcError } from "../_shared/assistant/rpc.ts";
import { sse } from "../_shared/assistant/sse.ts";
import spec from "./schema.json" with { type: "json" };
import { type ReportKind, system } from "./prompts.ts";

export interface Deps {
  env: { supabaseUrl: string; anonKey: string };
  fetch: FetchFn;
  claude: Claude;
}

/** Deep research only for things worth it: do not spend $10 of effort to save $2 on a $20 item. */
export const DEEP_FROM = 40;
export const MAX_SEARCHES = 12;
const KINDS = new Set(["used", "new", "essential"]);
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

type Context = Record<string, unknown> & {
  target: Record<string, unknown> | null;
};

/** The price the effort is matched to: the budget, else the bid or price. */
export function priceOf(
  context: Context,
  budget: number | null,
): number | null {
  if (budget !== null) return budget;
  const t = context.target ?? {};
  const lot = t.lot as Record<string, unknown> | undefined;
  const item = t.item as Record<string, unknown> | undefined;
  const product = t.product as Record<string, unknown> | undefined;
  const candidates = [
    lot?.observed_current_bid,
    item?.budget,
    product?.price,
    lot?.estimate_high,
  ];
  for (const c of candidates) {
    const n = typeof c === "string" ? Number(c) : c;
    if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function defaultKind(context: Context): ReportKind {
  const t = context.target ?? {};
  if (t.kind === "lot") return "used";
  const item = t.item as Record<string, unknown> | undefined;
  return item?.type === "auction" ? "used" : "new";
}

/** The model's report, checked against the kind's labels and score keys; null when it does not match. */
export function validReport(
  kind: ReportKind,
  value: unknown,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const labels = (spec.labels as Record<string, string[]>)[kind];
  const keys = (spec.keys as Record<string, string[]>)[kind];
  const scores = Array.isArray(v.scores)
    ? v.scores as Record<string, unknown>[]
    : null;
  const num = (x: unknown) =>
    typeof x === "number" && Number.isFinite(x) && x >= 0;
  if (
    !labels.includes(v.label as string) || typeof v.summary !== "string" ||
    !v.summary.trim() ||
    typeof v.body_md !== "string" || !scores || !num(v.est_value_low) ||
    !num(v.est_value_high) ||
    (v.est_value_low as number) > (v.est_value_high as number) ||
    !num(v.suggested_max_bid) ||
    typeof v.currency !== "string" || !Array.isArray(v.sources)
  ) return null;
  const seen = new Set<string>();
  for (const s of scores) {
    if (
      !keys.includes(s.key as string) || seen.has(s.key as string) ||
      !Number.isInteger(s.score) || (s.score as number) < 1 ||
      (s.score as number) > 5 ||
      typeof s.reason !== "string"
    ) return null;
    seen.add(s.key as string);
  }
  if (seen.size !== keys.length) return null;
  return v;
}

/** Web pages the searches returned, as {title, url}, without duplicates. */
export function searchSources(
  message: ClaudeMessage,
): { title: string; url: string }[] {
  const out = new Map<string, string>();
  for (const block of message.content) {
    if (
      block.type !== "web_search_tool_result" || !Array.isArray(block.content)
    ) continue;
    for (
      const r of block.content as {
        type: string;
        url?: string;
        title?: string;
      }[]
    ) {
      if (r.type === "web_search_result" && r.url) {
        out.set(r.url, r.title ?? r.url);
      }
    }
  }
  return [...out].map(([url, title]) => ({ title, url }));
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const caller = await authenticate(req, deps);
  if (!caller) return json(401, { error: "unauthorized" });
  const body = await readBody(req, 4 * 1024 * 1024);
  const target = body?.target as { kind?: unknown; id?: unknown } | undefined;
  if (
    !body || !target || (target.kind !== "item" && target.kind !== "lot") ||
    typeof target.id !== "string" || !UUID.test(target.id)
  ) return json(400, { error: "invalid_target" });
  if (body.kind !== undefined && !KINDS.has(body.kind as string)) {
    return json(400, { error: "invalid_kind" });
  }
  const images = Array.isArray(body.images)
    ? body.images as { media_type?: unknown; data?: unknown }[]
    : [];
  if (
    images.length > 2 ||
    images.some((i) =>
      typeof i?.media_type !== "string" || !IMAGE_TYPES.has(i.media_type) ||
      typeof i.data !== "string"
    )
  ) return json(400, { error: "invalid_image" });
  const budget = typeof body.budget === "number" && body.budget > 0
    ? body.budget
    : null;

  let context: Context;
  try {
    const spend = await peek(deps, caller.jwt);
    if (spend.month_usd >= spend.cap_usd) {
      return json(402, { error: "budget_exhausted", ...spend });
    }
    context = await rpc(deps, caller.jwt, "assistant_context", {
      protocol_version: 2,
      scope: target.kind,
      [`${target.kind}_id`]: target.id,
    }) as Context;
  } catch (e) {
    if (e instanceof RpcError) {
      return json(502, { error: "context_unavailable" });
    }
    throw e;
  }
  if (!context.target) return json(404, { error: "not_found" });

  const kind = (body.kind as ReportKind | undefined) ?? defaultKind(context);
  const price = priceOf(context, budget);
  const deep = body.effort === "deep" ||
    (body.effort !== "quick" && (price ?? 0) >= DEEP_FROM);
  const model = MODELS.research;
  const schema = (spec.schemas as Record<string, unknown>)[kind];
  const facts = {
    ...context,
    server_time: undefined,
    upgrade_required: undefined,
  };
  const content: unknown[] = images.map((i) => ({
    type: "image",
    source: { type: "base64", media_type: i.media_type, data: i.data },
  }));
  content.push({
    type: "text",
    text: `Research this ${
      target.kind === "lot" ? "auction lot" : "item"
    }. Its price or the household's budget: ${
      price ?? "unknown"
    }.\n\nWhat we know (JSON):\n${JSON.stringify(facts)}`,
  });
  const params = {
    model,
    max_tokens: deep ? 32_000 : 8_000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: system(kind, deep),
    output_config: {
      effort: deep ? "high" : "medium",
      format: { type: "json_schema", schema },
    },
    messages: [{ role: "user", content }],
    ...(deep ? { tools: [webSearchTool(MAX_SEARCHES)] } : {}),
  };

  return sse(async (send) => {
    send("status", {
      phase: deep ? "searching" : "writing",
      kind,
      effort: deep ? "deep" : "quick",
      model,
    });
    let message: ClaudeMessage;
    let chars = 0;
    try {
      message = await deps.claude.stream(params, (delta) => {
        if (delta.type === "status") send("status", { phase: delta.status });
        else if ((chars += delta.text.length) % 400 < delta.text.length) {
          send("status", { phase: "writing", chars });
        }
      });
    } catch (e) {
      console.error("assistant-research: claude failed", e);
      send("error", { error: "model_unavailable" });
      return;
    }
    const usage = message.usage as typeof message.usage & {
      server_tool_use?: { web_search_requests?: number };
    };
    const searches = usage.server_tool_use?.web_search_requests ?? 0;
    const cost = costUsd(message.model || model, message.usage, searches);
    await log(deps, caller.jwt, {
      mode: "research",
      model: message.model || model,
      usage: message.usage,
      cost_usd: cost,
      target_kind: target.kind as "item" | "lot",
      target_id: target.id as string,
    }).catch(() => null);
    if (message.stop_reason === "refusal") {
      send("error", { error: "refused", cost_usd: cost });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(textOf(message));
    } catch {
      parsed = null;
    }
    const report = validReport(kind, parsed);
    if (!report) {
      send("error", { error: "model_output_invalid", cost_usd: cost });
      return;
    }
    const sources = new Map<string, string>();
    for (
      const s of [
        ...(report.sources as { title: string; url: string }[]),
        ...searchSources(message),
      ]
    ) {
      if (typeof s?.url === "string" && /^https?:\/\//.test(s.url)) {
        sources.set(s.url, s.title || s.url);
      }
    }
    send("report", {
      ...report,
      sources: [...sources].map(([url, title]) => ({ title, url })),
      kind,
      effort: deep ? "deep" : "quick",
      model: message.model || model,
      input_tokens: message.usage.input_tokens,
      output_tokens: message.usage.output_tokens,
      cost_usd: cost,
    });
  });
}

// Cost of a Claude call and the monthly cap (ADR-0011): the function peeks at the month's spend
// before a call and logs the call after it, both through assistant_log with the caller's JWT.

import type { ClaudeUsage } from "./claude.ts";
import { rpc, type RpcDeps, RpcError } from "./rpc.ts";

/**
 * USD per million tokens. Claude: claude-api reference, cached 2026-10-06; cache reads at 10 %.
 * DeepSeek V4.1 Flash: a typical OpenRouter host's price, not the cheapest. Its 37 hosts
 * (GET /api/v1/models/.../endpoints, read 2026-11-13) range from $0.0507/$0.2028 (the list price)
 * to $3/$12; most charge $0.10-0.30 in and $0.40-1.20 out. Only used when the provider does not
 * report the call's own cost (OpenRouter's usage.cost does), so it can still under-count a call
 * served by one of the dearest hosts.
 */
export const PRICES: Record<
  string,
  { input: number; output: number; cache_read?: number }
> = {
  "claude-haiku-5-5": { input: 0.10, output: 0.50 },
  "claude-opus-5-5": { input: 4.00, output: 20.00 },
  "claude-opus-4-8": { input: 5.00, output: 25.00 },
  "deepseek/deepseek-v4.1-flash": { input: 0.30, output: 1.20 },
};

/**
 * An unknown model that is not Claude: above the cheap models' usual prices, so a missing cost
 * rarely under-counts the budget (a dear model or host still can), and never Opus's (a $0.0002
 * call would be logged as $0.02).
 */
export const FALLBACK_PRICE = { input: 0.5, output: 2.0 };

/** Web search costs $10 per 1,000 searches. */
export const WEB_SEARCH_USD = 0.01;

/**
 * The call's cost in USD: the provider's own (usage.cost_usd, OpenRouter) when it reported one,
 * else computed from PRICES. Not rounded to the log's places: assistant_calls.cost_usd keeps six
 * (0042), and a sub-cent call must not be logged as $0.
 */
export function costUsd(
  model: string,
  usage: ClaudeUsage,
  searches = 0,
): number {
  if (
    typeof usage.cost_usd === "number" && Number.isFinite(usage.cost_usd) &&
    usage.cost_usd >= 0
  ) {
    return usage.cost_usd; // the provider's cost already counts its searches
  }
  const price = PRICES[model] ??
    (model.startsWith("claude-") ? PRICES["claude-opus-5-5"] : FALLBACK_PRICE);
  const cached = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  const input = usage.input_tokens * price.input +
    written * price.input * 1.25 +
    cached * (price.cache_read ?? price.input * 0.1);
  const usd = (input + usage.output_tokens * price.output) / 1_000_000 +
    searches * WEB_SEARCH_USD;
  // Float noise only (0.1 + 0.2): far below the log's 6 places.
  return Math.round(usd * 1e10) / 1e10;
}

export type Spend = { month_usd: number; cap_usd: number };

export async function peek(deps: RpcDeps, jwt: string): Promise<Spend> {
  const r = await rpc(deps, jwt, "assistant_log", {
    protocol_version: 2,
    peek: true,
  });
  return {
    month_usd: Number(r.month_usd ?? 0),
    cap_usd: Number(r.cap_usd ?? 0),
  };
}

export type CallLog = {
  /** rule: assistant-rule (needs assistant_calls_mode_check with 'rule', migration 0041). */
  mode: "tag" | "research" | "chat" | "rule";
  model: string;
  usage: ClaudeUsage;
  cost_usd: number;
  target_kind: "item" | "lot" | "auction" | "global";
  target_id: string | null;
};

/**
 * Writes one assistant_calls row. Returns the month's spend with it. Throws RpcError when the row was
 * not written (an HTTP error, or a reply other than status ok, such as invalid for a mode the
 * database does not know).
 */
export async function log(
  deps: RpcDeps,
  jwt: string,
  call: CallLog,
): Promise<Spend> {
  const r = await rpc(deps, jwt, "assistant_log", {
    protocol_version: 2,
    mode: call.mode,
    model: call.model,
    input_tokens: call.usage.input_tokens +
      (call.usage.cache_read_input_tokens ?? 0) +
      (call.usage.cache_creation_input_tokens ?? 0),
    output_tokens: call.usage.output_tokens,
    cost_usd: call.cost_usd,
    target_kind: call.target_kind,
    target_id: call.target_id,
  });
  if (r.status !== "ok") {
    throw new RpcError(200, JSON.stringify({ status: r.status }));
  }
  return {
    month_usd: Number(r.month_usd ?? 0),
    cap_usd: Number(r.cap_usd ?? 0),
  };
}

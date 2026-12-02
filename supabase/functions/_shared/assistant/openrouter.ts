// The Claude interface over OpenRouter's chat completions API (WP-10.45), so a function written
// for the Messages API can run on a cheaper model. Only `create` is supported, with the parts the
// title job sends: a system prompt, user text and base64 images, max_tokens, and
// output_config.format json_schema (sent as a strict response_format). The answer comes back as a
// ClaudeMessage with one text block; usage carries OpenRouter's own cost of the call.
//
// Providers that may train on the data are excluded (provider.data_collection = "deny"), and only
// providers that honor every parameter are used (require_parameters), so the JSON schema holds.
// The answer names the host that served it (`provider`, kept on the ClaudeMessage so the call log
// can tie a bad answer to a host). No provider `order` is set: OpenRouter's routing docs
// (checked 2026-11-13) support one, but nothing yet says which host to prefer.

import type { Claude, ClaudeMessage, ClaudeParams } from "./claude.ts";
import { ClaudeError, CREATE_TIMEOUT_MS } from "./claude_http.ts";
import type { FetchFn } from "./rpc.ts";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
/** The default title model: DeepSeek V4.1 Flash (text and images, structured outputs). */
export const OPENROUTER_TITLE_MODEL = "deepseek/deepseek-v4.1-flash";

type Block = { type: string; [key: string]: unknown };

/** A Messages API content block as a chat completions content part. */
function part(block: Block): Record<string, unknown> | null {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "image") {
    const src = block.source as
      | { type?: string; media_type?: string; data?: string }
      | undefined;
    if (src?.type !== "base64" || !src.data) return null;
    return {
      type: "image_url",
      image_url: { url: `data:${src.media_type};base64,${src.data}` },
    };
  }
  return null;
}

/** The chat completions body for a Messages API request. */
export function toChat(params: ClaudeParams): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (typeof params.system === "string" && params.system) {
    messages.push({ role: "system", content: params.system });
  }
  for (const m of params.messages as { role: string; content: unknown }[]) {
    const content = typeof m.content === "string"
      ? m.content
      : (m.content as Block[]).map(part).filter((p) => p !== null);
    messages.push({ role: m.role, content });
  }
  const body: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.max_tokens,
    messages,
    usage: { include: true },
    provider: { data_collection: "deny", require_parameters: true },
  };
  if (typeof params.temperature === "number") {
    body.temperature = params.temperature;
  }
  // Effort low (the title job) turns reasoning off: the same answers, a tenth of the output tokens.
  const effort = (params.output_config as { effort?: string } | undefined)
    ?.effort;
  if (effort === "low") body.reasoning = { enabled: false };
  const format = (params.output_config as
    | { format?: { type?: string; schema?: unknown } }
    | undefined)?.format;
  if (format?.type === "json_schema") {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "answer", strict: true, schema: format.schema },
    };
  }
  return body;
}

const STOP: Record<string, string> = {
  stop: "end_turn",
  length: "max_tokens",
  content_filter: "refusal",
  tool_calls: "tool_use",
};

/** A chat completions answer as a ClaudeMessage; throws ClaudeError for an error answer. */
export function fromChat(json: unknown): ClaudeMessage {
  const r = (json ?? {}) as {
    id?: string;
    model?: string;
    provider?: string;
    error?: { code?: number; message?: string };
    choices?: {
      finish_reason?: string | null;
      message?: { content?: string | null; refusal?: string | null };
    }[];
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      cost?: number;
    };
  };
  if (r.error || !r.choices?.length) {
    const code = typeof r.error?.code === "number" ? r.error.code : 502;
    throw new ClaudeError(code, JSON.stringify(r.error ?? r).slice(0, 2000));
  }
  const choice = r.choices[0];
  const refused = !!choice.message?.refusal;
  return {
    id: r.id ?? "",
    model: r.model ?? "",
    content: [{ type: "text", text: choice.message?.content ?? "" }],
    stop_reason: refused
      ? "refusal"
      : STOP[choice.finish_reason ?? ""] ?? choice.finish_reason ?? null,
    provider: typeof r.provider === "string" && r.provider
      ? r.provider.slice(0, 100)
      : null,
    usage: {
      input_tokens: r.usage?.prompt_tokens ?? 0,
      output_tokens: r.usage?.completion_tokens ?? 0,
      cost_usd: typeof r.usage?.cost === "number" ? r.usage.cost : undefined,
    },
  };
}

export function openRouterClaude(
  apiKey: string,
  fetchFn: FetchFn = fetch,
  options: { timeoutMs?: number } = {},
): Claude {
  return {
    async create(params) {
      const res = await fetchFn(OPENROUTER_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "x-title": "Saver",
        },
        body: JSON.stringify(toChat(params)),
        signal: AbortSignal.timeout(options.timeoutMs ?? CREATE_TIMEOUT_MS),
      });
      const text = await res.text();
      if (!res.ok) throw new ClaudeError(res.status, text);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ClaudeError(502, text.slice(0, 2000));
      }
      return fromChat(json);
    },
    stream() {
      return Promise.reject(
        new Error("openrouter: streaming is not supported"),
      );
    },
  };
}

// The part of the Claude Messages API the assistant functions use (ADR-0011). index.ts of each
// function wires it to claude_http.ts; tests inject fakes, so no test calls the API.

export type ClaudeUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  /** The call's cost as the provider reported it (OpenRouter, WP-10.45); else it is computed. */
  cost_usd?: number;
};

/** Content blocks the functions read; other block types pass through untouched. */
export type ClaudeBlock =
  | { type: "text"; text: string; citations?: unknown[] | null }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | {
    type: "web_search_tool_result";
    tool_use_id: string;
    content: { type: string; url?: string; title?: string }[] | {
      type: string;
      error_code?: string;
    };
  }
  | { type: string; [key: string]: unknown };

export type ClaudeMessage = {
  id: string;
  model: string;
  content: ClaudeBlock[];
  stop_reason: string | null;
  /** The host that served the call, when the API names it (OpenRouter's `provider`, R3). */
  provider?: string | null;
  stop_details?:
    | { category?: string | null; explanation?: string | null }
    | null;
  usage: ClaudeUsage;
};

/** A request body for POST /v1/messages (beta endpoint), as plain JSON. */
export type ClaudeParams = Record<string, unknown> & {
  model: string;
  max_tokens: number;
  messages: unknown[];
  /** Sampling temperature (0 to 1); the provider's default when absent. */
  temperature?: number;
};

/** A text delta while a response streams (research and chat show progress). */
export type ClaudeDelta = { type: "text"; text: string } | {
  type: "status";
  status: "searching" | "writing";
};

export interface Claude {
  /** One complete response. */
  create(params: ClaudeParams): Promise<ClaudeMessage>;
  /** Streams the response (long outputs); `onDelta` sees text as it arrives. */
  stream(
    params: ClaudeParams,
    onDelta: (delta: ClaudeDelta) => void,
  ): Promise<ClaudeMessage>;
}

export const MODELS = {
  /** Bulk tagging of lots and items. */
  tag: "claude-haiku-5-5",
  /** Research reports and chat. */
  research: "claude-opus-5-5",
  chat: "claude-opus-5-5",
} as const;

/** The text of a response's text blocks, in order. */
export function textOf(message: ClaudeMessage): string {
  return message.content.filter((b): b is { type: "text"; text: string } =>
    b.type === "text"
  ).map((b) => b.text).join("");
}

// The Claude interface over raw HTTP to POST /v1/messages (ADR-0011). The Anthropic SDK is an
// npm package, and an npm: import makes Deno rewrite the repository's pnpm workspace into
// package.json (WP-6.4 build note), so the functions use fetch and parse the SSE stream here.

import type {
  Claude,
  ClaudeBlock,
  ClaudeDelta,
  ClaudeMessage,
  ClaudeParams,
} from "./claude.ts";
import type { FetchFn } from "./rpc.ts";

export const API_URL = "https://api.anthropic.com/v1/messages";
export const API_VERSION = "2023-06-01";
/** A one-shot request gives up after this (WP-10.38 review); a stream (research, chat) has no cap. */
export const CREATE_TIMEOUT_MS = 40_000;

export class ClaudeError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`Claude API HTTP ${status}: ${body.slice(0, 300)}`);
  }
}

/** `params.betas` becomes the anthropic-beta header; the rest is the JSON body. */
function request(params: ClaudeParams, apiKey: string, stream: boolean) {
  const { betas, ...body } = params as ClaudeParams & { betas?: string[] };
  const headers: Record<string, string> = {
    "x-api-key": apiKey,
    "anthropic-version": API_VERSION,
    "content-type": "application/json",
  };
  if (betas?.length) headers["anthropic-beta"] = betas.join(",");
  return {
    method: "POST",
    headers,
    body: JSON.stringify(stream ? { ...body, stream: true } : body),
  };
}

export function httpClaude(
  apiKey: string,
  fetchFn: FetchFn = fetch,
  options: { timeoutMs?: number } = {},
): Claude {
  return {
    async create(params) {
      const res = await fetchFn(API_URL, {
        ...request(params, apiKey, false),
        signal: AbortSignal.timeout(options.timeoutMs ?? CREATE_TIMEOUT_MS),
      });
      const text = await res.text();
      if (!res.ok) throw new ClaudeError(res.status, text);
      return JSON.parse(text) as ClaudeMessage;
    },
    async stream(params, onDelta) {
      const res = await fetchFn(API_URL, request(params, apiKey, true));
      if (!res.ok || !res.body) {
        throw new ClaudeError(res.status, await res.text());
      }
      return await readStream(res.body, onDelta);
    },
  };
}

type Event = Record<string, unknown> & { type: string };

/** Builds the final message from the SSE events of a streamed response. */
export async function readStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: ClaudeDelta) => void,
): Promise<ClaudeMessage> {
  let message: ClaudeMessage | null = null;
  const blocks: ClaudeBlock[] = [];
  const partial: Record<number, string> = {};
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (event: Event) => {
    switch (event.type) {
      case "message_start":
        message = event.message as ClaudeMessage;
        break;
      case "content_block_start": {
        const block = { ...(event.content_block as ClaudeBlock) };
        blocks[event.index as number] = block;
        if (block.type === "server_tool_use") {
          onDelta({ type: "status", status: "searching" });
        }
        break;
      }
      case "content_block_delta": {
        const index = event.index as number;
        const delta = event.delta as Record<string, string> & { type: string };
        const block = blocks[index] as Record<string, unknown>;
        if (delta.type === "text_delta") {
          block.text = String(block.text ?? "") + delta.text;
          onDelta({ type: "text", text: delta.text });
        } else if (delta.type === "input_json_delta") {
          partial[index] = (partial[index] ?? "") + delta.partial_json;
        } else if (delta.type === "thinking_delta") {
          block.thinking = String(block.thinking ?? "") + delta.thinking;
        } else if (delta.type === "signature_delta") {
          block.signature = delta.signature;
        } else if (delta.type === "citations_delta") {
          block.citations = [
            ...(block.citations as unknown[] ?? []),
            (delta as unknown as { citation: unknown }).citation,
          ];
        }
        break;
      }
      case "content_block_stop": {
        const index = event.index as number;
        if (partial[index] !== undefined) {
          (blocks[index] as Record<string, unknown>).input = partial[index]
            ? JSON.parse(partial[index])
            : {};
        }
        break;
      }
      case "message_delta": {
        const delta = event.delta as Record<string, unknown>;
        if (message) {
          message.stop_reason = (delta.stop_reason as string) ??
            message.stop_reason;
          if (delta.stop_details) {
            message.stop_details = delta
              .stop_details as ClaudeMessage["stop_details"];
          }
          message.usage = { ...message.usage, ...(event.usage as object) };
        }
        break;
      }
      case "error":
        throw new ClaudeError(500, JSON.stringify(event.error));
    }
  };
  const reader = body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((
        l,
      ) => l.slice(5).trimStart()).join("\n");
      if (data) handle(JSON.parse(data) as Event);
    }
    if (done) break;
  }
  if (!message) {
    throw new ClaudeError(502, "the stream ended before message_start");
  }
  const final = message as ClaudeMessage;
  final.content = blocks.filter(Boolean);
  return final;
}

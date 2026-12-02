// The SSE reader of claude_http.ts against a recorded-shape stream (no network).
import { assertEquals } from "../assert.ts";
import { CREATE_TIMEOUT_MS, httpClaude, readStream } from "./claude_http.ts";

const sse = (events: unknown[]) =>
  new Response(
    events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join(""),
  ).body!;

Deno.test("readStream builds the message from SSE events", async () => {
  const deltas: unknown[] = [];
  const message = await readStream(
    sse([
      {
        type: "message_start",
        message: {
          id: "m1",
          model: "claude-opus-5-5",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "sig" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "server_tool_use",
          id: "s1",
          name: "web_search",
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"query":' },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '"rattan"}' },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "Hel" },
      },
      { type: "ping" },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "lo" },
      },
      { type: "content_block_stop", index: 2 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 42 },
      },
      { type: "message_stop" },
    ]),
    (d) => deltas.push(d),
  );
  assertEquals(message.stop_reason, "end_turn");
  assertEquals(message.usage, { input_tokens: 10, output_tokens: 42 });
  assertEquals(message.content, [
    { type: "thinking", thinking: "", signature: "sig" },
    {
      type: "server_tool_use",
      id: "s1",
      name: "web_search",
      input: { query: "rattan" },
    },
    { type: "text", text: "Hello" },
  ]);
  assertEquals(deltas, [
    { type: "status", status: "searching" },
    { type: "text", text: "Hel" },
    { type: "text", text: "lo" },
  ]);
});

Deno.test("httpClaude sends the key, version and betas as headers", async () => {
  let seen: RequestInit | undefined;
  const claude = httpClaude("sk-test", (_url, init) => {
    seen = init;
    return Promise.resolve(
      Response.json({
        id: "m",
        model: "x",
        content: [],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
  await claude.create({
    model: "claude-opus-5-5",
    max_tokens: 10,
    messages: [],
    betas: ["server-side-fallback-2026-07-01"],
  });
  const headers = seen!.headers as Record<string, string>;
  assertEquals(headers["x-api-key"], "sk-test");
  assertEquals(headers["anthropic-version"], "2023-06-01");
  assertEquals(headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assertEquals(JSON.parse(String(seen!.body)).betas, undefined);
});

Deno.test("create gives up after its timeout (40 s unless set); stream has none", async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  const fetchFn = (_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    return Promise.resolve(Response.json({ id: "m", content: [] }));
  };
  await httpClaude("k", fetchFn).create({
    model: "claude-haiku-5-5",
    max_tokens: 10,
    messages: [],
  });
  assertEquals(signals[0] instanceof AbortSignal, true);
  assertEquals(CREATE_TIMEOUT_MS, 40_000);
  const hung = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))
    );
  let name = "";
  try {
    await httpClaude("k", hung, { timeoutMs: 20 }).create({
      model: "claude-haiku-5-5",
      max_tokens: 10,
      messages: [],
    });
  } catch (e) {
    name = (e as Error).name;
  }
  assertEquals(name, "TimeoutError");
});

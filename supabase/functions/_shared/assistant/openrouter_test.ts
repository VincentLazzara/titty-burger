// deno:openrouter (WP-10.45): the Messages API request as a chat completions body, and the answer
// back as a ClaudeMessage. No network.
import { assert, assertEquals } from "../assert.ts";
import { ClaudeError } from "./claude_http.ts";
import { fromChat, openRouterClaude, toChat } from "./openrouter.ts";

const PARAMS = {
  model: "deepseek/deepseek-v4.1-flash",
  max_tokens: 2000,
  system: "Name things.",
  output_config: {
    effort: "low",
    format: { type: "json_schema", schema: { type: "object" } },
  },
  messages: [{
    role: "user",
    content: [
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "AAAA" },
      },
      { type: "text", text: "Kind: a web page" },
    ],
  }],
};

Deno.test("a Messages API request becomes a chat completions body", () => {
  const body = toChat(PARAMS);
  assertEquals(body.messages, [
    { role: "system", content: "Name things." },
    {
      role: "user",
      content: [
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        { type: "text", text: "Kind: a web page" },
      ],
    },
  ]);
  assertEquals(body.response_format, {
    type: "json_schema",
    json_schema: { name: "answer", strict: true, schema: { type: "object" } },
  });
  assertEquals(
    body.reasoning,
    { enabled: false },
    "effort low turns reasoning off",
  );
  assertEquals(body.provider, {
    data_collection: "deny",
    require_parameters: true,
  });
  assertEquals(body.max_tokens, 2000);
});

Deno.test("the answer becomes a ClaudeMessage with the provider's cost", () => {
  const m = fromChat({
    id: "gen-1",
    model: "deepseek/deepseek-v4.1-flash",
    choices: [{ finish_reason: "stop", message: { content: '{"title":"x"}' } }],
    usage: { prompt_tokens: 700, completion_tokens: 50, cost: 0.0001 },
  });
  assertEquals(m.stop_reason, "end_turn");
  assertEquals(m.content, [{ type: "text", text: '{"title":"x"}' }]);
  assertEquals(m.usage, {
    input_tokens: 700,
    output_tokens: 50,
    cost_usd: 0.0001,
  });
  assertEquals(
    fromChat({
      choices: [{ finish_reason: "content_filter", message: { content: "" } }],
    })
      .stop_reason,
    "refusal",
  );
});

Deno.test("an error answer is a ClaudeError with its status", async () => {
  const c = openRouterClaude(
    "k",
    () =>
      Promise.resolve(
        new Response(
          '{"error":{"code":402,"message":"Insufficient credits"}}',
          {
            status: 402,
          },
        ),
      ),
  );
  const e = await c.create(PARAMS).then(() => null, (err) => err);
  assert(e instanceof ClaudeError, "a ClaudeError");
  assertEquals(e.status, 402);
  try {
    fromChat({ error: { code: 429, message: "rate limited" } });
  } catch (err) {
    assertEquals((err as ClaudeError).status, 429);
  }
});

Deno.test("a temperature is passed through, and the serving host comes back (R1, R3)", () => {
  assertEquals(toChat({ ...PARAMS, temperature: 0.2 }).temperature, 0.2);
  assertEquals(toChat(PARAMS).temperature, undefined, "the default otherwise");
  assertEquals(
    (toChat(PARAMS).provider as Record<string, unknown>).order,
    undefined,
    "no host is preferred yet",
  );
  const m = fromChat({
    provider: "Reka",
    choices: [{ finish_reason: "stop", message: { content: "{}" } }],
    usage: { prompt_tokens: 6, completion_tokens: 2, cost: 2e-6 },
  });
  assertEquals(m.provider, "Reka");
  assertEquals(m.usage.cost_usd, 2e-6, "a sub-cent cost is kept as reported");
  assertEquals(
    fromChat({ choices: [{ finish_reason: "stop", message: { content: "" } }] })
      .provider,
    null,
  );
});

// deno:budget: the cost of a call. No network.
import { assertEquals } from "../assert.ts";
import { costUsd, FALLBACK_PRICE, PRICES } from "./budget.ts";

Deno.test("the provider's own cost wins, unrounded", () => {
  assertEquals(
    costUsd("deepseek/deepseek-v4.1-flash", {
      input_tokens: 900,
      output_tokens: 60,
      cost_usd: 0.00017,
    }),
    0.00017,
  );
  assertEquals(
    costUsd("claude-opus-5-5", {
      input_tokens: 1,
      output_tokens: 1,
      cost_usd: 0,
    }),
    0,
    "a free call is free",
  );
});

Deno.test("DeepSeek V4.1 Flash at a typical host's price when no cost is reported", () => {
  assertEquals(PRICES["deepseek/deepseek-v4.1-flash"].input, 0.30);
  assertEquals(
    costUsd("deepseek/deepseek-v4.1-flash", {
      input_tokens: 1000,
      output_tokens: 100,
    }),
    0.00042,
    "not rounded to the log's old 4 places (0.0004)",
  );
  assertEquals(
    costUsd("deepseek/deepseek-v4.1-flash", {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 1_000_000,
    }),
    0.03,
    "cache reads at 10 %",
  );
});

Deno.test("an unknown model is never priced as Opus unless it is Claude", () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000 };
  assertEquals(
    costUsd("some-lab/new-model", usage),
    FALLBACK_PRICE.input + FALLBACK_PRICE.output,
  );
  assertEquals(
    costUsd("claude-next-1", usage),
    PRICES["claude-opus-5-5"].input + PRICES["claude-opus-5-5"].output,
    "an unknown Claude model errs high",
  );
  assertEquals(
    costUsd("claude-haiku-5-5", { input_tokens: 1200, output_tokens: 150 }),
    0.000195,
  );
});

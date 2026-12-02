// deno:assistant-research (WP-7.2). GoTrue, PostgREST and Claude are fakes; no network.
import { assert, assertEquals } from "../_shared/assert.ts";
import type {
  Claude,
  ClaudeMessage,
  ClaudeParams,
} from "../_shared/assistant/claude.ts";
import { BLOCKED_DOMAINS } from "../_shared/assistant/policy.ts";
import { parseEvents } from "../_shared/assistant/sse.ts";
import { DEEP_FROM, handle, validReport } from "./handler.ts";

const LOT = "0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c7d";
const USED = {
  label: "pass",
  summary: "Shovel mirrors like this come up every week. Let it go above $60.",
  scores: [
    "fit_for_us",
    "visual_weight",
    "scarcity",
    "condition_risk",
    "price_vs_comps",
    "logistics",
  ].map((key) => ({
    key,
    score: key === "scarcity" ? 1 : 3,
    reason: "Because.",
  })),
  body_md: "## Plentiful",
  est_value_low: 40,
  est_value_high: 60,
  suggested_max_bid: 55,
  currency: "USD",
  sources: [{ title: "Sold mirror", url: "https://example.com/sold" }],
};

type Seen = {
  claude: ClaudeParams[];
  rpc: { name: string; p: Record<string, unknown> }[];
};

function deps(
  opts: {
    bid?: number;
    answer?: unknown;
    fail?: boolean;
    target?: boolean;
    month?: number;
  } = {},
  seen: Seen = { claude: [], rpc: [] },
) {
  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/auth/v1/user")) {
      return Promise.resolve(Response.json({ id: "u1" }));
    }
    const name = url.split("/rpc/")[1];
    const p = JSON.parse(String(init?.body)).p;
    seen.rpc.push({ name, p });
    if (name === "assistant_log") {
      return Promise.resolve(
        Response.json({ month_usd: opts.month ?? 0, cap_usd: 20 }),
      );
    }
    if (name === "assistant_context") {
      return Promise.resolve(Response.json({
        target: opts.target === false ? null : {
          kind: "lot",
          lot: {
            id: LOT,
            title: "Shovel mirror",
            observed_current_bid: opts.bid ?? 25,
          },
        },
        auction: { house: "Laughlin" },
        sold_comps: [{ title: "Shovel mirror", final_bid: "35.00" }],
        past_purchases: [],
        profile: { profile_md: "Mid-century, walnut." },
      }));
    }
    return Promise.resolve(new Response("x", { status: 500 }));
  };
  const claude: Claude = {
    create() {
      throw new Error("not used");
    },
    stream(params, onDelta) {
      seen.claude.push(params);
      if (opts.fail) return Promise.reject(new Error("connection reset"));
      onDelta({ type: "status", status: "searching" });
      const text = JSON.stringify(opts.answer ?? USED);
      onDelta({ type: "text", text });
      const message: ClaudeMessage = {
        id: "m",
        model: "claude-opus-5-5",
        stop_reason: "end_turn",
        content: [
          {
            type: "web_search_tool_result",
            tool_use_id: "s1",
            content: [{
              type: "web_search_result",
              url: "https://comps.example/1",
              title: "Comp 1",
            }],
          },
          { type: "text", text },
        ],
        usage: {
          input_tokens: 5000,
          output_tokens: 900,
          server_tool_use: { web_search_requests: 3 },
        } as ClaudeMessage["usage"],
      };
      return Promise.resolve(message);
    },
  };
  return {
    env: { supabaseUrl: "https://stack.test", anonKey: "anon" },
    fetch,
    claude,
  };
}

const request = (body: Record<string, unknown>) =>
  new Request("https://fn.test/assistant-research", {
    method: "POST",
    headers: { authorization: "Bearer jwt" },
    body: JSON.stringify(body),
  });
const lot = (extra: Record<string, unknown> = {}) => ({
  target: { kind: "lot", id: LOT },
  ...extra,
});

async function events(res: Response) {
  assertEquals(res.headers.get("content-type"), "text/event-stream");
  return parseEvents(await res.text());
}

Deno.test("a cheap lot gets a quick report: no web search, medium effort", async () => {
  const seen: Seen = { claude: [], rpc: [] };
  const evs = await events(
    await handle(request(lot()), deps({ bid: 25 }, seen)),
  );
  const params = seen.claude[0];
  assertEquals(params.tools, undefined);
  assertEquals((params.output_config as { effort: string }).effort, "medium");
  assertEquals(params.model, "claude-opus-5-5");
  assertEquals(params.fallbacks, "default");
  assertEquals(params.betas, ["server-side-fallback-2026-07-01"]);
  assertEquals(evs[0].event, "status");
  const report = evs.find((e) => e.event === "report")?.data as Record<
    string,
    unknown
  >;
  assertEquals(report.label, "pass");
  assertEquals(report.effort, "quick");
  assertEquals(report.kind, "used");
  assertEquals(report.sources, [
    { title: "Sold mirror", url: "https://example.com/sold" },
    { title: "Comp 1", url: "https://comps.example/1" },
  ]);
  assert((report.cost_usd as number) > 0.03, "searches are billed");
  assertEquals(seen.rpc.map((r) => r.name), [
    "assistant_log",
    "assistant_context",
    "assistant_log",
  ]);
  assertEquals(seen.rpc[1].p, {
    protocol_version: 2,
    scope: "lot",
    lot_id: LOT,
  });
});

Deno.test("a lot worth the effort gets deep research with every listing site blocked", async () => {
  const seen: Seen = { claude: [], rpc: [] };
  await (await handle(request(lot()), deps({ bid: DEEP_FROM }, seen))).text();
  const tools = seen.claude[0].tools as Record<string, unknown>[];
  assertEquals(tools.length, 1);
  assertEquals(tools[0].type, "web_search_20260209");
  assertEquals(tools[0].max_uses, 12);
  assertEquals(tools[0].blocked_domains, BLOCKED_DOMAINS);
  for (
    const d of [
      "hibid.com",
      "amazon.com",
      "proxibid.com",
      "liveauctioneers.com",
    ]
  ) {
    assert(BLOCKED_DOMAINS.includes(d), d);
  }
  assertEquals(
    (seen.claude[0].output_config as { effort: string }).effort,
    "high",
  );
  // The user can force either way.
  const forced: Seen = { claude: [], rpc: [] };
  await (await handle(
    request(lot({ effort: "quick" })),
    deps({ bid: 500 }, forced),
  )).text();
  assertEquals(forced.claude[0].tools, undefined);
  const budgeted: Seen = { claude: [], rpc: [] };
  await (await handle(
    request(lot({ budget: 150 })),
    deps({ bid: 5 }, budgeted),
  )).text();
  assert(Array.isArray(budgeted.claude[0].tools), "the budget sets the effort");
});

Deno.test("refuses without a user, over the cap, and for an unknown target", async () => {
  const noAuth = new Request("https://fn.test", { method: "POST", body: "{}" });
  assertEquals((await handle(noAuth, deps())).status, 401);
  assertEquals((await handle(request(lot()), deps({ month: 25 }))).status, 402);
  assertEquals(
    (await handle(request(lot()), deps({ target: false }))).status,
    404,
  );
  assertEquals(
    (await handle(request({ target: { kind: "lot", id: "x" } }), deps()))
      .status,
    400,
  );
  assertEquals(
    (await handle(request(lot({ kind: "antique" })), deps())).status,
    400,
  );
});

Deno.test("an invalid or wrong-kind report is an error event, never a report", async () => {
  for (
    const answer of [
      "not json",
      { ...USED, label: "buy" },
      { ...USED, scores: USED.scores.slice(1) },
      { ...USED, est_value_low: 90 },
    ]
  ) {
    const evs = await events(await handle(request(lot()), deps({ answer })));
    assertEquals(evs.at(-1)?.event, "error");
    assertEquals(
      (evs.at(-1)?.data as { error: string }).error,
      "model_output_invalid",
    );
    assert(!evs.some((e) => e.event === "report"));
  }
});

Deno.test("a failure mid-stream ends with an error event", async () => {
  const evs = await events(await handle(request(lot()), deps({ fail: true })));
  assertEquals(evs.at(-1), {
    event: "error",
    data: { error: "model_unavailable" },
  });
});

Deno.test("score keys follow the kind", () => {
  const essential = {
    ...USED,
    label: "generic_fine",
    scores: [
      "effectiveness",
      "generic_substitute",
      "brand_premium",
      "review_consensus",
    ].map((key) => ({
      key,
      score: 2,
      reason: "r",
    })),
    suggested_max_bid: 0,
  };
  assert(validReport("essential", essential) !== null);
  assertEquals(validReport("used", essential), null);
});

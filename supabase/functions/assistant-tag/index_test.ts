// deno:assistant-tag (WP-6.4). GoTrue, PostgREST and Claude are fakes; no network.
import { assert, assertEquals } from "../_shared/assert.ts";
import type {
  Claude,
  ClaudeMessage,
  ClaudeParams,
} from "../_shared/assistant/claude.ts";
import { costUsd } from "../_shared/assistant/budget.ts";
import { handle, validAttributes } from "./handler.ts";

const env = { supabaseUrl: "https://stack.test", anonKey: "anon" };
const LOT = "0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c7d";
const GOOD = {
  category: "Side Table",
  room: "living",
  style: ["Mid-Century", "mid-century", "modern"],
  finish: ["walnut"],
  color: ["brown"],
  visual_weight: 2,
  rug: { is_rug: false, round: false, size_text: "", pattern_complexity: 1 },
  junk: false,
  wish_suggested: false,
  confidence: 0.912,
};

type Seen = { rpc: Record<string, unknown>[]; claude: ClaudeParams[] };

function deps(opts: {
  month?: number;
  answer?: unknown;
  stop?: string;
  user?: boolean;
} = {}, seen: Seen = { rpc: [], claude: [] }) {
  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/auth/v1/user")) {
      return Promise.resolve(
        opts.user === false
          ? new Response("{}", { status: 401 })
          : Response.json({ id: "user-1" }),
      );
    }
    if (url.endsWith("/rest/v1/rpc/assistant_log")) {
      const p = JSON.parse(String(init?.body)).p;
      seen.rpc.push(p);
      assertEquals(
        (init?.headers as Record<string, string>).authorization,
        "Bearer user-jwt",
        "PostgREST gets the caller's JWT, never a service key",
      );
      const month = opts.month ?? 0;
      return Promise.resolve(Response.json({
        status: "ok",
        month_usd: p.peek ? month : month + Number(p.cost_usd),
        cap_usd: 20,
      }));
    }
    return Promise.resolve(new Response("unexpected", { status: 500 }));
  };
  const claude: Claude = {
    create(params) {
      seen.claude.push(params);
      const message: ClaudeMessage = {
        id: "msg_1",
        model: params.model,
        stop_reason: opts.stop ?? "end_turn",
        content: [{
          type: "text",
          text: typeof opts.answer === "string"
            ? opts.answer
            : JSON.stringify(opts.answer ?? GOOD),
        }],
        usage: { input_tokens: 1200, output_tokens: 150 },
      };
      return Promise.resolve(message);
    },
    stream() {
      throw new Error("not used");
    },
  };
  return { env, fetch, claude, now: () => new Date("2026-10-16T12:00:00Z") };
}

const request = (body: unknown, auth = true) =>
  new Request("https://fn.test/assistant-tag", {
    method: "POST",
    headers: auth ? { authorization: "Bearer user-jwt" } : {},
    body: JSON.stringify(body),
  });

const lot = (extra: Record<string, unknown> = {}) => ({
  target: { kind: "lot", id: LOT },
  title: "Walnut side table",
  description: "Mid century, some wear",
  site_category: "Furniture > Tables",
  price: 40,
  currency: "USD",
  images: [{ media_type: "image/jpeg", data: "AAAA" }],
  ...extra,
});

Deno.test("refuses a request without a valid user", async () => {
  assertEquals((await handle(request(lot(), false), deps())).status, 401);
  assertEquals(
    (await handle(request(lot()), deps({ user: false }))).status,
    401,
  );
});

Deno.test("answers 402 over the monthly cap without calling Claude", async () => {
  const seen: Seen = { rpc: [], claude: [] };
  const res = await handle(request(lot()), deps({ month: 20 }, seen));
  assertEquals(res.status, 402);
  assertEquals((await res.json()).error, "budget_exhausted");
  assertEquals(seen.claude.length, 0);
  assertEquals(seen.rpc, [{ protocol_version: 2, peek: true }]);
});

Deno.test("refuses image URLs on listing sites (device-side reads only)", async () => {
  const seen: Seen = { rpc: [], claude: [] };
  for (
    const url of [
      "https://cdn.hibid.com/img.axd?id=1",
      "https://m.media-amazon.com/images/I/x.jpg".replace(
        "m.media-amazon.com",
        "images.amazon.com",
      ),
      "https://www.proxibid.com/a.jpg",
    ]
  ) {
    const res = await handle(
      request(lot({ images: [], image_urls: [url] })),
      deps({}, seen),
    );
    assertEquals(res.status, 400, url);
    assertEquals((await res.json()).error, "listing_image_url", url);
  }
  assertEquals(seen.claude.length, 0);
});

Deno.test("validates input: target, images, empty listings", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [lot({ target: { kind: "lot", id: "nope" } }), "invalid_target"],
    [
      lot({ images: [{ media_type: "image/tiff", data: "AAAA" }] }),
      "invalid_image",
    ],
    [
      lot({
        images: [1, 2, 3].map(() => ({ media_type: "image/png", data: "AA" })),
      }),
      "too_many_images",
    ],
    [{ target: { kind: "item", id: LOT } }, "empty_listing"],
  ];
  for (const [body, error] of cases) {
    const res = await handle(request(body), deps());
    assertEquals(res.status, 400, error);
    assertEquals((await res.json()).error, error);
  }
});

Deno.test("tags a lot with Haiku, a JSON schema, the images, and logs the cost", async () => {
  const seen: Seen = { rpc: [], claude: [] };
  const res = await handle(request(lot()), deps({ month: 1 }, seen));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.attributes, {
    category: "side table",
    room: "living",
    style: ["mid-century", "modern"],
    finish: ["walnut"],
    color: ["brown"],
    visual_weight: 2,
    junk: false,
    wish_suggested: false,
    confidence: 0.91,
    model: "claude-haiku-5-5",
    tagged_at: "2026-10-16T12:00:00.000Z",
  });
  const params = seen.claude[0];
  assertEquals(params.model, "claude-haiku-5-5");
  const config = params.output_config as {
    effort: string;
    format: { type: string };
  };
  assertEquals(config.format.type, "json_schema");
  const content =
    (params.messages[0] as { content: { type: string }[] }).content;
  assertEquals(content.map((c) => c.type), ["image", "text"]);
  const logged = seen.rpc[1];
  assertEquals(logged.mode, "tag");
  assertEquals(logged.target_kind, "lot");
  assertEquals(logged.target_id, LOT);
  assertEquals(
    logged.cost_usd,
    costUsd("claude-haiku-5-5", { input_tokens: 1200, output_tokens: 150 }),
  );
  assertEquals(body.month_usd, 1 + Number(logged.cost_usd));
});

Deno.test("a rug keeps its rug values", () => {
  const out = validAttributes({
    ...GOOD,
    category: "rug",
    rug: {
      is_rug: true,
      round: true,
      size_text: "8 ft round",
      pattern_complexity: 4,
    },
  });
  assertEquals(out?.rug, {
    round: true,
    size_text: "8 ft round",
    pattern_complexity: 4,
  });
});

Deno.test("malformed or refused model output is an error, never stored", async () => {
  for (
    const answer of [
      "not json",
      { ...GOOD, room: "garage" },
      { ...GOOD, visual_weight: 9 },
      { ...GOOD, category: "" },
    ]
  ) {
    const res = await handle(request(lot()), deps({ answer }));
    assertEquals(res.status, 502);
    assertEquals((await res.json()).error, "model_output_invalid");
  }
  const refused = await handle(request(lot()), deps({ stop: "refusal" }));
  assertEquals(refused.status, 422);
});

Deno.test("cost uses the model's prices", () => {
  assert(
    costUsd("claude-haiku-5-5", {
      input_tokens: 1_000_000,
      output_tokens: 0,
    }) === 0.1,
  );
  assert(
    costUsd("claude-opus-5-5", {
      input_tokens: 0,
      output_tokens: 1_000_000,
    }) === 20,
  );
  assert(
    costUsd("claude-opus-5-5", { input_tokens: 0, output_tokens: 0 }, 3) ===
      0.03,
  );
});

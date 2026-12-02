// deno:assistant-rule, validRule: the shared cases (tools/fixtures/smart-rule-cases.json), which
// the database check (app_private.smart_rule_valid, 0041) and the web library also read.
import { assert, assertEquals } from "../_shared/assert.ts";
import fixture from "../../../tools/fixtures/smart-rule-cases.json" with {
  type: "json",
};
import tagNormCases from "../../../tools/fixtures/tag-norm-cases.json" with {
  type: "json",
};
import { jsonbBytes, normHost, tagNorm, validRule } from "./rule.ts";

type Case = { name: string; rule: unknown; valid: boolean };
const cases = (fixture as { cases: Case[] }).cases;

Deno.test("the fixture has valid and invalid cases", () => {
  assert(cases.filter((c) => c.valid).length >= 10);
  assert(cases.filter((c) => !c.valid).length >= 30);
});

for (const c of cases) {
  Deno.test(`validRule: ${c.name}`, () => {
    assertEquals(validRule(c.rule), c.valid, c.name);
  });
}

Deno.test("jsonbBytes counts jsonb's separators and UTF-8 bytes", () => {
  // '{"v": 1, "when": [], "match": "é"}' as PostgreSQL prints it: 35 bytes.
  assertEquals(jsonbBytes({ v: 1, match: "é", when: [] }), 35);
  const edge = cases.find((c) => c.name === "exactly 4096 bytes");
  assert(edge, "the 4096-byte case exists");
  assertEquals(jsonbBytes(edge.rule), 4096);
});

Deno.test("tagNorm agrees with tag-norm-cases.json", () => {
  const tc = tagNormCases as unknown as {
    cases: { input: string; tag_norm: string }[];
  };
  for (const c of tc.cases) {
    assertEquals(tagNorm(c.input), c.tag_norm, JSON.stringify(c.input));
  }
});

Deno.test("normHost strips scheme, path, port and www", () => {
  assertEquals(
    normHost("https://WWW.NYTimes.com:443/section?x=1"),
    "nytimes.com",
  );
  assertEquals(normHost("  m.youtube.com  "), "m.youtube.com");
  assertEquals(normHost(""), null);
});

// Cases the shared fixture cannot hold: smart_spaces.test.sql casts the whole file to jsonb, and
// jsonb refuses U+0000 and lone surrogates. validRule refuses them too, so a rule the function
// returns can always be pushed.
const one = (c: Record<string, unknown>) => ({ v: 1, match: "all", when: [c] });
for (
  const [name, rule, valid] of [
    ["text with U+0000", one({ field: "text", has: "a\u0000b" }), false],
    [
      "text with a lone high surrogate",
      one({ field: "text", has: "a\ud800" }),
      false,
    ],
    [
      "text with a lone low surrogate",
      one({ field: "text", has: "\udc00b" }),
      false,
    ],
    ["tag with U+0000", one({ field: "tag", in: ["a\u0000b"] }), false],
    ["tag with a lone surrogate", one({ field: "tag", in: ["\ud800"] }), false],
    [
      "text with an astral character (a pair)",
      one({ field: "text", has: "pizza 🍕" }),
      true,
    ],
    [
      "text with a control other than U+0000",
      one({ field: "text", has: "a\u0007b" }),
      true,
    ],
  ] as const
) {
  Deno.test(`validRule (TypeScript only): ${name}`, () => {
    assertEquals(validRule(rule), valid, name);
  });
}

Deno.test("number spellings JavaScript cannot tell apart read as their values", () => {
  // JSON.parse reads 7.0 and 7.0000000000000000001 as 7: validRule cannot see the spelling. The
  // database refuses the second (smart_spaces.test.sql); the fixture has 7.0, 1e1 and v 1.0.
  assert(
    validRule(
      JSON.parse(
        '{"v": 1, "match": "all", "when": [{"field": "saved", "days": 7.0000000000000000001}]}',
      ),
    ),
  );
});

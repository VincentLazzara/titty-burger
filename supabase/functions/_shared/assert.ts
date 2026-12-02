// Minimal assertions for the Deno tests. node:assert and jsr:@std/assert would make Deno
// resolve packages through the root package.json and pnpm workspace.

export class AssertionError extends Error {}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v).sort().map((
        k,
      ) => [k, canonical((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export function assertEquals(
  actual: unknown,
  expected: unknown,
  msg = "",
): void {
  const a = JSON.stringify(canonical(actual));
  const e = JSON.stringify(canonical(expected));
  if (a !== e) {
    throw new AssertionError(`${msg}\n  actual:   ${a}\n  expected: ${e}`);
  }
}

export function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new AssertionError(msg);
}

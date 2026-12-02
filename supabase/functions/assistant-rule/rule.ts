// Smart space rules (collections.rule, migration 0041): the shape check, the same as the database's
// app_private.smart_rule_valid. tools/fixtures/smart-rule-cases.json holds the definition and the cases
// every layer's tests read.
//
// What the prompt (prompt.ts) assumes a client does with a rule (the web library evaluates it on
// the device; the server never does, and a rule writes no membership rows):
//   match all: every condition holds; any: at least one. "not": true negates one condition.
//   kind        items.source_kind is listed; an item with no source_kind whose type is article,
//               video or product counts as that kind.
//   type        items.type is listed.
//   tag         one of the item's tags has a listed tag_norm.
//   site        normHost(items.source_domain) is a listed domain or a subdomain of one.
//   text        the words appear, case-insensitively, in the title, AI name, description or note.
//   saved       items.created_at is within the last N days (server time).
//   read        true: items.read_at is set; false: it is null.
//   collection  a real membership (item_collections) in a listed collection, compared ignoring
//               case; another smart space's matches never count, so rules cannot loop. A deleted
//               collection counts as empty.

export const KINDS = [
  "article",
  "recipe",
  "product",
  "book",
  "movie",
  "video",
  "music",
] as const;
export const TYPES = [
  "image",
  "snip",
  "bookmark",
  "link",
  "note",
  "text",
  "file",
  "product",
  "auction",
  "article",
  "video",
] as const;
export const MAX_CONDITIONS = 8;
export const MAX_ENTRIES = 20;
export const MAX_TAG = 64;
export const MAX_SITE = 253;
export const MAX_TEXT = 80;
export const MAX_DAYS = 3650;
export const MAX_BYTES = 4096;

const OP: Record<string, string> = {
  kind: "in",
  type: "in",
  tag: "in",
  site: "in",
  collection: "in",
  text: "has",
  saved: "days",
  read: "is",
};

export type Condition =
  & { not?: boolean }
  & (
    | { field: "kind"; in: string[] }
    | { field: "type"; in: string[] }
    | { field: "tag"; in: string[] }
    | { field: "site"; in: string[] }
    | { field: "collection"; in: string[] }
    | { field: "text"; has: string }
    | { field: "saved"; days: number }
    | { field: "read"; is: boolean }
  );

export type Rule = { v: 1; match: "all" | "any"; when: Condition[] };

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST_RE =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Unicode code points, as PostgreSQL's char_length counts. */
export const chars = (s: string) => [...s].length;

/**
 * Text jsonb can store: no U+0000 and no lone surrogate (PostgreSQL refuses both, so a push carrying
 * one fails as a whole). JSON cannot carry either into jsonb, so the shared fixture cannot hold these
 * cases; rule_test.ts has them.
 */
export const storable = (s: string) =>
  s.isWellFormed() && !s.includes("\u0000");

// tag-norm-cases.json: NFKC; capital sigma to small; full lower case; each run of White_Space to one
// space; trim.
const WHITE = new RegExp(
  `[${
    [
      [0x09, 0x0d],
      [0x20, 0x20],
      [0x85, 0x85],
      [0xa0, 0xa0],
      [0x1680, 0x1680],
      [0x2000, 0x200a],
      [0x2028, 0x2029],
      [0x202f, 0x202f],
      [0x205f, 0x205f],
      [0x3000, 0x3000],
    ].map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join("")
  }]+`,
  "gu",
);

/** A tag's normalized form (tag-norm-cases.json), as app_private.tag_norm. */
export function tagNorm(tag: string): string {
  return tag.normalize("NFKC").replaceAll(
    String.fromCodePoint(0x3a3),
    String.fromCodePoint(0x3c3),
  ).toLowerCase()
    .replace(WHITE, " ").replace(/^ +| +$/g, "");
}

/** host_steps (url-normalization.json), as app_private.norm_host. Null when empty. */
export function normHost(host: string): string | null {
  const h = host.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#][\s\S]*$/, "")
    .replace(/^[\s\S]*@/, "")
    .replace(/:[0-9]*$/, "")
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
  return h === "" ? null : h;
}

/**
 * Bytes of the value as PostgreSQL prints jsonb: ", " and ": " separators, UTF-8. The key order
 * differs from jsonb's, but the byte count does not depend on it.
 */
export function jsonbBytes(value: unknown): number {
  const text = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(text).join(", ")}]`;
    if (v && typeof v === "object") {
      return `{${
        Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${text(x)}`)
          .join(", ")
      }}`;
    }
    return JSON.stringify(v);
  };
  return new TextEncoder().encode(text(value)).length;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const sameKeys = (o: Record<string, unknown>, keys: string[]) => {
  const have = Object.keys(o).sort();
  const want = [...keys].sort();
  return have.length === want.length && have.every((k, i) => k === want[i]);
};

function validEntry(field: string, x: unknown): boolean {
  if (typeof x !== "string") return false;
  switch (field) {
    case "kind":
      return (KINDS as readonly string[]).includes(x);
    case "type":
      return (TYPES as readonly string[]).includes(x);
    case "tag":
      return storable(x) && chars(x) >= 1 && chars(x) <= MAX_TAG &&
        tagNorm(x) === x;
    case "site":
      return x.length <= MAX_SITE && HOST_RE.test(x) && normHost(x) === x;
    case "collection":
      return UUID_RE.test(x);
  }
  return false;
}

function validCondition(c: unknown): boolean {
  if (!isObject(c) || typeof c.field !== "string") return false;
  if ("not" in c && typeof c.not !== "boolean") return false;
  const op = Object.hasOwn(OP, c.field) ? OP[c.field] : undefined;
  if (!op) return false;
  const { not: _not, ...rest } = c;
  if (!sameKeys(rest, ["field", op])) return false;
  const v = c[op];
  switch (op) {
    case "in":
      return Array.isArray(v) && v.length >= 1 && v.length <= MAX_ENTRIES &&
        v.every((x) => validEntry(c.field as string, x));
    case "has":
      return typeof v === "string" && storable(v) && chars(v) >= 1 &&
        chars(v) <= MAX_TEXT;
    case "days":
      return typeof v === "number" && Number.isInteger(v) && v >= 1 &&
        v <= MAX_DAYS;
    case "is":
      return typeof v === "boolean";
  }
  return false;
}

/** Whether a value is a valid rule: exactly the database check (smart-rule-cases.json). */
export function validRule(value: unknown): value is Rule {
  if (!isObject(value) || !sameKeys(value, ["v", "match", "when"])) {
    return false;
  }
  if (value.v !== 1) return false;
  if (value.match !== "all" && value.match !== "any") return false;
  const when = value.when;
  if (
    !Array.isArray(when) || when.length < 1 || when.length > MAX_CONDITIONS
  ) return false;
  if (!when.every(validCondition)) return false;
  return jsonbBytes(value) <= MAX_BYTES;
}

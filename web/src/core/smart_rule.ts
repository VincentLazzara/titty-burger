// Smart spaces (WP-10.55, migration 0041; the user, 2026-11-13: "smart spaces (rule-based auto-sorting
// collections)"). A collection whose `rule` is set shows every item the rule matches as well as the items
// added by hand. The rule is evaluated here, on the device: the server only stores and syncs it, and a
// match writes no item_collections row, so removing the rule loses nothing.
//
// validRule is the database's app_private.smart_rule_valid and the assistant-rule function's rule.ts
// validRule (tools/fixtures/smart-rule-cases.json is read by every layer's tests). ruleMatches is the
// meaning rule.ts's header gives a rule:
//   match all: every condition holds; any: at least one. "not": true negates one condition.
//   kind        items.source_kind is listed; an item with no source_kind whose type is article, video
//               or product counts as that kind.
//   type        items.type is listed.
//   tag         one of the item's tags has a listed tag_norm.
//   site        normHost(items.source_domain) is a listed domain or a subdomain of one.
//   text        the words appear, case-insensitively, in the title, AI name, description or note (as
//               local search reads words: each word of the rule starts a word there).
//   saved       items.created_at is within the last N days.
//   read        true: items.read_at is set; false: it is null.
//   collection  a real membership (item_collections) in a listed collection, ids compared ignoring
//               case; another smart space's matches never count, so rules cannot loop. A deleted
//               collection counts as empty.
import type { Row } from '@saver/extension/sync/merge';
import { domainMatches, normalizeHost, tagNorm } from '@saver/extension/sync/tags';
import { words } from './text';

export const RULE_KINDS = [
  'article',
  'recipe',
  'product',
  'book',
  'movie',
  'video',
  'music',
] as const;
export const RULE_TYPES = [
  'image',
  'snip',
  'bookmark',
  'link',
  'note',
  'text',
  'file',
  'product',
  'auction',
  'article',
  'video',
] as const;
export const RULE_FIELDS = [
  'kind',
  'type',
  'tag',
  'site',
  'text',
  'saved',
  'read',
  'collection',
] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

export const MAX_CONDITIONS = 8;
export const MAX_ENTRIES = 20;
export const MAX_TAG = 64;
export const MAX_SITE = 253;
export const MAX_TEXT = 80;
export const MAX_DAYS = 3650;
export const MAX_BYTES = 4096;

/** Each field's operator key. */
export const RULE_OP = {
  kind: 'in',
  type: 'in',
  tag: 'in',
  site: 'in',
  collection: 'in',
  text: 'has',
  saved: 'days',
  read: 'is',
} as const satisfies Record<RuleField, string>;

export type ListField = 'kind' | 'type' | 'tag' | 'site' | 'collection';

export type Condition = { not?: boolean } & (
  | { field: ListField; in: string[] }
  | { field: 'text'; has: string }
  | { field: 'saved'; days: number }
  | { field: 'read'; is: boolean }
);

export type SmartRule = { v: 1; match: 'all' | 'any'; when: Condition[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Unicode code points, as PostgreSQL's char_length counts. */
export const chars = (s: string) => [...s].length;

/** Text jsonb can store: no U+0000 and no lone surrogate. */
export const storable = (s: string) => !LONE_SURROGATE.test(s) && !s.includes('\u0000');

/** Bytes of the value as PostgreSQL prints jsonb: ", " and ": " separators, UTF-8. */
export function jsonbBytes(value: unknown): number {
  const text = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(text).join(', ')}]`;
    if (v && typeof v === 'object') {
      return `{${Object.entries(v)
        .map(([k, x]) => `${JSON.stringify(k)}: ${text(x)}`)
        .join(', ')}}`;
    }
    return JSON.stringify(v);
  };
  return new TextEncoder().encode(text(value)).length;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const sameKeys = (o: Record<string, unknown>, keys: string[]) => {
  const have = Object.keys(o).sort();
  const want = [...keys].sort();
  return have.length === want.length && have.every((k, i) => k === want[i]);
};

/** One entry of a list condition, as the database checks it. */
export function validEntry(field: string, x: unknown): boolean {
  if (typeof x !== 'string') return false;
  switch (field) {
    case 'kind':
      return (RULE_KINDS as readonly string[]).includes(x);
    case 'type':
      return (RULE_TYPES as readonly string[]).includes(x);
    case 'tag':
      return storable(x) && chars(x) >= 1 && chars(x) <= MAX_TAG && tagNorm(x) === x;
    case 'site':
      return x.length <= MAX_SITE && HOST_RE.test(x) && normalizeHost(x) === x;
    case 'collection':
      return UUID_RE.test(x);
  }
  return false;
}

function validCondition(c: unknown): boolean {
  if (!isObject(c) || typeof c.field !== 'string') return false;
  if ('not' in c && typeof c.not !== 'boolean') return false;
  const op = Object.hasOwn(RULE_OP, c.field) ? RULE_OP[c.field as RuleField] : undefined;
  if (!op) return false;
  const rest = Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'not'));
  if (!sameKeys(rest, ['field', op])) return false;
  const v = c[op];
  switch (op) {
    case 'in':
      return (
        Array.isArray(v) &&
        v.length >= 1 &&
        v.length <= MAX_ENTRIES &&
        v.every((x) => validEntry(c.field as string, x))
      );
    case 'has':
      return typeof v === 'string' && storable(v) && chars(v) >= 1 && chars(v) <= MAX_TEXT;
    case 'days':
      return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_DAYS;
    case 'is':
      return typeof v === 'boolean';
  }
  return false;
}

/** Whether a value is a valid rule: exactly the database check (smart-rule-cases.json). */
export function validRule(value: unknown): value is SmartRule {
  if (!isObject(value) || !sameKeys(value, ['v', 'match', 'when'])) return false;
  if (value.v !== 1) return false;
  if (value.match !== 'all' && value.match !== 'any') return false;
  const when = value.when;
  if (!Array.isArray(when) || when.length < 1 || when.length > MAX_CONDITIONS) return false;
  if (!when.every(validCondition)) return false;
  return jsonbBytes(value) <= MAX_BYTES;
}

/** The collection's rule when it is a smart space; null for an ordinary one (or a rule it cannot read). */
export function ruleOf(collection: Row | null | undefined): SmartRule | null {
  const rule = collection?.rule;
  return rule != null && validRule(rule) ? rule : null;
}

// -- evaluation ------------------------------------------------------------------------------

/** What a rule reads beside the item itself. */
export interface RuleContext {
  /** The item's tag norms. */
  tags(itemId: string): ReadonlySet<string>;
  /** The live collections the item is really in (item_collections rows), lower-case or not. */
  memberships(itemId: string): ReadonlySet<string> | undefined;
  /**
   * The item's text words (ruleWordIndex), when the caller keeps them between evaluations; a text
   * condition breaks the item into words itself without it.
   */
  words?(item: Row): readonly string[];
  /** Epoch ms the "saved" field counts back from. */
  now: number;
  /** Epoch ms the item was saved. */
  createdMs(item: Row): number;
}

const TYPE_KINDS = new Set(['article', 'video', 'product']);
const DAY_MS = 86_400_000;

/** The kind a rule sees: source_kind, else the type for an article, video or product. */
export function ruleKind(item: Row): string | null {
  const kind = item.source_kind;
  if (typeof kind === 'string' && kind) return kind;
  const type = item.type as string | undefined;
  return type && TYPE_KINDS.has(type) ? type : null;
}

/** The words a text condition reads: the title, the saved title under an AI name, the description and the note. */
export function ruleWords(item: Row): string[] {
  return ruleTextParts(item).flatMap((p) => words(typeof p === 'string' ? p : null));
}

/** The text parts ruleWords reads, in order (a cache compares them to know the words are current). */
export function ruleTextParts(item: Row): readonly unknown[] {
  const original = (item.ai_name as { original?: unknown } | null | undefined)?.original;
  return [item.title, original, item.source_description, item.body_md];
}

/** ruleWords sorted with repeats dropped: what a text condition searches (hasWordStarting). */
export function ruleWordIndex(item: Row): string[] {
  return [...new Set(ruleWords(item))].sort();
}

/** Whether a word of `sorted` (ruleWordIndex) starts with `prefix`: the first word >= it, by binary search. */
export function hasWordStarting(sorted: readonly string[], prefix: string): boolean {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && sorted[lo].startsWith(prefix);
}

// A rule's parts are read for every item of a library build: a text condition's words and a
// membership set's lower-cased ids are worked out once, not once per item and condition.
const conditionWords = new WeakMap<object, string[]>();
const loweredSets = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();

function wordsOf(c: { has: string }): string[] {
  let w = conditionWords.get(c);
  if (!w) conditionWords.set(c, (w = words(c.has)));
  return w;
}

function lowered(set: ReadonlySet<string>): ReadonlySet<string> {
  let low = loweredSets.get(set);
  if (!low) loweredSets.set(set, (low = new Set([...set].map((id) => id.toLowerCase()))));
  return low;
}

function holds(c: Condition, item: Row, ctx: RuleContext): boolean {
  switch (c.field) {
    case 'kind': {
      const kind = ruleKind(item);
      return kind !== null && c.in.includes(kind);
    }
    case 'type':
      return c.in.includes(item.type as string);
    case 'tag': {
      const tags = ctx.tags(item.id);
      return c.in.some((t) => tags.has(t));
    }
    case 'site': {
      const domain = item.source_domain as string | null | undefined;
      return c.in.some((site) => domainMatches(site, domain));
    }
    case 'collection': {
      const mine = ctx.memberships(item.id);
      if (!mine?.size) return false;
      const lower = lowered(mine);
      return c.in.some((id) => lower.has(id.toLowerCase()));
    }
    case 'text': {
      const wanted = wordsOf(c);
      if (!wanted.length) return false;
      const have = ctx.words?.(item) ?? ruleWordIndex(item);
      return wanted.every((w) => hasWordStarting(have, w));
    }
    case 'saved':
      return ctx.createdMs(item) >= ctx.now - c.days * DAY_MS;
    case 'read':
      return (item.read_at != null) === c.is;
  }
}

/** Whether the item matches the rule. */
export function ruleMatches(rule: SmartRule, item: Row, ctx: RuleContext): boolean {
  const test = (c: Condition) => holds(c, item, ctx) !== (c.not === true);
  return rule.match === 'all' ? rule.when.every(test) : rule.when.some(test);
}

// -- editing ---------------------------------------------------------------------------------

/** A new condition for the field, with nothing chosen yet (the editor asks for its values). */
export function blankCondition(field: RuleField): Condition {
  switch (field) {
    case 'text':
      return { field, has: '' };
    case 'saved':
      return { field, days: 7 };
    case 'read':
      return { field, is: false };
    default:
      return { field, in: [] };
  }
}

/** Whether the condition still needs a value before the rule can be saved. */
export function conditionEmpty(c: Condition): boolean {
  if ('in' in c) return c.in.length === 0;
  if ('has' in c) return c.has.trim() === '';
  return false;
}

/** A condition as the database stores it: `not` only when true, text trimmed. */
function canonical(c: Condition): Condition {
  const { not, ...rest } = c;
  const body = 'has' in rest ? { ...rest, has: rest.has.trim() } : rest;
  return (not ? { ...body, not: true } : body) as Condition;
}

/** The rule to write from the editor's draft; null while it is not a valid rule. */
export function draftRule(match: 'all' | 'any', when: readonly Condition[]): SmartRule | null {
  const rule = { v: 1 as const, match, when: when.map(canonical) };
  return validRule(rule) ? rule : null;
}

/** A tag typed in the editor as the rule stores it; null when it cannot be one. */
export function ruleTag(input: string): string | null {
  const norm = tagNorm(input);
  return validEntry('tag', norm) ? norm : null;
}

/** A site typed (or pasted as a URL) in the editor as the rule stores it; null when it cannot be one. */
export function ruleSite(input: string): string | null {
  const host = normalizeHost(input);
  return host && validEntry('site', host) ? host : null;
}

/** A list with the value added once (at most MAX_ENTRIES). */
export function withEntry(list: readonly string[], value: string): string[] {
  return list.includes(value) || list.length >= MAX_ENTRIES ? [...list] : [...list, value];
}

// -- the editor's Kind picker ----------------------------------------------------------------
// The design review (SR 26, 30): "Saved as" (the item's type) and "Kind" (what the page is) both
// offered Article, Product and Video, and read as one question. The editor shows ONE Kind picker
// with two labelled sections, "What the page is" (the kinds) and "How it was saved" (the types
// that are not also a kind). A pick of Article, Product or Video writes the kind condition, which
// already counts an item of that type without a source_kind. The stored rule keeps its kind and
// type conditions: a picker with values in both sections writes both, each with the picker's "is
// not", and they combine as the rule's match says (all: both must hold; any: either is enough).

/** "How it was saved": the types that are not also a kind (their pick is the kind's). */
export const PICK_TYPES: readonly string[] = RULE_TYPES.filter(
  (x) => !(RULE_KINDS as readonly string[]).includes(x),
);

/** The editor's Kind picker: the kinds and types chosen, and whether the condition is negated. */
export type PickCondition = { field: 'pick'; not?: boolean; kinds: string[]; types: string[] };

/**
 * A condition as the editor holds it: a Kind picker in place of the kind and type conditions;
 * every other field as the rule stores it (a read condition never negated: "is not read" is
 * "not read yet").
 */
export type EditorCondition = PickCondition | Condition;

/** The fields the editor adds, in order (`kind` adds a Kind picker). */
export const EDITOR_FIELDS = [
  'kind',
  'tag',
  'site',
  'text',
  'saved',
  'read',
  'collection',
] as const;
export type EditorField = (typeof EDITOR_FIELDS)[number];

/** Fields a rule needs at most once: the editor stops offering them once used. */
export const SINGLE_FIELDS: ReadonlySet<EditorField> = new Set(['saved', 'read']);

/** The field an editor condition counts as (a Kind picker is `kind`). */
export const editorField = (c: EditorCondition): RuleField =>
  c.field === 'pick' ? 'kind' : c.field;

/** A new editor condition for the field, with nothing chosen yet. */
export function blankEditorCondition(field: EditorField): EditorCondition {
  return field === 'kind' ? { field: 'pick', kinds: [], types: [] } : blankCondition(field);
}

/** The stored conditions as the editor shows them. */
export function toEditor(when: readonly Condition[]): EditorCondition[] {
  const out: EditorCondition[] = [];
  for (const c of when) {
    if (c.field === 'read') {
      out.push({ field: 'read', is: c.not ? !c.is : c.is });
      continue;
    }
    if (c.field !== 'kind' && c.field !== 'type') {
      out.push({ ...c } as Condition);
      continue;
    }
    const not = c.not === true;
    const kinds = c.field === 'kind' ? [...c.in] : [];
    const types = c.field === 'type' ? [...c.in] : [];
    // A kind and a type condition with the same "is not" are one picker's two sections.
    const into = out.find(
      (e): e is PickCondition =>
        e.field === 'pick' &&
        (e.not === true) === not &&
        (kinds.length ? e.kinds.length === 0 : e.types.length === 0),
    );
    if (into) {
      into.kinds.push(...kinds);
      into.types.push(...types);
    } else out.push(not ? { field: 'pick', not, kinds, types } : { field: 'pick', kinds, types });
  }
  return out;
}

/** The editor's conditions as the rule stores them (a picker with nothing chosen stays empty). */
export function fromEditor(when: readonly EditorCondition[]): Condition[] {
  const out: Condition[] = [];
  for (const c of when) {
    if (c.field !== 'pick') {
      out.push(c);
      continue;
    }
    const not = c.not ? { not: true } : {};
    if (c.kinds.length) out.push({ field: 'kind', in: [...c.kinds], ...not });
    if (c.types.length) out.push({ field: 'type', in: [...c.types], ...not });
    if (!c.kinds.length && !c.types.length) out.push({ field: 'kind', in: [], ...not });
  }
  return out;
}

/** Whether the editor condition still needs a value. */
export function editorEmpty(c: EditorCondition): boolean {
  return c.field === 'pick' ? c.kinds.length + c.types.length === 0 : conditionEmpty(c);
}

/** The editor fields that may still be added: a single-use field once is enough. */
export function addableFields(when: readonly EditorCondition[]): EditorField[] {
  const used = new Set(when.map(editorField));
  return EDITOR_FIELDS.filter((f) => !(SINGLE_FIELDS.has(f) && used.has(f)));
}

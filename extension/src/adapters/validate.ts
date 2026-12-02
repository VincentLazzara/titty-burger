// Runtime check of a ListingResult against tools/fixtures/listing-schema.json, and of an auction
// catalog page against tools/fixtures/auction-catalog-schema.json (WP-6.2), for every host of
// the adapter bundle. It reads the schema itself (the draft-07 keywords that schema uses), so a
// schema change needs no code change; an unsupported keyword throws. Ajv cannot run here: its
// compiled validators need `new Function`, which extension and page CSPs block.

import catalogSchemaJson from '../../../tools/fixtures/auction-catalog-schema.json';
import schemaJson from '../../../tools/fixtures/listing-schema.json';
import { missingFields, type ListingResult } from './listing';

type Schema = { [keyword: string]: unknown };

const ROOT = schemaJson as Schema;
const CATALOG_ROOT = catalogSchemaJson as Schema;
const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', 'definitions']);
const KEYWORDS = new Set([
  '$ref',
  'type',
  'enum',
  'const',
  'pattern',
  'minLength',
  'minimum',
  'maximum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'uniqueItems',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
]);
const patterns = new Map<string, RegExp>();

function jsonType(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function hasType(v: unknown, type: string): boolean {
  if (type === 'integer') return Number.isInteger(v);
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  return jsonType(v) === type;
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (jsonType(a) !== jsonType(b) || typeof a !== 'object' || a === null) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => equal(x, bb[i]));
  }
  const ka = Object.keys(a);
  const bo = b as Record<string, unknown>;
  return (
    ka.length === Object.keys(bo).length &&
    ka.every((k) => k in bo && equal((a as Record<string, unknown>)[k], bo[k]))
  );
}

function resolve(root: Schema, ref: string): Schema {
  const m = /^#\/definitions\/([A-Za-z0-9_]+)$/.exec(ref);
  const target = m && (root.definitions as Record<string, Schema>)[m[1]];
  if (!target) throw new Error(`${String(root.title)}: cannot resolve ${ref}`);
  return target;
}

function check(root: Schema, s: Schema, v: unknown, path: string, out: string[]): void {
  for (const k of Object.keys(s))
    if (!KEYWORDS.has(k) && !ANNOTATIONS.has(k))
      throw new Error(`${String(root.title)}: unsupported keyword ${k}`);
  const at = path || '/';
  // draft-07: keywords next to $ref are ignored.
  if (typeof s.$ref === 'string') return check(root, resolve(root, s.$ref), v, path, out);
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
    if (!types.some((t) => hasType(v, t))) {
      out.push(`${at}: must be ${types.join(' or ')}`);
      return;
    }
  }
  if (Array.isArray(s.enum) && !s.enum.some((e) => equal(e, v)))
    out.push(`${at}: must be one of ${JSON.stringify(s.enum)}`);
  if ('const' in s && !equal(s.const, v)) out.push(`${at}: must be ${JSON.stringify(s.const)}`);
  if (typeof v === 'string') {
    if (typeof s.pattern === 'string') {
      let re = patterns.get(s.pattern);
      if (!re) patterns.set(s.pattern, (re = new RegExp(s.pattern, 'u')));
      if (!re.test(v)) out.push(`${at}: must match ${s.pattern}`);
    }
    if (typeof s.minLength === 'number' && [...v].length < s.minLength)
      out.push(`${at}: must have at least ${s.minLength} characters`);
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) out.push(`${at}: must be >= ${s.minimum}`);
    if (typeof s.maximum === 'number' && v > s.maximum) out.push(`${at}: must be <= ${s.maximum}`);
  }
  if (jsonType(v) === 'object') {
    const o = v as Record<string, unknown>;
    const props = (s.properties ?? {}) as Record<string, Schema>;
    for (const k of (s.required as string[] | undefined) ?? [])
      if (!Object.hasOwn(o, k)) out.push(`${path}/${k}: is required`);
    for (const [k, sub] of Object.entries(props))
      if (Object.hasOwn(o, k)) check(root, sub, o[k], `${path}/${k}`, out);
    if (s.additionalProperties === false) {
      for (const k of Object.keys(o))
        if (!Object.hasOwn(props, k)) out.push(`${path}/${k}: is not allowed`);
    } else if (s.additionalProperties !== undefined) {
      throw new Error(`${String(root.title)}: additionalProperties must be false`);
    }
  }
  if (Array.isArray(v)) {
    if (s.items !== undefined) {
      if (Array.isArray(s.items)) throw new Error(`${String(root.title)}: tuple items`);
      v.forEach((x, i) => check(root, s.items as Schema, x, `${path}/${i}`, out));
    }
    if (s.uniqueItems === true && v.some((x, i) => v.findIndex((y) => equal(x, y)) !== i))
      out.push(`${at}: must not have duplicate items`);
  }
  const passes = (sub: Schema) => {
    const errs: string[] = [];
    check(root, sub, v, path, errs);
    return errs.length === 0;
  };
  if (Array.isArray(s.oneOf)) {
    const n = (s.oneOf as Schema[]).filter(passes).length;
    if (n !== 1) out.push(`${at}: must match exactly one schema in oneOf (matched ${n})`);
  }
  if (s.not !== undefined && passes(s.not as Schema)) out.push(`${at}: must not match a schema`);
  if (s.if !== undefined) {
    const branch = passes(s.if as Schema) ? s.then : s.else;
    if (branch !== undefined) check(root, branch as Schema, v, path, out);
  }
}

/** Errors against listing-schema.json alone; empty when the value is valid. */
export function schemaErrors(value: unknown): string[] {
  const out: string[] = [];
  check(ROOT, ROOT, value, '', out);
  return out;
}

/** Errors against auction-catalog-schema.json; empty when the page is valid. */
export function catalogErrors(value: unknown): string[] {
  const out: string[] = [];
  check(CATALOG_ROOT, CATALOG_ROOT, value, '', out);
  return out;
}

/**
 * Errors against the full contract: the schema, and `missing` equal to the unknown values in
 * schema order (the schema's description states this rule, but JSON Schema cannot express it).
 */
export function validateListing(value: unknown): string[] {
  const errors = schemaErrors(value);
  if (errors.length) return errors;
  const r = value as ListingResult;
  const expected = missingFields(r);
  if (!equal(expected, r.missing))
    errors.push(`/missing: must be ${JSON.stringify(expected)} (the unknown values)`);
  return errors;
}

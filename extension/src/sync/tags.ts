// Tag normalization, host normalization and the tag-rule matcher (docs/dev-plan/02 item_tags and
// tag_rules). Cases: tools/fixtures/tag-norm-cases.json, url-normalization.json,
// tag-rule-cases.json, uuid-namespaces.json.
import { formatUuid } from './hlc';

export const NS_RULE_TAG = '7cd054a6-3829-4d0e-a155-3b375c11692a';

// The Unicode White_Space list from tag-norm-cases.json (not \s, which differs between languages).
/* eslint-disable no-control-regex -- the list starts with U+0009-U+000D */
const WHITESPACE =
  /[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;
/* eslint-enable no-control-regex */

export function tagNorm(tag: string): string {
  return tag
    .normalize('NFKC')
    .replaceAll('Σ', 'σ')
    .toLowerCase()
    .replace(WHITESPACE, ' ')
    .replace(/^ +| +$/g, '');
}

/** host_steps in url-normalization.json: a host, or a pasted URL, as a comparable host. */
export function normalizeHost(value: string): string | null {
  let h = value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[A-Z]/g, (c) => c.toLowerCase());
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  h = h.replace(/[/?#].*$/s, '');
  const at = h.lastIndexOf('@');
  if (at >= 0) h = h.slice(at + 1);
  h = h
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '')
    .replace(/^www\./, '');
  return h === '' ? null : h;
}

/** source_domain_steps in url-normalization.json: items.source_domain from a page URL. */
export function sourceDomain(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.replace(/\.+$/, '').replace(/^www\./, '');
  return host === '' ? null : host;
}

/** domain_match: host(source_domain) equals host(match_value) or ends with '.' + it. */
export function domainMatches(matchValue: string, domain: string | null | undefined): boolean {
  const h = normalizeHost(matchValue);
  const d = domain == null ? null : normalizeHost(domain);
  if (h === null || d === null) return false;
  return d === h || d.endsWith(`.${h}`);
}

export interface TagRule {
  id: string;
  match_kind: string;
  match_value: string;
  tag: string;
  enabled: boolean;
  deleted_at?: string | null;
}

export interface RuleTagRow {
  id: string;
  item_id: string;
  tag: string;
  tag_norm: string;
  source: 'rule';
  rule_id: string;
}

export type RuleEvent =
  { kind: 'item_created' } | { kind: 'added_to_collection'; collectionId: string };

/**
 * The rule rows an event adds. Reads only the item, the rules and the ids of existing rule rows
 * (live or removed), so the client and the server agree.
 */
export function ruleTagRows(
  event: RuleEvent,
  item: { id: string; type: string; source_domain?: string | null },
  rules: TagRule[],
  existingIds: ReadonlySet<string>,
): RuleTagRow[] {
  const out: RuleTagRow[] = [];
  for (const rule of rules) {
    if (!rule.enabled || rule.deleted_at) continue;
    const norm = tagNorm(rule.tag);
    if (norm === '') continue;
    const matches =
      event.kind === 'item_created'
        ? (rule.match_kind === 'domain' && domainMatches(rule.match_value, item.source_domain)) ||
          (rule.match_kind === 'type' && rule.match_value === item.type)
        : rule.match_kind === 'collection' && rule.match_value === event.collectionId;
    if (!matches) continue;
    const id = uuidV5(NS_RULE_TAG, `${item.id}:${rule.id}`);
    if (existingIds.has(id)) continue;
    out.push({
      id,
      item_id: item.id,
      tag: rule.tag,
      tag_norm: norm,
      source: 'rule',
      rule_id: rule.id,
    });
  }
  return out;
}

/** UUIDv5 (RFC 9562 §5.5): SHA-1 of the namespace bytes and the UTF-8 name. */
export function uuidV5(namespace: string, name: string): string {
  const ns = namespace.replaceAll('-', '');
  const nsBytes = Uint8Array.from({ length: 16 }, (_, i) =>
    parseInt(ns.slice(i * 2, i * 2 + 2), 16),
  );
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(16 + nameBytes.length);
  input.set(nsBytes);
  input.set(nameBytes, 16);
  const hash = sha1(input).subarray(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return formatUuid(hash);
}

/** Synchronous SHA-1, so rule ids can be computed inside an IndexedDB transaction. */
export function sha1(data: Uint8Array): Uint8Array {
  const bitLength = data.length * 8;
  const padded = new Uint8Array((((data.length + 8) >> 6) + 1) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 2 ** 32));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const [f, k] =
        i < 20
          ? [(b & c) | (~b & d), 0x5a827999]
          : i < 40
            ? [b ^ c ^ d, 0x6ed9eba1]
            : i < 60
              ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
              : [b ^ c ^ d, 0xca62c1d6];
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = t;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  h.forEach((v, i) => outView.setUint32(i * 4, v));
  return out;
}

// The search bar's chips (SaverCore `SearchChipParser`, `ChipSearch`, `SearchCriteria`; WP-9.2,
// LIB-07 Rev 07). A chip keeps the text the user typed; its meaning is worked out again on each
// search, so "yesterday" stays yesterday. Chips narrow together (AND). Pure: the caller passes now
// and the calendar. Cases: tools/fixtures/search-chip-cases.json.
import type { Row } from '@saver/extension/sync/merge';
import { domainMatches, normalizeHost, tagNorm } from '@saver/extension/sync/tags';
import {
  add,
  fromLocal,
  interval,
  local,
  startOfDay,
  type Calendar,
  type Interval,
  type Unit,
} from './calendar';
import { COLOR_BUCKETS, colorBucket, type ColorBucket } from './colors';
import { presetStart, type Category, type DatePreset } from './scope';
import { startsIn, words } from './text';

export type ChipMeaning =
  | { kind: 'text'; text: string }
  | { kind: 'phrase'; text: string }
  | { kind: 'exclude'; text: string }
  | { kind: 'types'; types: string[] }
  | { kind: 'tag'; norm: string }
  | { kind: 'site'; host: string }
  | { kind: 'color'; color: ColorBucket }
  | { kind: 'dates'; start: number; end: number };

/** The label kind the bar shows next to the chip's text. */
export type ChipKind = 'text' | 'exclude' | 'type' | 'tag' | 'site' | 'color' | 'date';

export function chipKind(m: ChipMeaning): ChipKind {
  switch (m.kind) {
    case 'text':
    case 'phrase':
      return 'text';
    case 'types':
      return 'type';
    case 'dates':
      return 'date';
    default:
      return m.kind;
  }
}

const QUOTES = new Set(['"', '“', '”', "'", '‘', '’']);
// Swift's .whitespacesAndNewlines and .whitespaces, close enough for typed text.
const trimAll = (s: string) => s.replace(/^[\s\p{Zs}\u0085]+|[\s\p{Zs}\u0085]+$/gu, '');
const trimSpaces = (s: string) => s.replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, '');

const length = (s: string) => [...s].length;

export function parseChip(raw: string, now: number, cal: Calendar): ChipMeaning {
  const text = trimAll(raw);
  const lower = text.toLowerCase();
  const chars = [...text];
  if (chars.length >= 2 && QUOTES.has(chars[0]) && QUOTES.has(chars[chars.length - 1])) {
    const inner = trimSpaces(chars.slice(1, -1).join(''));
    if (inner) return { kind: 'phrase', text: inner };
  }
  if (text.startsWith('-') && length(text) > 1) {
    return { kind: 'exclude', text: trimSpaces(text.slice(1)) };
  }
  if (text.startsWith('#') && length(text) > 1) {
    const norm = tagNorm(text.slice(1));
    if (norm) return { kind: 'tag', norm };
  }
  if (lower.startsWith('site:')) {
    const host = normalizeHost(chars.slice(5).join(''));
    if (host) return { kind: 'site', host };
  }
  const types = TYPE_WORDS.get(lower);
  if (types) return { kind: 'types', types: [...types].sort() };
  const color = colorWord(lower);
  if (color) return { kind: 'color', color };
  const range = parseDates(lower, now, cal);
  if (range) return { kind: 'dates', start: range.start, end: range.end };
  return { kind: 'text', text };
}

// -- types -------------------------------------------------------------------------------------

/** The chip word that filters by a category. Type words are English in every language. */
export function typeWord(category: Category): string {
  return category === 'quickNotes' ? 'notes' : category;
}

const TYPE_WORDS: Map<string, string[]> = (() => {
  const words = new Map<string, string[]>();
  const addWords = (names: string[], types: string[]) => {
    for (const name of names) {
      words.set(name, types);
      words.set(`${name}s`, types);
    }
  };
  addWords(['image', 'picture', 'photo'], ['image', 'snip']);
  addWords(['snip', 'screenshot'], ['snip']);
  addWords(['bookmark'], ['bookmark']);
  addWords(['link'], ['link']);
  addWords(['note', 'quick note'], ['note']);
  addWords(['idea'], ['text']);
  addWords(['file', 'document', 'pdf'], ['file']);
  addWords(['product'], ['product']);
  addWords(['auction'], ['auction']);
  addWords(['item'], ['product', 'auction']);
  addWords(['article'], ['article']);
  addWords(['video'], ['video']);
  words.set('reading', ['article', 'video']);
  words.set('shopping', ['product', 'auction']);
  return words;
})();

// -- colors ------------------------------------------------------------------------------------

function colorWord(word: string): ColorBucket | null {
  switch (word) {
    case 'gray':
    case 'grey':
      return 'grey';
    case 'purple':
      return 'violet';
    case 'pink':
      return 'rose';
    case 'teal':
      return 'cyan';
    case 'lime':
      return 'chartreuse';
    default:
      return (COLOR_BUCKETS as readonly string[]).includes(word) ? (word as ColorBucket) : null;
  }
}

// -- dates -------------------------------------------------------------------------------------

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function unitAt(cal: Calendar, unit: Unit, ms: number, offset = 0): Interval {
  return interval(cal, unit, add(cal, unit, offset, ms));
}

/** Swift Int(String): optional sign, then digits. */
function int(word: string): number | null {
  return /^[+-]?\d+$/.test(word) ? Number(word) : null;
}

function count(word: string): number | null {
  if (word === 'a' || word === 'an' || word === 'one') return 1;
  const value = int(word);
  return value !== null && value > 0 && value <= 1000 ? value : null;
}

function component(word: string): Unit | null {
  switch (word) {
    case 'day':
    case 'days':
      return 'day';
    case 'week':
    case 'weeks':
      return 'week';
    case 'month':
    case 'months':
      return 'month';
    case 'year':
    case 'years':
      return 'year';
    default:
      return null;
  }
}

function year(word: string): number | null {
  if (length(word) !== 4) return null;
  const value = int(word);
  return value !== null && value >= 1970 && value <= 2200 ? value : null;
}

function day(word: string): number | null {
  const value = int(word.replace(/(st|nd|rd|th)$/, ''));
  return value !== null && value >= 1 && value <= 31 ? value : null;
}

function month(word: string): number | null {
  const index = MONTHS.indexOf(word);
  if (index >= 0) return index + 1;
  if (word === 'sept') return 9;
  if (length(word) !== 3) return null;
  const prefix = MONTHS.findIndex((m) => m.startsWith(word));
  return prefix >= 0 ? prefix + 1 : null;
}

function validDay(cal: Calendar, y: number, m: number, d: number): Interval | null {
  const start = fromLocal(cal, y, m, d);
  const f = local(cal, start);
  if (f.d !== d || f.m !== m) return null;
  return interval(cal, 'day', start);
}

/** A plain-language date: a day, a week, a month or a year, or "N units ago" (that unit). */
export function parseDates(text: string, now: number, cal: Calendar): Interval | null {
  const w = text.split(/[ ,]/).filter((x) => x.length > 0);
  if (!w.length) return null;
  switch (text) {
    case 'today':
      return unitAt(cal, 'day', now);
    case 'yesterday':
      return unitAt(cal, 'day', now, -1);
    case 'this week':
      return unitAt(cal, 'week', now);
    case 'last week':
      return unitAt(cal, 'week', now, -1);
    case 'this month':
      return unitAt(cal, 'month', now);
    case 'last month':
      return unitAt(cal, 'month', now, -1);
    case 'this year':
      return unitAt(cal, 'year', now);
    case 'last year':
      return unitAt(cal, 'year', now, -1);
  }
  if (w.length === 3 && w[2] === 'ago') {
    const n = count(w[0]);
    const unit = component(w[1]);
    if (n !== null && unit) return unitAt(cal, unit, now, -n);
  }
  if (w.length === 3 && (w[0] === 'past' || w[0] === 'last')) {
    const n = count(w[1]);
    const unit = component(w[2]);
    if (n !== null && unit) {
      const today = unitAt(cal, 'day', now);
      return { start: add(cal, unit, -n, today.end), end: today.end };
    }
  }
  if (w.length === 1) {
    const y = year(w[0]);
    if (y !== null) return interval(cal, 'year', fromLocal(cal, y, 1, 1));
  }
  const m = month(w[0]);
  if (m === null) return null;
  const current = local(cal, now);
  if (w.length === 1) {
    const y = current.y - (m > current.m ? 1 : 0);
    return interval(cal, 'month', fromLocal(cal, y, m, 1));
  }
  if (w.length > 3) return null;
  if (w.length === 2) {
    const y = year(w[1]);
    if (y !== null) return interval(cal, 'month', fromLocal(cal, y, m, 1));
  }
  const d = day(w[1]);
  if (d === null) return null;
  if (w.length === 3) {
    const y = year(w[2]);
    return y === null ? null : validDay(cal, y, m, d);
  }
  const candidate = validDay(cal, current.y, m, d);
  if (candidate && candidate.start <= now) return candidate;
  return validDay(cal, current.y - 1, m, d);
}

// -- a whole search ----------------------------------------------------------------------------

/** The filters of a search (SaverCore `SearchCriteria`). */
export interface Criteria {
  text: string;
  types: string[];
  collectionId: string | null;
  /** `created_at` at or after `start` and before `end`; either may be open. */
  dates: { start: number | null; end: number | null } | null;
  colors: ColorBucket[];
}

export function emptyCriteria(): Criteria {
  return { text: '', types: [], collectionId: null, dates: null, colors: [] };
}

export interface Resolved {
  criteria: Criteria;
  tags: string[];
  sites: string[];
  excluded: string[];
  /** Two chips that cannot both match (two types with no type in common, two colors, dates). */
  impossible: boolean;
}

export interface BaseFilter {
  text?: string;
  types?: string[];
  collectionId?: string | null;
  preset?: DatePreset | null;
  colors?: ColorBucket[];
}

/** The chips plus the text still being typed, as one search. */
export function resolveSearch(
  chips: string[],
  typing: string,
  now: number,
  cal: Calendar,
  base: BaseFilter = {},
): Resolved {
  const criteria = emptyCriteria();
  criteria.collectionId = base.collectionId ?? null;
  const out: Resolved = { criteria, tags: [], sites: [], excluded: [], impossible: false };
  const parts: string[] = [];
  const baseText = trimAll(base.text ?? '');
  if (baseText) parts.push(baseText);
  let types: Set<string> | null = base.types?.length ? new Set(base.types) : null;
  let colors: Set<ColorBucket> | null = base.colors?.length ? new Set(base.colors) : null;
  let start: number | null = base.preset ? presetStart(base.preset, now, cal) : null;
  let end: number | null = null;
  let dated = false;
  const typed = trimSpaces(typing);
  const meanings = chips.map((c) => parseChip(c, now, cal));
  if (typed) meanings.push({ kind: 'text', text: typed });
  const tags = new Set<string>();
  for (const m of meanings) {
    switch (m.kind) {
      case 'text':
      case 'phrase':
        parts.push(m.text);
        break;
      case 'exclude':
        out.excluded.push(m.text);
        break;
      case 'types':
        types = types ? new Set(m.types.filter((t) => types!.has(t))) : new Set(m.types);
        break;
      case 'tag':
        tags.add(m.norm);
        break;
      case 'site':
        out.sites.push(m.host);
        break;
      case 'color':
        colors = colors ? new Set(colors.has(m.color) ? [m.color] : []) : new Set([m.color]);
        break;
      case 'dates':
        dated = true;
        start = Math.max(start ?? m.start, m.start);
        end = Math.min(end ?? m.end, m.end);
        break;
    }
  }
  criteria.text = parts.join(' ');
  criteria.types = types ? [...types].sort() : [];
  criteria.colors = colors ? [...colors].sort() : [];
  out.tags = [...tags].sort();
  if (types?.size === 0 || colors?.size === 0) out.impossible = true;
  if (start !== null && end !== null && start >= end) out.impossible = true;
  if (dated && (start !== null || end !== null)) {
    // SearchDates.range takes whole days: the last day is the one before `end`.
    const from = start === null ? null : startOfDay(cal, start);
    const to = end === null ? null : add(cal, 'day', 1, startOfDay(cal, end - 1000));
    criteria.dates = { start: from, end: to };
  } else if (base.preset) {
    criteria.dates = { start, end: null };
  }
  return out;
}

/** Whether tags, sites and exclusions (the parts that run in memory) let the item through. */
export function passesLocal(r: Resolved, item: Row, itemTags: ReadonlySet<string>): boolean {
  if (r.impossible) return false;
  for (const t of r.tags) if (!itemTags.has(t)) return false;
  for (const site of r.sites) {
    if (
      !domainMatches(
        site,
        (item.source_domain as string | null) ?? (item.source_url as string | null),
      )
    ) {
      return false;
    }
  }
  if (r.excluded.length) {
    const haystack = [
      item.title,
      item.source_title,
      item.source_domain,
      item.source_url,
      item.body_md,
      ...itemTags,
    ]
      .filter((v): v is string => typeof v === 'string')
      .map(words);
    for (const word of r.excluded.map(words)) {
      if (word.length && haystack.some((h) => startsIn(word, h))) return false;
    }
  }
  return true;
}

/** The type, collection, date and color filters (SearchCriteria.passes). */
export function passesCriteria(c: Criteria, item: Row, createdAt: number, inCollection: boolean) {
  if (c.types.length && !c.types.includes(item.type as string)) return false;
  if (c.collectionId && !inCollection) return false;
  if (c.dates) {
    if (c.dates.start !== null && createdAt < c.dates.start) return false;
    if (c.dates.end !== null && createdAt >= c.dates.end) return false;
  }
  if (c.colors.length) {
    const bucket = colorBucket(item.dominant_color as string | null);
    if (!bucket || !c.colors.includes(bucket)) return false;
  }
  return true;
}

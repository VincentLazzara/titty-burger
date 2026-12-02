// What a library view shows (SaverCore `LibraryScope`, `LibraryFilter`, `LibraryQuery.items`): the
// scopes of the sidebar and the filters on top, over the local rows. Cases:
// tools/fixtures/library-scope-cases.json.
import type { Row } from '@saver/extension/sync/merge';
import { add, startOfDay, type Calendar } from './calendar';
import { colorBucket, type ColorBucket } from './colors';
import { buildHierarchy, type Hierarchy } from './hierarchy';
import { compareInstants } from './instant';
import { compareKeys } from './sortKey';
import { isRead, isReadingItem } from './reading';
import {
  ruleMatches,
  ruleOf,
  ruleTextParts,
  ruleWordIndex,
  type RuleContext,
  type SmartRule,
} from './smart_rule';
import { matchesAllPrefixes, words } from './text';

export const CATEGORIES = [
  'quickNotes',
  'bookmarks',
  'links',
  'images',
  'ideas',
  'items',
  'reading',
  'files',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** The type views of the sidebar. "Ideas" are saved text snippets (P-13). */
export const CATEGORY_TYPES: Record<Category, readonly string[]> = {
  quickNotes: ['note'],
  bookmarks: ['bookmark'],
  links: ['link'],
  images: ['image', 'snip'],
  ideas: ['text'],
  items: ['product', 'auction'],
  reading: ['article', 'video'],
  files: ['file'],
};

export type Scope =
  | { kind: 'inbox' }
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'category'; category: Category }
  | { kind: 'collection'; id: string }
  | { kind: 'tag'; norm: string }
  | { kind: 'trash' }
  /**
   * Read later (WP-10.55): reading items not marked read, newest first; `read`, the ones marked
   * read (the design review, SR 10: the page's "Unread · Read" switch, so it is not a dead end).
   */
  | { kind: 'later'; read?: boolean }
  | { kind: 'auctions' }
  | { kind: 'plan' };

export type DatePreset = 'today' | 'pastWeek' | 'pastMonth' | 'pastYear';

export interface LibraryFilter {
  /** Words matched as prefixes of the item's words (the local search field). */
  text?: string;
  /** Empty means every type. */
  types?: readonly string[];
  collectionId?: string | null;
  dates?: DatePreset | null;
  /** Empty means every color. An item without `dominant_color` matches no color. */
  colors?: readonly ColorBucket[];
}

const PRESET_DAYS: Record<DatePreset, number> = {
  today: 0,
  pastWeek: 7,
  pastMonth: 30,
  pastYear: 365,
};

/** The earliest `created_at` a preset matches. */
export function presetStart(preset: DatePreset, now: number, cal: Calendar): number {
  return add(cal, 'day', -PRESET_DAYS[preset], startOfDay(cal, now));
}

/** Trash keeps items this many days (P-12, `02` §9). */
export const TRASH_DAYS = 30;

export function trashDaysLeft(deletedAtMs: number, nowMs: number): number {
  return Math.max(0, TRASH_DAYS - Math.trunc((nowMs - deletedAtMs) / 86_400_000));
}

/** The rows a library read needs, as the account database holds them. */
export interface LibraryRows {
  items: Row[];
  collections: Row[];
  item_collections: Row[];
  item_tags: Row[];
  reading_content: Row[];
  transcripts?: Row[];
}

export interface TagLabel {
  norm: string;
  display: string;
  addedByRule: boolean;
  ruleId: string | null;
  /** The live item_tags rows behind the label (one per name, more after an offline merge). */
  rowIds: string[];
}

export interface TagName {
  norm: string;
  display: string;
  count: number;
}

/** Epoch ms of a UUIDv7 id (its first 48 bits), or 0. */
export function uuid7Ms(id: string): number {
  const hex = id.replaceAll('-', '').slice(0, 12);
  return /^[0-9a-f]{12}$/i.test(hex) ? parseInt(hex, 16) : 0;
}

export function timeOf(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** `created_at`, or the id's time for a local item the server has not answered for yet. */
export function createdMs(item: Row): number {
  return timeOf(item.created_at) ?? uuid7Ms(item.id);
}

const live = (row: Row) => row.deleted_at == null;

/** An item's text-rule words and the text they were read from (ruleTextParts). */
interface RuleWordsEntry {
  parts: readonly unknown[];
  words: string[];
}

/**
 * Text-rule words by item id, kept from one library build to the next (the index is built again on
 * every row change, from rows read again): an item is broken into words again only when its text
 * changed. Each build keeps only the entries it read, so removed items drop out.
 */
let ruleWordsCache = new Map<string, RuleWordsEntry>();

const sameParts = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

// added_at by the instant (core/instant.ts): its echo from the server is spelled another way.
function byAddedThenId(a: Row, b: Row): number {
  return compareInstants(a.added_at, b.added_at) || compareKeys(a.id, b.id);
}

/** One read of the library rows with the lookups every scope needs. */
export class LibraryIndex {
  readonly items: Row[];
  readonly byId = new Map<string, Row>();
  /** Live collections in tree order (depth first, ADR-0018). */
  readonly collections: Row[];
  /** The collection tree; every reader of a collection's parent goes through it. */
  readonly hierarchy: Hierarchy;
  readonly collectionById = new Map<string, Row>();
  /** Item id to the live collections it is in (live memberships of live collections). */
  readonly memberships = new Map<string, Set<string>>();
  /**
   * Smart spaces (WP-10.55, 0041): collection id to its rule, for live collections with a valid one.
   * A rule's matches show in the space beside the items added by hand; they write no membership.
   */
  readonly rules = new Map<string, SmartRule>();
  /** Smart space id to the live items its rule matches now (whether or not they were added by hand). */
  readonly matches = new Map<string, Set<string>>();
  /**
   * Item id to the collections it shows in directly: its memberships and the smart spaces that match
   * it. Pages, counts, covers and the collection tree read this; organizing reads `memberships`.
   */
  readonly shown = new Map<string, Set<string>>();
  /** Item id to its live tag rows, oldest first. */
  readonly tagRows = new Map<string, Row[]>();
  /** Items with a live `reading_content` row (a bookmark made readable counts as Reading). */
  readonly readable = new Set<string>();
  readonly reading = new Map<string, Row>();
  readonly transcripts = new Map<string, Row>();
  private readonly haystacks = new Map<string, string[]>();

  /** `now`: what a rule's "saved within N days" counts back from. */
  constructor(rows: LibraryRows, now: number = Date.now()) {
    this.items = rows.items;
    for (const item of rows.items) this.byId.set(item.id, item);
    // The shown map fills below; the hierarchy reads it lazily (homeIn), so an item a smart
    // subcollection matches reads down into its parent's page under that subcollection.
    this.hierarchy = buildHierarchy(rows.collections, this.shown);
    this.collections = this.hierarchy.ordered().map((e) => e.row);
    for (const c of this.collections) this.collectionById.set(c.id, c);
    for (const m of rows.item_collections) {
      if (!live(m) || !this.collectionById.has(m.collection_id as string)) continue;
      const item = m.item_id as string;
      let set = this.memberships.get(item);
      if (!set) this.memberships.set(item, (set = new Set()));
      set.add(m.collection_id as string);
    }
    for (const t of [...rows.item_tags].filter(live).sort(byAddedThenId)) {
      const item = t.item_id as string;
      let list = this.tagRows.get(item);
      if (!list) this.tagRows.set(item, (list = []));
      list.push(t);
    }
    for (const r of rows.reading_content) {
      this.reading.set(r.id, r);
      if (live(r)) this.readable.add(r.id);
    }
    for (const r of rows.transcripts ?? []) this.transcripts.set(r.id, r);
    for (const [item, set] of this.memberships) this.shown.set(item, new Set(set));
    for (const c of this.collections) {
      const rule = ruleOf(c);
      if (rule) this.rules.set(c.id, rule);
    }
    if (this.rules.size) this.match(now);
  }

  private ruleContext(now: number, next: Map<string, RuleWordsEntry> | null): RuleContext {
    const tags = new Map<string, Set<string>>();
    return {
      tags: (id) => {
        let set = tags.get(id);
        if (!set) tags.set(id, (set = this.tagNorms(id)));
        return set;
      },
      memberships: (id) => this.memberships.get(id),
      now,
      createdMs,
      words: (item) => {
        const parts = ruleTextParts(item);
        let entry = next?.get(item.id) ?? ruleWordsCache.get(item.id);
        if (!entry || !sameParts(entry.parts, parts)) {
          entry = { parts, words: ruleWordIndex(item) };
        }
        // A build keeps what it read; the editor's preview (no build) adds to the kept words, so
        // the next keystroke's preview finds them.
        (next ?? ruleWordsCache).set(item.id, entry);
        return entry.words;
      },
    };
  }

  private *liveItems(): Iterable<Row> {
    for (const item of this.items) {
      if (item.purged_at == null && item.type != null && item.deleted_at == null) yield item;
    }
  }

  /** Every smart space's matches: live items only, rules reading real memberships only. */
  private match(now: number): void {
    const next = new Map<string, RuleWordsEntry>();
    const ctx = this.ruleContext(now, next);
    for (const id of this.rules.keys()) this.matches.set(id, new Set());
    for (const item of this.liveItems()) {
      for (const [id, rule] of this.rules) {
        if (!ruleMatches(rule, item, ctx)) continue;
        this.matches.get(id)!.add(item.id);
        let set = this.shown.get(item.id);
        if (!set) this.shown.set(item.id, (set = new Set()));
        set.add(id);
      }
    }
    // Only a build with a text rule reads words; the others leave the cache for the next one.
    if (next.size) ruleWordsCache = next;
  }

  /** The live items a rule would match now (the editor's preview of a rule not saved yet). */
  matchesFor(rule: SmartRule, now: number = Date.now()): Row[] {
    const ctx = this.ruleContext(now, null);
    return [...this.liveItems()].filter((item) => ruleMatches(rule, item, ctx));
  }

  /** The collection is a smart space (a live collection with a rule). */
  isSmart(collectionId: string): boolean {
    return this.rules.has(collectionId);
  }

  tagNorms(itemId: string): Set<string> {
    return new Set((this.tagRows.get(itemId) ?? []).map((t) => t.tag_norm as string));
  }

  /** One label per name, most recent spelling, in the order the names were first added. */
  labels(itemId: string): TagLabel[] {
    const order: string[] = [];
    const byNorm = new Map<string, TagLabel>();
    for (const row of this.tagRows.get(itemId) ?? []) {
      const norm = row.tag_norm as string;
      let label = byNorm.get(norm);
      if (!label) {
        label = { norm, display: row.tag as string, addedByRule: true, ruleId: null, rowIds: [] };
        order.push(norm);
        byNorm.set(norm, label);
      }
      label.display = row.tag as string;
      label.rowIds.push(row.id);
      if (row.source === 'rule') label.ruleId ??= (row.rule_id as string | null) ?? null;
      else label.addedByRule = false;
    }
    return order.map((n) => byNorm.get(n)!);
  }

  /** Tag names of live items: the most recent spelling and the number of items, by norm. */
  tagNames(): TagName[] {
    const names = new Map<string, { display: string; added: unknown; items: Set<string> }>();
    for (const [itemId, rows] of this.tagRows) {
      const item = this.byId.get(itemId);
      if (!item || item.deleted_at != null || item.purged_at != null) continue;
      for (const row of rows) {
        const norm = row.tag_norm as string;
        const added = row.added_at;
        const entry = names.get(norm);
        if (!entry)
          names.set(norm, { display: row.tag as string, added, items: new Set([itemId]) });
        else {
          entry.items.add(itemId);
          if (compareInstants(added, entry.added) > 0) {
            entry.added = added;
            entry.display = row.tag as string;
          }
        }
      }
    }
    return [...names.entries()]
      .sort(([a], [b]) => compareKeys(a, b))
      .map(([norm, e]) => ({ norm, display: e.display, count: e.items.size }));
  }

  children(id: string | null): Row[] {
    return this.hierarchy.children(id);
  }

  private membersCache: Map<string, Row[]> | null = null;

  /**
   * The live, untrashed items the collection holds directly, newest first: its members and, for a
   * smart space, the items its rule matches.
   */
  membersOf(collectionId: string): Row[] {
    if (!this.membersCache) {
      const out = new Map<string, Row[]>();
      for (const item of this.items) {
        if (item.purged_at != null || item.type == null || item.deleted_at != null) continue;
        for (const c of this.shown.get(item.id) ?? []) {
          const list = out.get(c);
          if (list) list.push(item);
          else out.set(c, [item]);
        }
      }
      for (const list of out.values()) sortForScope(list, false);
      this.membersCache = out;
    }
    return this.membersCache.get(collectionId) ?? [];
  }

  /** The item is a direct member of the collection (an item_collections row). */
  isMember(itemId: string, collectionId: string): boolean {
    return this.memberships.get(itemId)?.has(collectionId) ?? false;
  }

  /** The collection shows the item directly: a member, or a match of its rule. */
  inSpace(itemId: string, collectionId: string): boolean {
    return this.shown.get(itemId)?.has(collectionId) ?? false;
  }

  /** The item shows in the collection or any collection below it (members and rule matches). */
  inCollection(itemId: string, collectionId: string): boolean {
    for (const c of this.shown.get(itemId) ?? []) {
      if (c === collectionId || this.hierarchy.isAncestor(collectionId, c)) return true;
    }
    return false;
  }

  /** The lower-cased words of what local search reads: title, source, note, tags, text. */
  haystack(item: Row): string[] {
    let h = this.haystacks.get(item.id);
    if (!h) {
      const parts = [
        item.title,
        (item.ai_name as { original?: unknown } | undefined)?.original, // the saved title (WP-10.38)
        item.source_title,
        item.source_domain,
        item.source_url,
        item.body_md,
        ...(this.tagRows.get(item.id) ?? []).map((t) => t.tag),
        this.reading.get(item.id)?.text,
        this.transcripts.get(item.id)?.text,
      ];
      h = parts.flatMap((p) => words(typeof p === 'string' ? p : null));
      this.haystacks.set(item.id, h);
    }
    return h;
  }

  /** The items of `scope` and `filter` in display order (newest first; Trash by deletion). */
  query(scope: Scope, filter: LibraryFilter, now: number, cal: Calendar): Row[] {
    if (scope.kind === 'auctions' || scope.kind === 'plan') return [];
    const trash = scope.kind === 'trash';
    const types = filter.types?.length ? new Set(filter.types) : null;
    const colors = filter.colors?.length ? new Set(filter.colors) : null;
    const start = filter.dates ? presetStart(filter.dates, now, cal) : null;
    const text = filter.text?.trim() ?? '';
    const out: Row[] = [];
    for (const item of this.items) {
      if (item.purged_at != null || item.type == null) continue;
      if (trash !== (item.deleted_at != null)) continue;
      if (!this.inScope(item, scope)) continue;
      if (types && !types.has(item.type as string)) continue;
      if (filter.collectionId && !this.inCollection(item.id, filter.collectionId)) continue;
      if (start !== null && createdMs(item) < start) continue;
      if (colors) {
        const bucket = colorBucket(item.dominant_color as string | null);
        if (!bucket || !colors.has(bucket)) continue;
      }
      if (text && !matchesAllPrefixes(text, this.haystack(item))) continue;
      out.push(item);
    }
    return sortForScope(out, trash);
  }

  private inScope(item: Row, scope: Scope): boolean {
    switch (scope.kind) {
      case 'all':
      case 'trash':
        return true;
      case 'inbox':
        return !item.archived && !(this.memberships.get(item.id)?.size ?? 0);
      case 'favorites':
        return Boolean(item.favorite);
      case 'category':
        return (
          CATEGORY_TYPES[scope.category].includes(item.type as string) ||
          (scope.category === 'reading' && this.readable.has(item.id))
        );
      case 'collection':
        return this.inCollection(item.id, scope.id);
      case 'tag':
        return this.tagNorms(item.id).has(scope.norm);
      case 'later':
        return isReadingItem(item, this) && isRead(item) === (scope.read === true);
      default:
        return false;
    }
  }

  /** Live pinned items in strip order: `pin_key` bytewise, ties by id. */
  pinned(): Row[] {
    return this.items
      .filter(
        (i) => i.pin_key != null && i.deleted_at == null && i.purged_at == null && i.type != null,
      )
      .sort(
        (a, b) => compareKeys(a.pin_key as string, b.pin_key as string) || compareKeys(a.id, b.id),
      );
  }
}

export function sortForScope(items: Row[], trash: boolean): Row[] {
  const key = trash ? (i: Row) => timeOf(i.deleted_at) ?? 0 : createdMs;
  return items.sort((a, b) => key(b) - key(a) || compareKeys(b.id, a.id));
}

/** Live collections in tree order: depth first, siblings by `sort_key` then id (ADR-0018). */
export function orderedCollections(collections: Row[]): Row[] {
  return buildHierarchy(collections)
    .ordered()
    .map((e) => e.row);
}

// Search over what is written on collection pages (audit AU-7: ⌘K "Pantry Closet", a to-do on a
// page, found nothing). Every text block (body, headings, lists, to-dos, quotes, callouts) is one
// line; a line matches when every typed word starts one of its words, the same word-prefix rule
// as the items' local search (core/text.ts), so "pant clos" finds "Pantry Closet". Notebook pages are
// note items (notebook.ts): their body_md is already in the items' haystack, not here. A block
// shown on every tab (`frozen`) is one line, under the tab it belongs to (its parent).
//
// The index is built once per read of the page rows and only while a search has text (the
// caller's choice), and a search is a scan of pre-split words: on the real library (105 blocks)
// and a 5 000-block page set it stays far under a frame (page_search.test.ts measures it).
import type { Row } from '@saver/extension/sync/merge';
import { words } from '../text';
import { propsObject } from './style';

/** One matching line on a collection page. */
export interface PageHit {
  collectionId: string;
  blockId: string;
  /** The tab it is written in, or null for the page body. */
  tabId: string | null;
  /** The line as written (its plain text). */
  line: string;
  /** Its text style: body, heading, todo, bullet, … */
  style: string;
  /** A to-do's check, when it is one. */
  checked?: boolean;
}

interface Entry extends PageHit {
  words: string[];
  /** Its tab's place among the tabs ('' for the page body, which comes first). */
  tabKey: string;
  /** The block's place among its siblings (its sort key). */
  key: string;
}

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The plain text of a text block's inline document (text nodes; a hard break is a space). */
export function inlineText(doc: unknown): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: unknown; text?: unknown; content?: unknown };
    if (n.type === 'text' && typeof n.text === 'string') out.push(n.text);
    else if (n.type === 'hardBreak') out.push(' ');
    if (Array.isArray(n.content)) for (const c of n.content) walk(c);
  };
  walk(doc);
  return out.join('').replace(/\s+/g, ' ').trim();
}

export class PageTextIndex {
  private readonly entries: Entry[] = [];

  /**
   * `rows`: page_blocks rows, tombstones included. `liveCollection` says which collections are
   * there (not deleted); lines on other pages, and lines under a deleted tab, are left out.
   */
  constructor(rows: readonly Row[], liveCollection: (id: string) => boolean) {
    const byId = new Map<string, Row>();
    for (const r of rows) byId.set(r.id, r);
    for (const row of rows) {
      if (row.deleted_at != null || row.kind !== 'text') continue;
      const collectionId = typeof row.collection_id === 'string' ? row.collection_id : null;
      if (!collectionId || !liveCollection(collectionId)) continue;
      const props = propsObject(row.block_props);
      const line = inlineText(props.doc);
      if (!line) continue;
      // The tab it is in: the nearest tab above it; nothing deleted on the way.
      let tabId: string | null = null;
      let gone = false;
      let up = typeof row.parent_id === 'string' ? byId.get(row.parent_id) : undefined;
      for (let depth = 0; up && depth < 8; depth++) {
        if (up.deleted_at != null) {
          gone = true;
          break;
        }
        if (up.kind === 'tab') {
          tabId = up.id;
          break;
        }
        up = typeof up.parent_id === 'string' ? byId.get(up.parent_id) : undefined;
      }
      if (gone) continue;
      const style = typeof props.style === 'string' ? props.style : 'body';
      this.entries.push({
        collectionId,
        blockId: row.id,
        tabId,
        line,
        style,
        ...(style === 'todo' ? { checked: props.checked === true } : {}),
        words: words(line),
        tabKey: tabId ? String(byId.get(tabId)?.sort_key ?? '') : '',
        key: typeof row.sort_key === 'string' ? row.sort_key : '',
      });
    }
  }

  get size(): number {
    return this.entries.length;
  }

  /**
   * The lines where every word of `text` starts a word, in the order they show: the pages in
   * `rank`'s order (the sidebar's), then the body before the tabs, the tabs in their order, the
   * lines in theirs. At most `limit`. `collectionId`: only that page's (a search within one).
   */
  search(
    text: string,
    opts: {
      collectionId?: string | null;
      limit?: number;
      rank?: (collectionId: string) => number;
    } = {},
  ): PageHit[] {
    const wanted = words(text);
    if (!wanted.length) return [];
    const limit = opts.limit ?? 50;
    const out: Entry[] = [];
    for (const e of this.entries) {
      if (opts.collectionId && e.collectionId !== opts.collectionId) continue;
      if (wanted.every((w) => e.words.some((h) => h.startsWith(w)))) out.push(e);
    }
    const rank = opts.rank ?? (() => 0);
    out.sort(
      (a, b) =>
        rank(a.collectionId) - rank(b.collectionId) ||
        byKey(a.collectionId, b.collectionId) ||
        byKey(a.tabKey, b.tabKey) ||
        byKey(a.tabId ?? '', b.tabId ?? '') ||
        byKey(a.key, b.key),
    );
    return out.slice(0, limit).map((e) => {
      const hit: PageHit = { ...e };
      delete (hit as Partial<Entry>).words;
      delete (hit as Partial<Entry>).tabKey;
      delete (hit as Partial<Entry>).key;
      return hit;
    });
  }
}

// AI titles (WP-10.38, ADR-0019). The server names saved images, snips, products and auction lots
// (and, WP-10.44, web pages: bookmarks, links, articles and videos)
// and stores the name in item_attributes.ai_* (never in items.title, which keeps the original text).
// The library shows the AI name only while the item's own title is still the one it was made from
// (ai_basis), so a title the user typed always wins; Undo is the user's own override
// user_overrides.ai_title = false. tools/fixtures/ai-title-cases.json holds the rule for every client.
import type { Row } from '@saver/extension/sync/merge';

export interface AiFacts {
  dimensions?: string;
  count?: number;
  materials?: string[];
  brand?: string;
  details?: string[];
  /** Web pages only (WP-10.44): one plain sentence saying what the page is. */
  summary?: string;
}

/** What a library row carries (as `ai_name`) while it shows its AI title in place of its own. */
export interface AiName {
  title: string;
  /** items.title as saved: never lost, shown under the AI name and searched. */
  original: string | null;
  facts: AiFacts | null;
  model: string | null;
  namedAt: string | null;
}

const norm = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Characters of a title that its basis keeps (app_private.ai_title_basis, migration 0033). */
export const BASIS_CHARS = 500;

/**
 * A title as the server keeps it in ai_basis: trimmed, cut to 500 characters (code points, as
 * Postgres counts them) and trimmed again; '' for none. Both sides are compared this way, so a
 * long title still matches its basis.
 */
export function basisOf(v: unknown): string {
  const t = norm(v);
  const chars = Array.from(t);
  return chars.length > BASIS_CHARS ? chars.slice(0, BASIS_CHARS).join('').trim() : t;
}

const usable = (attrs: Row | null | undefined): attrs is Row =>
  !!attrs &&
  attrs.deleted_at == null &&
  typeof attrs.ai_title === 'string' &&
  attrs.ai_title.trim() !== '';

function facts(attrs: Row): AiFacts | null {
  const f = attrs.ai_facts;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  return Object.keys(f).length ? (f as AiFacts) : null;
}

/** The AI name made from this title (it was not typed over), whether on or turned off. */
function current(item: Row, attrs: Row | null | undefined): Row | null {
  if (!usable(attrs)) return null;
  if (basisOf(item.title) !== basisOf(attrs.ai_basis)) return null;
  // Nothing to show when the model kept the title as it was and moved no facts out. A note's
  // facts are its tags, collection and tidied text (WP-10.47), never part of its name.
  if (norm(attrs.ai_title) === norm(item.title) && (item.type === 'note' || !facts(attrs))) {
    return null;
  }
  return attrs;
}

const off = (attrs: Row) =>
  (attrs.user_overrides as Record<string, unknown> | null | undefined)?.ai_title === false;

/** The AI name to show for the item, or null when its own title shows. */
export function aiNameOf(item: Row, attrs: Row | null | undefined): AiName | null {
  const a = current(item, attrs);
  if (!a || off(a)) return null;
  return {
    title: norm(a.ai_title),
    original: typeof item.title === 'string' ? item.title : null,
    facts: facts(a),
    model: typeof a.ai_model === 'string' ? a.ai_model : null,
    namedAt: typeof a.ai_named_at === 'string' ? a.ai_named_at : null,
  };
}

/** After Undo: the AI title the user can bring back, or null. */
export function aiNameOffered(item: Row, attrs: Row | null | undefined): string | null {
  const a = current(item, attrs);
  return a && off(a) ? norm(a.ai_title) : null;
}

/**
 * The items as the library shows them: an item with an AI name gets it as `title` and the name's
 * details as `ai_name`; every other row is the same object. Display only: nothing writes these rows
 * back (every write names its own fields).
 */
export function withAiNames(items: Row[], attributes: Row[] | undefined): Row[] {
  if (!attributes?.length) return items;
  const byId = new Map(attributes.map((a) => [a.id, a]));
  let changed = false;
  const out = items.map((item) => {
    const name = aiNameOf(item, byId.get(item.id));
    if (!name) return item;
    changed = true;
    return { ...item, title: name.title, ai_name: name };
  });
  return changed ? out : items;
}

/** The AI name a library row carries, or null. */
export function aiNameOn(item: Row): AiName | null {
  const n = item.ai_name as AiName | undefined;
  return n && typeof n.title === 'string' ? n : null;
}

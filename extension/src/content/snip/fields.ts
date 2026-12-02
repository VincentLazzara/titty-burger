// The user's context for a snip (caption, collection, tags), shared by the page and the event
// page. No dependency on the databases, so the content script stays small.
import { tagNorm } from '../../sync/tags';

/** Every field is optional for Save. */
export interface SnipFields {
  caption: string;
  /** null: Inbox. */
  collectionId: string | null;
  tags: string[];
}

/** Comma-separated tags: trimmed, empty ones dropped, one per normalized form. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const tag = raw.trim();
    const norm = tagNorm(tag);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(tag);
  }
  return out;
}

/** Fields from a page message: wrong types become empty. */
export function cleanFields(fields: Partial<SnipFields> | undefined): SnipFields {
  const caption = typeof fields?.caption === 'string' ? fields.caption : '';
  const collectionId = typeof fields?.collectionId === 'string' ? fields.collectionId : null;
  const tags = Array.isArray(fields?.tags)
    ? parseTags(fields.tags.filter((t): t is string => typeof t === 'string').join(','))
    : [];
  return { caption, collectionId, tags };
}

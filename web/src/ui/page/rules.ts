// Smart rows (WP-10.15, ADR-0013 §3 `row.rule`): a row whose rule is a list of search chips fills
// itself with the collection's items that match them, as the search bar would find them (the
// chips parser of core/chips.ts). Text matches word prefixes of the rows in this browser only.
import type { Row } from '@saver/extension/sync/merge';
import type { Calendar } from '@/core/calendar';
import { parseChip, passesCriteria, passesLocal, resolveSearch, type Resolved } from '@/core/chips';
import { createdMs, type LibraryIndex } from '@/core/scope';
import { matchesAllPrefixes } from '@/core/text';

export type RuleMatcher = (item: Row, chips: readonly string[]) => boolean;

/** A matcher for buildPage's `matchRule`; each rule is resolved once. */
export function ruleMatcher(index: LibraryIndex, cal: Calendar, now = Date.now()): RuleMatcher {
  const resolved = new Map<string, Resolved>();
  return (item, chips) => {
    const key = JSON.stringify(chips);
    let r = resolved.get(key);
    if (!r) resolved.set(key, (r = resolveSearch([...chips], '', now, cal)));
    const inCollection = r.criteria.collectionId
      ? index.inCollection(item.id, r.criteria.collectionId)
      : true;
    if (!passesCriteria(r.criteria, item, createdMs(item), inCollection)) return false;
    if (!passesLocal(r, item, index.tagNorms(item.id))) return false;
    const text = r.criteria.text.trim();
    return !text || matchesAllPrefixes(text, index.haystack(item));
  };
}

/**
 * A rule as typed into the row's rule field, as the chips the search bar would make: words split
 * on spaces, quoted phrases kept, and the words of a date kept together ("last week",
 * "3 days ago", "march 3 2026"), so the rule means what the same chip means in the search bar.
 */
export function parseRule(text: string, cal: Calendar, now = Date.now()): string[] {
  const tokens: { text: string; quoted: boolean }[] = [];
  for (const m of text.matchAll(/"([^"]*)"|(\S+)/g)) {
    if (m[1] !== undefined) {
      if (m[1].trim()) tokens.push({ text: `"${m[1].trim()}"`, quoted: true });
    } else tokens.push({ text: m[2], quoted: false });
  }
  const out: string[] = [];
  for (let i = 0; i < tokens.length;) {
    let take = 1;
    // The longest run of plain words that reads as one date (dates are at most three words).
    for (let n = Math.min(3, tokens.length - i); n > 1; n--) {
      const run = tokens.slice(i, i + n);
      if (run.some((x) => x.quoted)) continue;
      const phrase = run.map((x) => x.text).join(' ');
      if (parseChip(phrase, now, cal).kind === 'dates') {
        take = n;
        break;
      }
    }
    out.push(
      tokens
        .slice(i, i + take)
        .map((x) => x.text)
        .join(' '),
    );
    i += take;
  }
  return out.slice(0, 32);
}

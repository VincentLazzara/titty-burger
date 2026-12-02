// Words as the search index cuts them: letters and digits, without case or diacritics
// (SaverCore `ChipSearch.Resolved.words`), and the prefix match of the search field.
import { isMachineName, personTitle } from '@saver/extension/acquire/file_rules';

export function words(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
}

/**
 * Whether `needle` appears in `haystack` in a row, the last word as a prefix: `art` matches
 * "Art deco" and "artwork", not "party".
 */
export function startsIn(needle: string[], haystack: string[]): boolean {
  const last = needle[needle.length - 1];
  if (last === undefined || haystack.length < needle.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start++) {
    let ok = true;
    for (let i = 0; i < needle.length - 1; i++) {
      if (haystack[start + i] !== needle[i]) {
        ok = false;
        break;
      }
    }
    if (ok && haystack[start + needle.length - 1].startsWith(last)) return true;
  }
  return false;
}

/** Every word of `query` is a prefix of a word of the item's text (the local search field). */
export function matchesAllPrefixes(query: string, haystack: ReadonlySet<string> | string[]) {
  const wanted = words(query);
  if (!wanted.length) return true;
  const have = [...haystack];
  return wanted.every((w) => have.some((h) => h.startsWith(w)));
}

// A title a person can read (ADR-0018 §8): the machine-name rule and personTitle are the
// extension's (acquire/file_rules.ts), so both clients drop the same names. A file named by its
// content hash or an id is a machine name: cards and captions never show it, and capture does not
// store it as a title. Stored titles are not rewritten. displayTitle, below, is the web's own.
export { isMachineName, personTitle };

/**
 * The item's title as cards, captions, labels and the overlay show it: the title unless it is
 * null, blank or a machine name; for a machine name, the cleaned source host; else null.
 */
export function displayTitle(item: Record<string, unknown>): string | null {
  const title = personTitle(item.title);
  if (title) return title;
  if (typeof item.title !== 'string' || !isMachineName(item.title)) return null;
  if (typeof item.source_domain === 'string' && item.source_domain) return item.source_domain;
  try {
    return item.source_url ? new URL(String(item.source_url)).hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

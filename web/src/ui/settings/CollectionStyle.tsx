// A collection's old local style (WP-10.7), retired into its page (WP-10.15, ADR-0013 §3): the
// popover is gone, and the page's Style panel holds its options, synced. What this browser kept
// (cover, view, accent, card size) seeds the page style on its first edit and shows until then;
// the prefs record itself is kept, so preferences files still import and export it.
import type { PageSeed } from '@/core/page/editor';
import type { Prefs } from '@/prefs/prefs';

/** The library's views as layouts of "Everything else"; a timeline has none. */
const REST_LAYOUT: Record<string, string | null> = {
  masonry: 'masonry',
  list: 'list',
  film: 'film',
  timeline: null,
};

/** The page seed of a collection from this browser's preferences, or null when it has none. */
export function pageSeed(prefs: Pick<Prefs, 'collections'>, collectionId: string): PageSeed | null {
  const style = prefs.collections?.[collectionId];
  if (!style) return null;
  const seed: PageSeed = {};
  if (style.cover) seed.cover = style.cover;
  if (style.accent) seed.accent = style.accent;
  const view = style.view ? REST_LAYOUT[style.view] : null;
  if (view) seed.view = view;
  if (typeof style.density === 'number') seed.density = style.density;
  return Object.keys(seed).length ? seed : null;
}

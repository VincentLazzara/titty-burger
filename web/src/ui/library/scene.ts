// How the main pane changes scene (the user, 2026-11-13: "navigating between pages feel stale ...
// going from navigation switches like different areas should feel more like a transition then
// going from apartments to bathroom, make it match the level of immersion. make it feel alive").
// Each view is a scene: Home, All collections, Auctions, a list (a type, a tag, Trash, a saved
// search), the search results, or a collection's page. A change of scene is one of:
//   area    to another area (Home → a collection, a tag → Auctions): the fullest change, the new
//           scene clears from a soft blur and its parts rise in turn;
//   deeper  to a collection inside the one shown (Apartment → Bathroom): it comes forward a little;
//   up      to a collection the shown one is inside: it settles back;
//   across  to another scene of the same area (a sibling collection, another tag): a short rise.
// A change inside one scene (Home's filters, the search's words, an item opening) is none.
import { scopePath, type Route } from '@/ui/route';

export type SceneShift = 'area' | 'deeper' | 'up' | 'across';

export interface Scene {
  key: string;
  area: 'home' | 'collections' | 'auctions' | 'search' | 'page' | 'list';
  /** The collection a page scene shows. */
  collection: string | null;
}

export function sceneOf(
  route: Route,
  view: { searching: boolean; pageId: string | null; piles: boolean; auctions: boolean },
): Scene {
  if (view.searching) return { key: 'search', area: 'search', collection: null };
  if (view.pageId) return { key: `page:${view.pageId}`, area: 'page', collection: view.pageId };
  if (view.piles) return { key: 'collections', area: 'collections', collection: null };
  if (view.auctions) return { key: 'auctions', area: 'auctions', collection: null };
  if (route.page === 'home') return { key: 'home', area: 'home', collection: null };
  return { key: `list:${scopePath(route.scope)}`, area: 'list', collection: null };
}

/** The change from `prev` to `next`; null when it is the same scene or the first one. */
export function sceneShift(
  prev: Scene | null,
  next: Scene,
  ancestors: (id: string) => readonly string[],
): SceneShift | null {
  if (!prev || prev.key === next.key) return null;
  if (prev.area !== next.area) return 'area';
  if (prev.collection && next.collection) {
    if (ancestors(next.collection).includes(prev.collection)) return 'deeper';
    if (ancestors(prev.collection).includes(next.collection)) return 'up';
  }
  return 'across';
}

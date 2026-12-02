// Routes live in the URL hash (#/, #/c/<id>?item=<id>), so a static host needs no rewrites and the
// sign-in redirect to the site root keeps the view. Home (`#/`, the empty hash) is the landing view
// (WP-10.21, R-01); the legacy hashes #/inbox, #/all, #/favorites, #/serendipity and #/plan keep
// working as Home or Auctions variants and are written back as they came, so a bookmark or a Back
// press never lands somewhere else and a link never changes the stored Home set. The query keys
// `item`, `stack` and `view` are read on every route (07 §6, contract C7).
import { useEffect, useState } from 'react';
import { CATEGORIES, type Category, type Scope } from '@/core/scope';
import { t } from '@/messages/t';

/** A Home filter: Favorites, or one type (R-03). `lots` tells auction lots from products. */
export type HomeFilter = 'favorites' | Category | 'lots';

/** Home's item set: "Not in a collection" (the Inbox scope) or "Everything" (the All scope). */
export type HomeSet = 'unsorted' | 'all';

export interface HomeRoute {
  /** Set by a legacy hash only; Home otherwise shows the stored set. */
  set?: HomeSet;
  filters: HomeFilter[];
  /** #/serendipity: Random for this visit, whatever the Display sort says. */
  sort?: 'random';
}

type Legacy = 'inbox' | 'all' | 'favorites' | 'serendipity' | 'plan';

export interface Route {
  scope: Scope;
  /** The saved search a view shows, when it is one. */
  search: string | null;
  /** The item open in the overlay. */
  item: string | null;
  /** The stack open in its sheet (`?stack=`). */
  stack: string | null;
  /** A page over the library instead of a plain scope: Home, or all collections as piles. */
  page?: Page;
  /** Home's set, filters and sort, on Home only. */
  home?: HomeRoute;
  /** Auctions' view (`?view=priority`), on Auctions only. */
  auctions?: 'all' | 'priority';
  /** The legacy path the route was read from, written back unchanged. */
  legacy?: Legacy;
}

export type Page = 'home' | 'collections';

export const HOME_FILTERS: readonly HomeFilter[] = ['favorites', ...CATEGORIES, 'lots'];
const isFilter = (v: string): v is HomeFilter => (HOME_FILTERS as readonly string[]).includes(v);

/** Favorites first, then at most one type, each once; unknown words are dropped. */
export function cleanFilters(list: readonly string[]): HomeFilter[] {
  const out: HomeFilter[] = [];
  let type = false;
  for (const f of list) {
    if (!isFilter(f) || out.includes(f)) continue;
    if (f === 'favorites') out.unshift(f);
    else if (!type) {
      out.push(f);
      type = true;
    }
  }
  return out;
}

export function parseRoute(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean).map(safeDecode);
  const params = new URLSearchParams(query);
  const base = { search: null, item: params.get('item'), stack: params.get('stack') };
  const filters = (params.get('filter') ?? '').split(',').filter(Boolean);
  const home = (h: Omit<HomeRoute, 'filters'> & { filters?: HomeFilter[] }, legacy?: Legacy) => {
    const r: Route = {
      ...base,
      scope: { kind: h.set === 'all' ? 'all' : 'inbox' },
      page: 'home',
      home: { ...h, filters: cleanFilters([...(h.filters ?? []), ...filters]) },
    };
    if (legacy) r.legacy = legacy;
    return r;
  };
  switch (parts[0]) {
    case undefined:
      return home({});
    case 'inbox':
      return home({ set: 'unsorted' }, 'inbox');
    case 'all':
      return home({ set: 'all' }, 'all');
    case 'favorites':
      // The old Favorites view held every favorite, in a collection or not.
      return home({ set: 'all', filters: ['favorites'] }, 'favorites');
    case 'serendipity':
      return home({ sort: 'random' }, 'serendipity');
    case 'trash':
      return { ...base, scope: { kind: 'trash' } };
    case 'later':
      return {
        ...base,
        scope: parts[1] === 'read' ? { kind: 'later', read: true } : { kind: 'later' },
      };
    case 'auctions':
      return {
        ...base,
        scope: { kind: 'auctions' },
        auctions: params.get('view') === 'priority' ? 'priority' : 'all',
      };
    case 'plan':
      return { ...base, scope: { kind: 'auctions' }, auctions: 'priority', legacy: 'plan' };
    case 'collections':
      return { ...base, scope: { kind: 'all' }, page: 'collections' };
    case 'type':
      if ((CATEGORIES as readonly string[]).includes(parts[1])) {
        return { ...base, scope: { kind: 'category', category: parts[1] as Category } };
      }
      break;
    case 'c':
      if (parts[1]) return { ...base, scope: { kind: 'collection', id: parts[1] } };
      break;
    case 'tag':
      if (parts[1]) return { ...base, scope: { kind: 'tag', norm: parts[1] } };
      break;
    case 'search':
      if (parts[1]) return { ...base, scope: { kind: 'all' }, search: parts[1] };
      break;
  }
  return home({});
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The scope Home shows: the route's own set (legacy hashes), else the stored one. */
export function homeScope(route: Route, stored: HomeSet): Scope {
  const set = route.home?.set ?? stored;
  return { kind: set === 'all' ? 'all' : 'inbox' };
}

/**
 * Home with other filters, on the same address where it can: a legacy #/all keeps its path, but
 * #/favorites without the Favorites filter becomes #/ (its path would bring the filter back).
 */
export function withHome(route: Route, patch: Partial<HomeRoute>): Route {
  const home: HomeRoute = { ...(route.home ?? { filters: [] }), ...patch };
  home.filters = cleanFilters(home.filters);
  const next: Route = { ...route, page: 'home', home, item: null, stack: null };
  if (next.legacy === 'favorites' && !home.filters.includes('favorites')) delete next.legacy;
  return next;
}

/** Plain Home (`#/`) with these filters and the stored set: what the set control goes to. */
export function homeRoute(filters: HomeFilter[] = []): Route {
  return withHome(parseRoute('#/'), { filters });
}

export function scopePath(scope: Scope): string {
  switch (scope.kind) {
    case 'category':
      return `#/type/${scope.category}`;
    case 'collection':
      return `#/c/${encodeURIComponent(scope.id)}`;
    case 'tag':
      return `#/tag/${encodeURIComponent(scope.norm)}`;
    case 'inbox':
    case 'all':
    case 'favorites':
      return '#/';
    case 'plan':
      return '#/auctions';
    case 'later':
      return scope.read ? '#/later/read' : '#/later';
    default:
      return `#/${scope.kind}`;
  }
}

/** The path of what a route shows, without its query (filters, view, stack, item). */
export function routePath(route: Route): string {
  if (route.legacy) return `#/${route.legacy}`;
  if (route.page === 'home') return '#/';
  if (route.page) return `#/${route.page}`;
  return route.search ? `#/search/${encodeURIComponent(route.search)}` : scopePath(route.scope);
}

/** The full hash: the path, then `filter`, `view`, `stack` and `item` when they are set. */
export function formatRoute(route: Route): string {
  const query: string[] = [];
  if (route.page === 'home') {
    const filters = (route.home?.filters ?? []).filter(
      (f) => !(route.legacy === 'favorites' && f === 'favorites'),
    );
    if (filters.length) query.push(`filter=${filters.join(',')}`);
  }
  if (route.auctions === 'priority' && route.legacy !== 'plan') query.push('view=priority');
  if (route.stack) query.push(`stack=${encodeURIComponent(route.stack)}`);
  if (route.item) query.push(`item=${encodeURIComponent(route.item)}`);
  const path = routePath(route);
  return query.length ? `${path}?${query.join('&')}` : path;
}

export function sameScope(a: Scope, b: Scope): boolean {
  return scopePath(a) === scopePath(b);
}

/**
 * The Display settings key of a view (R-17): `home`, `type:<c>`, `tag:<n>`, `search` for saved
 * searches, `trash`; null where the Display bar does not show (collections, Auctions, All
 * collections). A live search over a view uses `search` too; the screen decides that.
 */
export function viewKey(route: Route): string | null {
  if (route.search) return 'search';
  if (route.page === 'home') return 'home';
  if (route.page) return null;
  switch (route.scope.kind) {
    case 'category':
      return `type:${route.scope.category}`;
    case 'tag':
      return `tag:${route.scope.norm}`;
    case 'trash':
      return 'trash';
    case 'later':
      return 'later';
    case 'auctions':
      return 'auctions';
    case 'inbox':
    case 'all':
    case 'favorites':
      return 'home';
    default:
      return null;
  }
}

export interface TitleNames {
  collection(id: string): string | null;
  tag?(norm: string): string | null;
  /** A search (typed text or chips) is showing over the route. */
  searching?: boolean;
}

/** The tab's title (R-11): "Home · Saver", "Lisbon trip · Saver", "Auctions · Saver"… */
export function documentTitle(route: Route, names: TitleNames): string {
  return t('title.page', { name: titleName(route, names) });
}

function titleName(route: Route, names: TitleNames): string {
  if (route.search || names.searching) return t('title.search');
  if (route.page === 'home') return t('title.home');
  if (route.page === 'collections') return t('piles.title');
  const scope = route.scope;
  switch (scope.kind) {
    case 'collection':
      return names.collection(scope.id) ?? t('scope.collectionGone');
    case 'category':
      return t(`category.${scope.category}`);
    case 'tag':
      return `#${names.tag?.(scope.norm) ?? scope.norm}`;
    case 'auctions':
    case 'plan':
      return t('scope.auctions');
    case 'trash':
      return t('scope.trash');
    case 'later':
      return t('scope.later');
    default:
      return t('title.home');
  }
}

// One route for the whole app: every useRoute() reads it, and a go() from any of them (a stack
// tile, the sheet, the screen) tells all of them. A hashchange (Back, a link, a typed address)
// does too.
// One route for every reader: a change of address sets each mounted reader's route in one go, so a
// view transition (setRouteTransition, ui/library/viewTransition.ts) can wrap all of them at once.
const readers = new Set<(route: Route) => void>();
let shown: Route | null = null;
let listening = false;

type RouteTransition = (prev: Route, next: Route, apply: () => void) => void;
let transition: RouteTransition | null = null;

/** Wraps each change of route (the library's scene transitions); returns the undo. */
export function setRouteTransition(fn: RouteTransition): () => void {
  transition = fn;
  return () => {
    if (transition === fn) transition = null;
  };
}

function sync(): void {
  const next = parseRoute(location.hash);
  const prev = shown;
  // Same address, same object: nothing draws again.
  if (prev && formatRoute(prev) === formatRoute(next)) return;
  shown = next;
  const apply = () => {
    for (const set of [...readers]) set(next);
  };
  if (prev && transition) transition(prev, next, apply);
  else apply();
}

export function useRoute(): [Route, (next: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() => shown ?? parseRoute(location.hash));
  useEffect(() => {
    readers.add(setRoute);
    if (!listening) {
      listening = true;
      window.addEventListener('hashchange', sync);
    }
    // The address may have moved between the first render and this effect.
    if (shown && formatRoute(shown) === formatRoute(parseRoute(location.hash))) setRoute(shown);
    else sync();
    return () => {
      readers.delete(setRoute);
      if (!readers.size) {
        listening = false;
        shown = null;
        window.removeEventListener('hashchange', sync);
      }
    };
  }, []);
  const go = (next: Route, replace = false) => {
    const hash = formatRoute(next);
    if (replace) history.replaceState(null, '', hash);
    else history.pushState(null, '', hash);
    sync();
  };
  return [route, go];
}

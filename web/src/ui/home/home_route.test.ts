// vitest:home_route (WP-10.21, R-01, R-11, 07 §6): every hash of the route table parses to its
// route and formats back; legacy hashes give their Home or Auctions variant without touching the
// stored Home set; `viewKey` per route; document titles.
import { describe, expect, it } from 'vitest';
import {
  documentTitle,
  formatRoute,
  homeScope,
  parseRoute,
  routePath,
  viewKey,
  withHome,
} from '@/ui/route';

describe('home routes', () => {
  it('opens Home on the empty hash and on #/', () => {
    for (const hash of ['', '#', '#/']) {
      const r = parseRoute(hash);
      expect(r.page).toBe('home');
      expect(r.home).toEqual({ filters: [] });
      expect(r.stack).toBeNull();
      expect(r.item).toBeNull();
      expect(r.search).toBeNull();
    }
    expect(formatRoute(parseRoute(''))).toBe('#/');
  });

  it('reads Home filters from the query and writes them back', () => {
    const r = parseRoute('#/?filter=favorites,images');
    expect(r.page).toBe('home');
    expect(r.home?.filters).toEqual(['favorites', 'images']);
    expect(formatRoute(r)).toBe('#/?filter=favorites,images');
    // Unknown filters are dropped, duplicates kept once, one type at a time.
    expect(parseRoute('#/?filter=bogus,favorites,favorites').home?.filters).toEqual(['favorites']);
    expect(parseRoute('#/?filter=images,links').home?.filters).toEqual(['images']);
    expect(parseRoute('#/?filter=lots').home?.filters).toEqual(['lots']);
  });

  it('keeps legacy hashes as Home or Auctions variants without rewriting them', () => {
    const inbox = parseRoute('#/inbox');
    expect(inbox.page).toBe('home');
    expect(inbox.home).toEqual({ set: 'unsorted', filters: [] });
    expect(formatRoute(inbox)).toBe('#/inbox');

    const all = parseRoute('#/all');
    expect(all.home).toEqual({ set: 'all', filters: [] });
    expect(formatRoute(all)).toBe('#/all');

    const fav = parseRoute('#/favorites');
    expect(fav.home).toEqual({ set: 'all', filters: ['favorites'] });
    expect(formatRoute(fav)).toBe('#/favorites');

    const shuffle = parseRoute('#/serendipity?item=abc');
    expect(shuffle.page).toBe('home');
    expect(shuffle.home).toEqual({ filters: [], sort: 'random' });
    expect(shuffle.item).toBe('abc');
    expect(formatRoute(shuffle)).toBe('#/serendipity?item=abc');

    const plan = parseRoute('#/plan');
    expect(plan.scope).toEqual({ kind: 'auctions' });
    expect(plan.auctions).toBe('priority');
    expect(plan.page).toBeUndefined();
    expect(formatRoute(plan)).toBe('#/plan');
  });

  it('gives Home the stored set unless the route names one, and never writes it', () => {
    expect(homeScope(parseRoute('#/'), 'unsorted')).toEqual({ kind: 'inbox' });
    expect(homeScope(parseRoute('#/'), 'all')).toEqual({ kind: 'all' });
    expect(homeScope(parseRoute('#/inbox'), 'all')).toEqual({ kind: 'inbox' });
    expect(homeScope(parseRoute('#/all'), 'unsorted')).toEqual({ kind: 'all' });
    expect(homeScope(parseRoute('#/favorites'), 'unsorted')).toEqual({ kind: 'all' });
  });

  it('changes Home filters on the same address, legacy or not', () => {
    expect(formatRoute(withHome(parseRoute('#/'), { filters: ['images'] }))).toBe(
      '#/?filter=images',
    );
    expect(formatRoute(withHome(parseRoute('#/all'), { filters: ['favorites'] }))).toBe(
      '#/all?filter=favorites',
    );
    expect(formatRoute(withHome(parseRoute('#/?filter=images'), { filters: [] }))).toBe('#/');
  });

  it('keeps the other routes as they were', () => {
    const cases: [string, unknown][] = [
      ['#/collections', { page: 'collections', scope: { kind: 'all' } }],
      ['#/c/k1', { scope: { kind: 'collection', id: 'k1' } }],
      ['#/auctions', { scope: { kind: 'auctions' }, auctions: 'all' }],
      ['#/auctions?view=priority', { scope: { kind: 'auctions' }, auctions: 'priority' }],
      ['#/trash', { scope: { kind: 'trash' } }],
      ['#/type/images', { scope: { kind: 'category', category: 'images' } }],
      ['#/tag/lisbon', { scope: { kind: 'tag', norm: 'lisbon' } }],
      ['#/search/s1', { search: 's1' }],
    ];
    for (const [hash, expected] of cases) {
      const r = parseRoute(hash);
      expect(r).toMatchObject(expected as object);
      expect(formatRoute(r)).toBe(hash);
    }
    expect(parseRoute('#/c/k1').page).toBeUndefined();
    expect(parseRoute('#/c/k1').auctions).toBeUndefined();
    expect(routePath(parseRoute('#/c/k1?item=x'))).toBe('#/c/k1');
    // An unknown address is Home.
    expect(parseRoute('#/nowhere').page).toBe('home');
  });

  it('reads item, stack and view on every route', () => {
    const r = parseRoute('#/c/k1?stack=s9&item=i2');
    expect(r.stack).toBe('s9');
    expect(r.item).toBe('i2');
    expect(formatRoute(r)).toBe('#/c/k1?stack=s9&item=i2');
    const h = parseRoute('#/?filter=favorites&stack=s1');
    expect(h.stack).toBe('s1');
    expect(formatRoute(h)).toBe('#/?filter=favorites&stack=s1');
    expect(formatRoute({ ...parseRoute('#/plan'), item: 'x' })).toBe('#/plan?item=x');
  });

  it('names the Display key of each view', () => {
    expect(viewKey(parseRoute('#/'))).toBe('home');
    expect(viewKey(parseRoute('#/inbox'))).toBe('home');
    expect(viewKey(parseRoute('#/serendipity'))).toBe('home');
    expect(viewKey(parseRoute('#/type/images'))).toBe('type:images');
    expect(viewKey(parseRoute('#/tag/lisbon'))).toBe('tag:lisbon');
    expect(viewKey(parseRoute('#/search/s1'))).toBe('search');
    expect(viewKey(parseRoute('#/trash'))).toBe('trash');
    expect(viewKey(parseRoute('#/c/k1'))).toBeNull();
    // Auctions has its layouts too (WP-10.37), with one key for both addresses.
    expect(viewKey(parseRoute('#/auctions'))).toBe('auctions');
    expect(viewKey(parseRoute('#/auctions?view=priority'))).toBe('auctions');
    expect(viewKey(parseRoute('#/plan'))).toBe('auctions');
    expect(viewKey(parseRoute('#/collections'))).toBeNull();
  });

  it('titles the document after what it shows', () => {
    const names = { collection: (id: string) => (id === 'k1' ? 'Lisbon trip' : null) };
    expect(documentTitle(parseRoute('#/'), names)).toBe('Home · Saver');
    expect(documentTitle(parseRoute('#/inbox'), names)).toBe('Home · Saver');
    expect(documentTitle(parseRoute('#/c/k1'), names)).toBe('Lisbon trip · Saver');
    expect(documentTitle(parseRoute('#/auctions'), names)).toBe('Auctions · Saver');
    expect(documentTitle(parseRoute('#/plan'), names)).toBe('Auctions · Saver');
    expect(documentTitle(parseRoute('#/search/s1'), names)).toBe('Search · Saver');
    expect(documentTitle(parseRoute('#/'), { ...names, searching: true })).toBe('Search · Saver');
    expect(documentTitle(parseRoute('#/type/images'), names)).toBe('Images · Saver');
    expect(documentTitle(parseRoute('#/trash'), names)).toBe('Trash · Saver');
    expect(documentTitle(parseRoute('#/collections'), names)).toBe('All collections · Saver');
    expect(documentTitle(parseRoute('#/tag/lisbon'), names)).toBe('#lisbon · Saver');
  });
});

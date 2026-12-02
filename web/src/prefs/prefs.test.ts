// vitest:prefs (WP-10.7, WP-10.28): defaults, per-collection overrides, the preferences file round
// trip, files that are refused, and Display settings per view (C8). The whole record lives in this
// browser; its synced keys also follow the user (synced_prefs.test.ts); the file carries all of it.
import Dexie from 'dexie';
import { SaverDB } from '@saver/extension/sync/db';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { WebLocalDB } from './db';
import {
  DEFAULT_DISPLAY,
  DEFAULT_PREFS,
  DENSITY_WIDTHS,
  displayEverywhere,
  displayFor,
  exportPrefs,
  ImportError,
  LAYOUTS,
  normalizePrefs,
  parseImport,
  SORTS,
  viewFor,
  VIEW_DEFAULTS,
  withDisplay,
} from './prefs';

describe('preferences', () => {
  it('starts from the defaults and drops values it does not know', () => {
    expect(normalizePrefs(undefined)).toEqual(DEFAULT_PREFS);
    const p = normalizePrefs({
      theme: 'neon',
      preset: 'darkroom',
      accent: '#BE185D',
      density: 9,
      view: 'film',
      cacheCapMb: 1,
      collections: { c1: { view: 'carousel', accent: 'red', density: 0, roll: 'x'.repeat(99) } },
    });
    expect(p.theme).toBe('system');
    expect(p.preset).toBe('darkroom');
    expect(p.accent).toBe('#be185d');
    expect(p.density).toBe(DEFAULT_PREFS.density);
    expect(p.view).toBe('film');
    expect(p.cacheCapMb).toBe(DEFAULT_PREFS.cacheCapMb);
    expect(p.collections.c1).toEqual({ density: 0, roll: 'x'.repeat(60) });
    expect(DENSITY_WIDTHS[DEFAULT_PREFS.density]).toBe(300);
  });

  it('lets a collection override the view, size and accent', () => {
    const p = normalizePrefs({
      view: 'list',
      density: 1,
      collections: { trip: { view: 'film', accent: '#0f766e' } },
    });
    expect(viewFor(p, 'trip')).toEqual({ view: 'film', density: 1, accent: '#0f766e' });
    expect(viewFor(p, 'other')).toEqual({ view: 'list', density: 1, accent: null });
    expect(viewFor(p, null)).toEqual({ view: 'list', density: 1, accent: null });
  });

  it('round-trips through the preferences file', () => {
    const prefs = normalizePrefs({
      preset: 'paper',
      font: 'serif',
      collections: { a: { cover: 'i1' } },
    });
    const searches = [{ id: 's1', name: 'Brass', chips: ['#brass', 'images'], createdAt: 5 }];
    const back = parseImport(exportPrefs(prefs, searches, 0));
    expect(back.prefs).toEqual(prefs);
    expect(back.searches).toEqual(searches);
  });

  it('refuses a file that is not a preferences file', () => {
    expect(() => parseImport('{nope')).toThrow(ImportError);
    expect(() => parseImport('[]')).toThrow(ImportError);
    expect(() => parseImport(JSON.stringify({ format: 'other', version: 1 }))).toThrow(ImportError);
    expect(() =>
      parseImport(JSON.stringify({ format: 'saver-web-preferences', version: 2, prefs: {} })),
    ).toThrow(ImportError);
  });

  it('keeps bad saved searches out of an import', () => {
    const file = JSON.stringify({
      format: 'saver-web-preferences',
      version: 1,
      prefs: {},
      saved_searches: [
        { id: 's', name: 'ok', chips: ['a'] },
        { id: 7 },
        { id: 't', name: 'x', chips: [1] },
      ],
    });
    expect(parseImport(file).searches.map((s) => s.id)).toEqual(['s']);
  });

  it('drops a view’s own Display settings once they match the default again (QA)', () => {
    const own = withDisplay(normalizePrefs({}), 'home', { layout: 'grid' });
    expect(own.display.home).toBeDefined();
    const back = withDisplay(own, 'home', {
      layout: DEFAULT_DISPLAY.layout,
      gap: DEFAULT_DISPLAY.gap,
    });
    expect(back.display.home).toBeUndefined();
    expect(displayFor(back, 'home')).toEqual(DEFAULT_DISPLAY);
    // The default view itself keeps its entry.
    const base = withDisplay(normalizePrefs({}), 'default', { layout: 'grid' });
    expect(withDisplay(base, 'default', { layout: 'masonry' }).display.default).toBeDefined();
  });

  it('starts Auctions on big cards in a Grid until a default or its own says otherwise (WP-10.37)', () => {
    const p = normalizePrefs({});
    expect(displayFor(p, 'auctions')).toEqual({ ...DEFAULT_DISPLAY, ...VIEW_DEFAULTS.auctions });
    expect(displayFor(p, 'auctions').layout).toBe('grid');
    // Its own settings drop once they match where it starts, not the library's default.
    const own = withDisplay(p, 'auctions', { layout: 'masonry', gap: DEFAULT_DISPLAY.gap });
    expect(own.display.auctions?.layout).toBe('masonry');
    const back = withDisplay(own, 'auctions', { ...VIEW_DEFAULTS.auctions });
    expect(back.display.auctions).toBeUndefined();
    // "Use everywhere" elsewhere reaches Auctions too.
    const everywhere = displayEverywhere(withDisplay(p, 'home', { layout: 'list' }), 'home');
    expect(displayFor(everywhere, 'auctions').layout).toBe('list');
  });

  it('keeps Display settings per view, over the default ones (C8)', () => {
    const p = withDisplay(normalizePrefs({}), 'home', { layout: 'grid', size: 9999, gap: -4 });
    expect(displayFor(p, 'home')).toEqual({
      ...DEFAULT_DISPLAY,
      layout: 'grid',
      size: 640,
      gap: 0,
    });
    expect(displayFor(p, 'type:images')).toEqual(DEFAULT_DISPLAY);
    expect(displayFor(p, null)).toEqual(DEFAULT_DISPLAY);
    const everywhere = displayEverywhere(withDisplay(p, 'tag:brass', { names: false }), 'home');
    expect(everywhere.display).toEqual({ default: displayFor(p, 'home') });
    expect(displayFor(everywhere, 'tag:brass').layout).toBe('grid');
    expect(LAYOUTS).toEqual(['grid', 'masonry', 'justified', 'list', 'film']);
    expect(SORTS).toEqual(['newest', 'updated', 'random']);
    expect(DEFAULT_PREFS.homeSet).toBe('unsorted');
    expect(normalizePrefs({ homeSet: 'all' }).homeSet).toBe('all');
    expect(normalizePrefs({ homeSet: 'weird' }).homeSet).toBe('unsorted');
    // All collections as piles or folders (WP-10.62).
    expect(DEFAULT_PREFS.collectionsLook).toBe('piles');
    expect(normalizePrefs({ collectionsLook: 'folders' }).collectionsLook).toBe('folders');
    expect(normalizePrefs({ collectionsLook: 'tiles' }).collectionsLook).toBe('piles');
  });

  it('stays out of the synced account database, on the one Dexie the engine uses', () => {
    const local = new WebLocalDB('u', { indexedDB: new IDBFactory(), IDBKeyRange });
    expect(local.name).toBe('saver-web-prefs-u');
    // Browser-only tables (WP-10.26 adds `alerts`); none of the synced account database's.
    const names = local.tables.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['cache', 'drafts', 'prefs', 'searches']));
    expect(names).not.toContain('rows');
    expect(names).not.toContain('outbox');
    // Two copies of Dexie would make liveQuery miss the engine's writes.
    expect(Object.getPrototypeOf(Object.getPrototypeOf(local)).constructor).toBe(Dexie);
    expect(SaverDB.prototype instanceof Dexie).toBe(true);
  });
});

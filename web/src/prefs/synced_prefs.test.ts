// vitest:synced_prefs (WP-10.28, R-52, ADR-0015 §5): which preferences follow the user between
// browsers (user_settings.web_prefs) and which stay in this one; writes are per key, through the
// engine, and make the user_settings row when it is missing; a pulled change applies without a
// reload; the old view and density become `display.default` once; export and import keep working.
// Dexie's liveQuery reads the global IndexedDB key ranges.
import 'fake-indexeddb/auto';
import { IDBKeyRange } from 'fake-indexeddb';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '@/test/account';
import { WebLocalDB } from './db';
import {
  DEFAULT_DISPLAY,
  DEFAULT_PREFS,
  displayEverywhere,
  displayFor,
  exportPrefs,
  normalizePrefs,
  parseImport,
  withDisplay,
  type Prefs,
} from './prefs';
import {
  applySynced,
  diffSynced,
  MAX_WEB_PREFS_BYTES,
  PrefsSync,
  SYNCED_KEYS,
  syncedMap,
  SyncedPrefs,
} from './synced';

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const userId = uuid7();
  const { account, idb } = await offlineAccount(userId);
  const local = new WebLocalDB(userId, { indexedDB: idb, IDBKeyRange });
  return { account, local, synced: new SyncedPrefs(account, local) };
}

describe('synced and local keys', () => {
  it('syncs the look, Home set, film grouping and each Display key, and nothing device-bound', () => {
    const prefs = normalizePrefs({
      theme: 'dark',
      accent: '#0f766e',
      keepOffline: true,
      cacheCapMb: 900,
      collections: { c1: { accent: '#be185d' } },
      display: { default: { layout: 'grid' }, 'type:images': { size: 400 } },
    });
    const map = syncedMap(prefs);
    expect(Object.keys(map).sort()).toEqual(
      [...SYNCED_KEYS, 'display.default', 'display.type:images'].sort(),
    );
    expect(map.theme).toBe('dark');
    expect(map['display.type:images']).toEqual({ ...DEFAULT_DISPLAY, size: 400 });
    for (const key of ['keepOffline', 'cacheCapMb', 'collections', 'view', 'density']) {
      expect(map).not.toHaveProperty(key);
    }
  });

  it('names only the keys that changed, and a Display key that went as null', () => {
    const before = normalizePrefs({ display: { home: { layout: 'list' } } });
    let after: Prefs = { ...before, theme: 'light', keepOffline: true };
    expect(diffSynced(before, after)).toEqual({ theme: 'light' });
    after = withDisplay(before, 'type:links', { gap: 8 });
    expect(diffSynced(before, after)).toEqual({
      'display.type:links': { ...DEFAULT_DISPLAY, gap: 8 },
    });
    after = displayEverywhere(before, 'home');
    expect(diffSynced(before, after)).toEqual({
      'display.default': { ...DEFAULT_DISPLAY, layout: 'list' },
      'display.home': null,
    });
  });

  it('applies a synced map over this browser and keeps its local keys', () => {
    const mine = normalizePrefs({
      theme: 'light',
      keepOffline: true,
      cacheCapMb: 900,
      display: { home: { layout: 'film' } },
    });
    const next = applySynced(
      mine,
      { theme: 'dark', accent: 'red', font: 'serif', 'display.default': { layout: 'grid' } },
      { authoritative: true },
    );
    expect(next.theme).toBe('dark');
    expect(next.font).toBe('serif');
    expect(next.accent).toBe(mine.accent); // not a colour: ignored
    expect(next.keepOffline).toBe(true);
    expect(next.cacheCapMb).toBe(900);
    // The synced map holds every Display key once this browser has written its own.
    expect(next.display).toEqual({ default: { ...DEFAULT_DISPLAY, layout: 'grid' } });
    // Before that, its own keys stay.
    const early = applySynced(
      mine,
      { 'display.default': { layout: 'grid' } },
      {
        authoritative: false,
      },
    );
    expect(Object.keys(early.display).sort()).toEqual(['default', 'home']);
  });
});

describe('writes through the engine', () => {
  it('makes the user_settings row when it is missing and writes one key per change', async () => {
    const { account, local, synced } = await setup();
    expect(await account.store.row('user_settings', account.userId)).toBeNull();
    await synced.write({ theme: 'dark' });
    await synced.write({ 'display.home': { ...DEFAULT_DISPLAY, layout: 'grid' } });
    const row = await account.store.row('user_settings', account.userId);
    expect(row?.web_prefs).toEqual({
      theme: 'dark',
      'display.home': { ...DEFAULT_DISPLAY, layout: 'grid' },
    });
    const ops = (await account.store.outbox()).map((o) => o.change);
    expect(ops.map((c) => [c.entity, c.id, Object.keys(c.fields ?? {})])).toEqual([
      ['user_settings', account.userId, ['web_prefs']],
      ['user_settings', account.userId, ['web_prefs']],
    ]);
    expect(ops[1].fields?.web_prefs).toEqual({
      'display.home': { ...DEFAULT_DISPLAY, layout: 'grid' },
    });
    // Each key carries its own version, so the server merges it alone.
    expect(Object.keys(ops[1].versions ?? {})).toEqual(['web_prefs.display.home']);
    account.close();
    local.close();
  });

  it('never writes a map the server would refuse', async () => {
    const { account, local, synced } = await setup();
    await expect(synced.write({ big: 'x'.repeat(MAX_WEB_PREFS_BYTES) })).rejects.toThrow();
    expect(await account.store.outbox()).toEqual([]);
    account.close();
    local.close();
  });

  it('applies a pulled change without a reload', async () => {
    const { account, local, synced } = await setup();
    const seen: (Record<string, unknown> | null)[] = [];
    const stop = synced.watch((map) => seen.push(map));
    await until(() => seen.length === 1);
    expect(seen[0]).toBeNull();
    await seed(account, [
      {
        entity: 'user_settings',
        row: {
          id: account.userId,
          user_id: account.userId,
          web_prefs: { theme: 'dark', accent: '#be185d' },
          field_versions: {},
        },
      },
    ]);
    await until(() => seen.length === 2);
    const prefs = applySynced(DEFAULT_PREFS, seen[1], { authoritative: true });
    expect([prefs.theme, prefs.accent]).toEqual(['dark', '#be185d']);
    stop();
    account.close();
    local.close();
  });

  it('fills keys nobody synced with this browser’s choices, once, after a pull', async () => {
    const { account, local, synced } = await setup();
    await seed(account, [
      {
        entity: 'user_settings',
        row: { id: account.userId, web_prefs: { theme: 'dark' }, field_versions: {} },
      },
    ]);
    const mine = normalizePrefs({ theme: 'light', font: 'serif', view: 'list', density: 1 });
    expect(await synced.isSeeded()).toBe(false);
    expect(await synced.seed(mine)).toEqual({
      font: 'serif',
      'display.default': { ...DEFAULT_DISPLAY, layout: 'list', size: 240 },
    });
    expect(await synced.isSeeded()).toBe(true);
    // The other browser's theme stays; a second seed writes nothing.
    expect((await synced.read())?.theme).toBe('dark');
    expect(await synced.seed({ ...mine, cards: 'flat' })).toEqual({});
    account.close();
    local.close();
  });
});

describe('a tab’s preferences', () => {
  it('show a change at once and write a drag of changes as one map write', async () => {
    const { account, local, synced } = await setup();
    const tab = new PrefsSync(synced, { delayMs: 20 });
    await tab.load();
    const stop = tab.start();
    tab.update((p) => withDisplay(p, 'home', { size: 300 }));
    tab.update((p) => withDisplay(p, 'home', { size: 340 }));
    tab.update((p) => ({ ...p, keepOffline: true }));
    expect(displayFor(tab.prefs, 'home').size).toBe(340);
    expect(await account.store.outbox()).toEqual([]);
    await sleep(60);
    const ops = await account.store.outbox();
    expect(ops.map((o) => o.change.fields?.web_prefs)).toEqual([
      { 'display.home': { ...DEFAULT_DISPLAY, size: 340 } },
    ]);
    // The device-bound key stays in this browser's record only.
    expect((await local.prefs.get('prefs'))?.value).toMatchObject({ keepOffline: true });
    stop();
    account.close();
    local.close();
  });

  it('take another browser’s change from a pull, and keep a key that waits to be written', async () => {
    const { account, local, synced } = await setup();
    const tab = new PrefsSync(synced, { delayMs: 10_000 });
    await tab.load();
    const shown: Prefs[] = [];
    tab.subscribe((p) => shown.push(p));
    const stop = tab.start();
    tab.update((p) => ({ ...p, font: 'serif' }));
    await seed(account, [
      {
        entity: 'user_settings',
        row: {
          id: account.userId,
          web_prefs: { theme: 'dark', font: 'humanist' },
          field_versions: {},
        },
      },
    ]);
    await until(() => tab.prefs.theme === 'dark');
    expect(tab.prefs.font).toBe('serif');
    await tab.flush();
    expect((await synced.read())?.font).toBe('serif');
    expect(shown.length).toBeGreaterThan(1);
    stop();
    account.close();
    local.close();
  });

  it('fill unsynced keys with this browser’s choices after the first good sync', async () => {
    const { account, local, synced } = await setup();
    await local.prefs.put({ key: 'prefs', value: { theme: 'dark', view: 'film', density: 3 } });
    const tab = new PrefsSync(synced);
    expect((await tab.load()).theme).toBe('dark');
    const stop = tab.start();
    await account.store.put('last_sync_at', new Date().toISOString());
    let map: Record<string, unknown> | null = null;
    while (!map) {
      await sleep(10);
      map = await synced.read();
    }
    expect(map).toEqual({
      theme: 'dark',
      'display.default': { ...DEFAULT_DISPLAY, layout: 'film', size: 400 },
    });
    expect(await synced.isSeeded()).toBe(true);
    stop();
    account.close();
    local.close();
  });

  it('wait for a sync of this session: a last_sync_at left from before says nothing about the row', async () => {
    const { account, local, synced } = await setup();
    // Signed in yesterday, before web_prefs existed: the local row has no map yet.
    await account.store.put('last_sync_at', new Date(Date.now() - 86_400_000).toISOString());
    await local.prefs.put({ key: 'prefs', value: { theme: 'dark', accent: '#c0306a' } });
    const tab = new PrefsSync(synced);
    await tab.load();
    const stop = tab.start();
    await sleep(80);
    expect(await synced.isSeeded()).toBe(false);
    expect(await account.store.outbox()).toEqual([]);
    // This session's pull brings the map another browser seeded first; then the sync ends.
    await seed(account, [
      {
        entity: 'user_settings',
        row: {
          id: account.userId,
          web_prefs: { theme: 'light', accent: '#2a9d8f' },
          field_versions: {},
        },
      },
    ]);
    await account.store.put('last_sync_at', new Date().toISOString());
    await until(() => tab.prefs.theme === 'light' && tab.prefs.accent === '#2a9d8f');
    while (!(await synced.isSeeded())) await sleep(10);
    const map = await synced.read();
    expect(map?.theme).toBe('light');
    expect(map?.accent).toBe('#2a9d8f');
    stop();
    account.close();
    local.close();
  });
});

describe('a server without the column yet', () => {
  it('keeps the changes in this browser and sends them once it can', async () => {
    const { account, local, synced } = await setup();
    let ready = false;
    const first = new PrefsSync(synced, { delayMs: 5, serverHasColumn: async () => ready });
    await first.load();
    first.update((p) => ({ ...p, theme: 'dark' }));
    await first.flush();
    expect(await account.store.outbox()).toEqual([]);
    expect(first.prefs.theme).toBe('dark');
    // A reload keeps them waiting, and shows them.
    ready = true;
    const second = new PrefsSync(synced, { serverHasColumn: async () => ready });
    expect((await second.load()).theme).toBe('dark');
    let map: Record<string, unknown> | null = null;
    while (!map) {
      await sleep(10);
      map = await synced.read();
    }
    expect(map).toEqual({ theme: 'dark' });
    account.close();
    local.close();
  });
});

describe('the old view and density', () => {
  it('become display.default once: Timeline is Masonry, the steps are card widths', () => {
    expect(displayFor(normalizePrefs({ view: 'timeline', density: 0 }), 'home')).toEqual({
      ...DEFAULT_DISPLAY,
      layout: 'masonry',
      size: 180,
    });
    expect(normalizePrefs({ view: 'film', density: 4 }).display.default).toEqual({
      ...DEFAULT_DISPLAY,
      layout: 'film',
      size: 520,
    });
    // The old defaults carry no choice: the new defaults apply.
    expect(normalizePrefs({ view: 'masonry', density: 2 }).display).toEqual({});
    // A record that has Display settings is never migrated again.
    expect(normalizePrefs({ view: 'list', density: 3, display: {} }).display).toEqual({});
    // The old fields stay for older code and files.
    expect(normalizePrefs({ view: 'list', density: 3 })).toMatchObject({
      view: 'list',
      density: 3,
    });
  });

  it('keeps Home’s set and every view’s settings through export and import', () => {
    const prefs = withDisplay(
      { ...normalizePrefs({ theme: 'dark' }), homeSet: 'all' },
      'tag:brass',
      { layout: 'justified', names: false },
    );
    const back = parseImport(exportPrefs(prefs, [], 0));
    expect(back.prefs).toEqual(prefs);
    // A file from before WP-10.28 imports with its view as the default Display settings.
    const old = JSON.stringify({
      format: 'saver-web-preferences',
      version: 1,
      prefs: { view: 'list', density: 0 },
    });
    expect(parseImport(old).prefs.display.default).toMatchObject({ layout: 'list', size: 180 });
  });
});

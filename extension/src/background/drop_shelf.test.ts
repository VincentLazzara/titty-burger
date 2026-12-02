// vitest:drop_shelf_registration (WP-10.61): the shelf's content script runs only where Firefox
// gave access: every site with <all_urls>, else the sites granted one by one, never the
// extension's own server; with <all_urls> it is excluded from the built-in and chosen servers and
// the web library; the option off unregisters it; newly matched sites get it injected.
import { describe, expect, it } from 'vitest';
import {
  DropShelf,
  excluded,
  serverPatterns,
  shelfExcludes,
  shelfMatches,
  type ShelfApi,
  type ShelfScript,
} from './drop_shelf';

const SERVER = 'http://127.0.0.1:54321/*';

describe('shelfMatches', () => {
  it('all sites, else the granted http(s) sites without the server', () => {
    expect(shelfMatches(['<all_urls>', SERVER], [SERVER])).toEqual(['<all_urls>']);
    expect(
      shelfMatches(
        ['https://b.example/*', SERVER, '*://a.example/*', 'https://b.example/*'],
        [SERVER],
      ),
    ).toEqual(['*://a.example/*', 'https://b.example/*']);
    expect(shelfMatches([SERVER], [SERVER])).toEqual([]);
  });

  it('a server chosen in the options is not a site either', () => {
    const custom = serverPatterns('https://abc.supabase.co');
    expect(custom).toEqual(['https://abc.supabase.co/*']);
    expect(serverPatterns('http://192.168.1.20:54321')).toEqual([
      'http://192.168.1.20:54321/*',
      'http://192.168.1.20/*',
    ]);
    expect(
      shelfMatches(['https://abc.supabase.co/*', 'https://a.example/*'], [SERVER, ...custom]),
    ).toEqual(['https://a.example/*']);
  });
});

describe('shelfExcludes', () => {
  it('the built-in server, a chosen server and the web library, without ports', () => {
    const excludes = shelfExcludes([
      'http://127.0.0.1:54321',
      'https://abc.supabase.co',
      'https://saver-library.pages.dev',
      'https://abc.supabase.co/',
      '',
      'not a url',
      'ftp://files.example',
    ]);
    expect(excludes).toEqual([
      'http://127.0.0.1/*',
      'https://abc.supabase.co/*',
      'https://saver-library.pages.dev/*',
    ]);
    // Every pattern serverPatterns gives a server's grant is covered (the port-less one).
    for (const p of serverPatterns('http://127.0.0.1:54321')) {
      expect(excluded(p.replace('/*', '/rest/v1/'), excludes)).toBe(true);
    }
    expect(excluded('https://saver-library.pages.dev/#/?item=1', excludes)).toBe(true);
    expect(excluded('https://shop.example/a', excludes)).toBe(false);
    expect(excluded(undefined, excludes)).toBe(false);
  });
});

const PAGES = ['http://127.0.0.1:54321', 'https://saver-library.pages.dev'];
const EXCLUDES = ['http://127.0.0.1/*', 'https://saver-library.pages.dev/*'];

function fakeApi(granted: string[], on = true) {
  const calls: string[] = [];
  let registered: ShelfScript | null = null;
  let pages = PAGES;
  const api: ShelfApi = {
    granted: async () => granted,
    ownHosts: async () => [SERVER],
    ownPages: async () => pages,
    option: async () => on,
    registered: async () => registered,
    async register(script, existing) {
      calls.push(
        `${existing ? 'update' : 'register'}:${JSON.stringify(script?.matches ?? null)}` +
          (script ? ` excluding ${JSON.stringify(script.excludeMatches)}` : ''),
      );
      registered = script;
    },
    async inject(matches, excludes) {
      calls.push(`inject:${JSON.stringify(matches)} excluding ${JSON.stringify(excludes)}`);
    },
  };
  return {
    api,
    calls,
    set(next: string[], nextOn = on) {
      granted = next;
      on = nextOn;
    },
    pages(next: string[]) {
      pages = next;
    },
  };
}

describe('DropShelf.update', () => {
  it('registers, injects new sites, updates on a grant and unregisters when off', async () => {
    const f = fakeApi([SERVER]);
    const shelf = new DropShelf({ log: () => undefined }, f.api);
    await shelf.update();
    expect(f.calls).toEqual([]);
    f.set(['https://a.example/*', SERVER]);
    await shelf.update();
    await shelf.update();
    f.set(['<all_urls>']);
    await shelf.update();
    f.set(['<all_urls>'], false);
    await shelf.update();
    expect(f.calls).toEqual([
      `register:["https://a.example/*"] excluding ${JSON.stringify(EXCLUDES)}`,
      `inject:["https://a.example/*"] excluding ${JSON.stringify(EXCLUDES)}`,
      `update:["<all_urls>"] excluding ${JSON.stringify(EXCLUDES)}`,
      `inject:["<all_urls>"] excluding ${JSON.stringify(EXCLUDES)}`,
      'update:null',
    ]);
  });

  it('a server chosen in the options changes the exclusions', async () => {
    const f = fakeApi(['<all_urls>']);
    const shelf = new DropShelf({ log: () => undefined }, f.api);
    await shelf.update();
    f.pages([...PAGES, 'https://abc.supabase.co']);
    await shelf.update();
    await shelf.update();
    expect(f.calls).toEqual([
      `register:["<all_urls>"] excluding ${JSON.stringify(EXCLUDES)}`,
      `inject:["<all_urls>"] excluding ${JSON.stringify(EXCLUDES)}`,
      `update:["<all_urls>"] excluding ${JSON.stringify([EXCLUDES[0], 'https://abc.supabase.co/*', EXCLUDES[1]])}`,
    ]);
  });
});

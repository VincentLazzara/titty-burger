// The in-page drop shelf's content script (WP-10.61, content/drop). A content script runs only on
// pages the extension has host access to, and the manifest asks for none at install (optional
// <all_urls>). So the event page registers content/drop.js for the origins Firefox granted: every
// site after "Access to all websites" (options), else the sites granted one by one (hover-save,
// Amazon visits, image saves that asked). The option "Show a drop target when I drag on a page"
// (storage.local, this Firefox only, default on) turns it off. The registration follows grants and
// the option: permissions.onAdded/onRemoved and storage.onChanged call update(). It never runs on
// the extension's own pages on the web: the built-in server, a server chosen in the options and the
// web library (excludeMatches, shelfExcludes), which <all_urls> would otherwise cover.
import { originPattern } from '../acquire/plan';
import { readShelfOption } from '../drop/shelf_option';
import { builtLibraryUrl } from '../ui/library';
import { errorFields, type Logger } from './log';
import { defaultServer, readServer } from './server';
import { StorageLocal } from './storage';

export { SHELF_OPTION_KEY, readShelfOption, writeShelfOption } from '../drop/shelf_option';

export const SHELF_SCRIPT_ID = 'saver-drop-shelf';
const SHELF_SCRIPT = '/content/drop.js';
const ALL_SITES = '<all_urls>';

/** The patterns that name a server's origin: with its port, and as a match pattern without. */
export function serverPatterns(serverUrl: string): string[] {
  try {
    const u = new URL(serverUrl);
    return [...new Set([`${u.origin}/*`, `${u.protocol}//${u.hostname}/*`])];
  } catch {
    return [];
  }
}

/**
 * The match patterns of the shelf: <all_urls> when granted, else the granted http(s) site
 * patterns, without the extension's own servers (the built-in one is a manifest host permission;
 * a server chosen in the options was granted for sync, not as a site). Sorted, so an unchanged set
 * does not update the registration.
 */
export function shelfMatches(granted: string[], ownHosts: string[]): string[] {
  if (granted.includes(ALL_SITES)) return [ALL_SITES];
  const own = new Set(ownHosts);
  return [
    ...new Set(granted.filter((p) => /^(\*|https?):\/\/[^/]+\/\*$/.test(p) && !own.has(p))),
  ].sort();
}

/**
 * The pages the shelf never runs on, as match patterns without a port (Firefox's patterns match
 * every port of a host): each address's scheme and host. Sorted, without repeats; an address that
 * is not http(s) is skipped.
 */
export function shelfExcludes(addresses: string[]): string[] {
  const out = new Set<string>();
  for (const address of addresses) {
    try {
      if (/^https?:$/.test(new URL(address).protocol)) out.add(originPattern(address));
    } catch {
      // Not an address: nothing to exclude.
    }
  }
  return [...out].sort();
}

/** A pattern of shelfExcludes covers the address (scheme and host; any port). */
export function excluded(url: string | undefined, excludes: string[]): boolean {
  if (!url) return false;
  try {
    return excludes.includes(originPattern(url));
  } catch {
    return false;
  }
}

/** The shelf's registration: where it runs, and where it never does. */
export interface ShelfScript {
  matches: string[];
  excludeMatches: string[];
}

/** The browser calls (a stub in tests). */
export interface ShelfApi {
  granted(): Promise<string[]>;
  /** The manifest's host permissions and the patterns of the server in use (server.ts). */
  ownHosts(): Promise<string[]>;
  /** The addresses of the built-in server, the server in use and the web library. */
  ownPages(): Promise<string[]>;
  option(): Promise<boolean>;
  registered(): Promise<ShelfScript | null>;
  register(script: ShelfScript | null, existing: boolean): Promise<void>;
  inject(matches: string[], excludeMatches: string[]): Promise<void>;
}

export const browserShelf: ShelfApi = {
  async granted() {
    return (await browser.permissions.getAll()).origins ?? [];
  },
  async ownHosts() {
    const server = await readServer(new StorageLocal()).catch(() => null);
    return [
      ...(browser.runtime.getManifest().host_permissions ?? []),
      ...(server ? serverPatterns(server.url) : []),
    ];
  },
  async ownPages() {
    const server = await readServer(new StorageLocal()).catch(() => null);
    return [defaultServer().url, ...(server ? [server.url] : []), builtLibraryUrl()];
  },
  option: readShelfOption,
  async registered() {
    const [script] = await browser.scripting.getRegisteredContentScripts({
      ids: [SHELF_SCRIPT_ID],
    });
    return script
      ? { matches: script.matches ?? [], excludeMatches: script.excludeMatches ?? [] }
      : null;
  },
  async register(registration, existing) {
    if (!registration) {
      if (existing) await browser.scripting.unregisterContentScripts({ ids: [SHELF_SCRIPT_ID] });
      return;
    }
    const script = {
      id: SHELF_SCRIPT_ID,
      js: [SHELF_SCRIPT],
      matches: registration.matches,
      ...(registration.excludeMatches.length
        ? { excludeMatches: registration.excludeMatches }
        : {}),
      runAt: 'document_idle' as const,
      allFrames: false,
      persistAcrossSessions: true,
    };
    if (existing) await browser.scripting.updateContentScripts([script]);
    else await browser.scripting.registerContentScripts([script]);
  },
  /** Open tabs of newly matched sites get the script without a reload (main.ts runs once). */
  async inject(matches, excludeMatches) {
    const tabs = await browser.tabs.query({ url: matches }).catch(() => [] as browser.tabs.Tab[]);
    for (const tab of tabs) {
      if (tab.id === undefined || excluded(tab.url, excludeMatches)) continue;
      await browser.scripting
        .executeScript({ target: { tabId: tab.id }, files: [SHELF_SCRIPT] })
        .catch(() => undefined);
    }
  },
};

export class DropShelf {
  private updating: Promise<void> = Promise.resolve();

  constructor(
    private readonly log: Logger,
    private readonly api: ShelfApi = browserShelf,
  ) {}

  /** Keeps the registration in step with the option and the grants. Runs one at a time. */
  update(): Promise<void> {
    const run = this.updating.then(() =>
      this.updateOnce().catch((error) => {
        this.log.log('warn', 'drop', 'shelf_update_failed', errorFields(error));
      }),
    );
    this.updating = run;
    return run;
  }

  private async updateOnce(): Promise<void> {
    const on = await this.api.option();
    const matches = on ? shelfMatches(await this.api.granted(), await this.api.ownHosts()) : [];
    const before = await this.api.registered();
    const next: ShelfScript | null = matches.length
      ? { matches, excludeMatches: shelfExcludes(await this.api.ownPages()) }
      : null;
    const same = (a: ShelfScript | null, b: ShelfScript | null) =>
      a === b ||
      (!!a &&
        !!b &&
        JSON.stringify(a.matches) === JSON.stringify(b.matches) &&
        JSON.stringify([...a.excludeMatches].sort()) === JSON.stringify(b.excludeMatches));
    if (same(before, next)) return;
    await this.api.register(next, before !== null);
    this.log.log('info', 'drop', 'shelf_registered', { sites: next?.matches.length ?? 0 });
    if (next) {
      const added = next.matches.filter((m) => !(before?.matches ?? []).includes(m));
      if (added.length) await this.api.inject(added, next.excludeMatches);
    }
  }
}

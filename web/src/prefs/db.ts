// What this browser keeps for an account besides the synced database (ADR-0012): preferences,
// the quick-note draft, saved searches, the display cache index and the ending-soon alerts it has
// shown (WP-10.26, version 2). Never synced; Sign Out deletes it. One database per account:
// `saver-web-prefs-<uid>`.
import { Dexie, type Table } from 'dexie';
import type { IdbDeps } from '@saver/extension/sync/db';

export interface CacheEntry {
  sha: string;
  bytes: number;
  mime: string;
  usedAt: number;
}

export interface SavedSearch {
  id: string;
  name: string;
  chips: string[];
  createdAt: number;
}

/** An alert this browser showed (or left to Web Push): `<itemId>:<thresholdMs>:<endsAtMs>`. */
export interface FiredAlert {
  key: string;
  itemId: string;
  firedAt: number;
}

export function prefsDatabaseName(userId: string): string {
  return `saver-web-prefs-${userId}`;
}

export class WebLocalDB extends Dexie {
  prefs!: Table<{ key: string; value: unknown }, string>;
  drafts!: Table<{ key: string; text: string; updatedAt: number }, string>;
  searches!: Table<SavedSearch, string>;
  cache!: Table<CacheEntry, string>;
  alerts!: Table<FiredAlert, string>;

  constructor(userId: string, deps?: IdbDeps) {
    super(
      prefsDatabaseName(userId),
      deps ? { indexedDB: deps.indexedDB, IDBKeyRange: deps.IDBKeyRange } : undefined,
    );
    this.version(1).stores({
      prefs: 'key',
      drafts: 'key',
      searches: 'id, createdAt',
      cache: 'sha, usedAt',
    });
    // WP-10.26: ending-soon alerts fire once per (lot, threshold, end time), across reloads.
    this.version(2).stores({ alerts: 'key, firedAt' });
  }
}

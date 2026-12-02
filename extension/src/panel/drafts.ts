// Capture drafts (docs/dev-plan/02 "Client-only tables": drafts). A draft stays on this device and
// never syncs. It belongs to the account that will receive the save (the capture target, or
// `unassigned` while signed out), so another account never sees it. One draft per account, kind
// and page URL. Its id becomes the item id on Save, so a Save that runs twice makes one item.
import { Dexie, type Table } from 'dexie';
import type { IdbDeps } from '../sync/db';

/**
 * `popup_note`: the toolbar popup's quick note (WP-10.61). It is kept apart from the sidebar's
 * `note` drafts, so the two editors never hold the same draft.
 */
export type DraftKind = 'note' | 'popup_note' | 'snip' | 'quick_capture';

/** The page a capture is about. `url` is null when no web page is attached. */
export interface PageContext {
  url: string | null;
  title: string | null;
  tabId: number | null;
}

export interface Draft {
  id: string;
  kind: DraftKind;
  /** The capture target's user id, or `unassigned`. */
  account: string;
  /** The page URL; '' when no page is attached (an IndexedDB key cannot hold null). */
  url: string;
  title: string | null;
  tabId: number | null;
  body: string;
  /** Asset ids that belong to the draft (snips); empty for notes. */
  assets: string[];
  updatedAt: string;
}

export const DRAFTS_DB = 'saver-drafts';

export class DraftsDB extends Dexie {
  drafts!: Table<Draft, string>;

  constructor(deps?: IdbDeps) {
    super(
      DRAFTS_DB,
      deps ? { indexedDB: deps.indexedDB, IDBKeyRange: deps.IDBKeyRange } : undefined,
    );
    this.version(1).stores({ drafts: 'id, [account+kind+url], [account+kind]' });
  }
}

const newestFirst = (a: Draft, b: Draft) => (a.updatedAt < b.updatedAt ? 1 : -1);

export class Drafts {
  constructor(readonly db: DraftsDB = new DraftsDB()) {}

  async forPage(account: string, kind: DraftKind, url: string | null): Promise<Draft | null> {
    const rows = await this.db.drafts
      .where('[account+kind+url]')
      .equals([account, kind, url ?? ''])
      .toArray();
    return rows.sort(newestFirst)[0] ?? null;
  }

  async get(id: string): Promise<Draft | null> {
    return (await this.db.drafts.get(id)) ?? null;
  }

  /** The account's drafts of one kind, newest first. */
  async list(account: string, kind: DraftKind): Promise<Draft[]> {
    const rows = await this.db.drafts.where('[account+kind]').equals([account, kind]).toArray();
    return rows.sort(newestFirst);
  }

  async put(draft: Draft): Promise<void> {
    await this.db.drafts.put(draft);
  }

  async delete(id: string): Promise<void> {
    await this.db.drafts.delete(id);
  }

  close(): void {
    this.db.close();
  }
}

let shared: Drafts | null = null;

/** The drafts database of this extension (one per Firefox profile). */
export function drafts(): Drafts {
  shared ??= new Drafts();
  return shared;
}

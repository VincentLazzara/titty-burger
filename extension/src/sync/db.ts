// One IndexedDB database per account (docs/dev-plan/02 "Client-only tables", §11), plus one
// unassigned database for captures made while signed out. Rows keep the synced row and `base`,
// the row as the server last sent it. The outbox is FIFO. Notices are Needs attention entries
// without an outbox op (a dropped restore). `blobs` holds asset bytes; `uploads` is the upload
// queue; `journal` holds BlobStore progress; `seen` holds the ids of an unfinished full resync.
import { Dexie, type Table } from 'dexie';
import type { UploadEntry, UploadJournal } from '../blob/journal';
import { itemOf, type Change, type Row } from './merge';

export interface IdbDeps {
  indexedDB: IDBFactory;
  IDBKeyRange: typeof IDBKeyRange;
}

export interface RowRecord {
  entity: string;
  id: string;
  itemId: string | null;
  data: Row;
  base: Row | null;
}

export interface OutboxRecord {
  pos?: number;
  clientChangeId: string;
  entity: string;
  id: string;
  op: Change['op'];
  change: Change;
  createdAt: string;
  /** Pushes that carried the op. Above 0, the server can hold it although no ack came back. */
  attempts: number;
  lastError: string | null;
  /** The ack status that paused the op, or null. */
  paused: string | null;
  detail: Record<string, unknown> | null;
}

export interface NoticeRecord {
  pos?: number;
  kind: string;
  entity: string | null;
  rowId: string | null;
  detail: Record<string, unknown>;
}

export interface UploadQueueRecord {
  pos?: number;
  assetId: string;
  attempts: number;
  lastError: string | null;
}

export const UNASSIGNED = 'unassigned';

export function databaseName(userId: string): string {
  return userId === UNASSIGNED ? 'saver-unassigned' : `saver-account-${userId}`;
}

export class SaverDB extends Dexie {
  rows!: Table<RowRecord, [string, string]>;
  outbox!: Table<OutboxRecord, number>;
  notices!: Table<NoticeRecord, number>;
  blobs!: Table<{ assetId: string; data: Uint8Array }, string>;
  uploads!: Table<UploadQueueRecord, number>;
  journal!: Table<UploadEntry, string>;
  seen!: Table<{ entity: string; id: string }, [string, string]>;
  state!: Table<{ key: string; value: unknown }, string>;

  constructor(name: string, deps?: IdbDeps) {
    super(name, deps ? { indexedDB: deps.indexedDB, IDBKeyRange: deps.IDBKeyRange } : undefined);
    this.version(1).stores({
      rows: '[entity+id], entity, [entity+itemId]',
      outbox: '++pos, &clientChangeId, [entity+id]',
      notices: '++pos, kind',
      blobs: 'assetId',
      uploads: '++pos, &assetId',
      journal: 'assetId',
      seen: '[entity+id]',
      state: 'key',
    });
  }
}

/** Typed access to one account database. Methods join the caller's transaction when there is one. */
export class Store {
  /**
   * Runs after the transaction that added an outbox op commits (right away outside one), with no
   * transaction of its own. The engine uses it to push writes saved during an upload (WP-10.11).
   */
  onAppend: (() => void) | null = null;

  constructor(readonly db: SaverDB) {}

  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.transaction('rw', this.db.tables, fn);
  }

  close(): void {
    this.db.close();
  }

  // -- state ------------------------------------------------------------------------------

  async get<T>(key: string, fallback: T): Promise<T> {
    const rec = await this.db.state.get(key);
    return rec === undefined ? fallback : (rec.value as T);
  }

  async put(key: string, value: unknown): Promise<void> {
    await this.db.state.put({ key, value });
  }

  // -- rows -------------------------------------------------------------------------------

  async row(entity: string, id: string): Promise<Row | null> {
    return (await this.db.rows.get([entity, id]))?.data ?? null;
  }

  async saveRow(entity: string, row: Row): Promise<void> {
    const old = await this.db.rows.get([entity, row.id]);
    await this.db.rows.put({
      entity,
      id: row.id,
      itemId: itemOf(entity, row),
      data: row,
      base: old?.base ?? null,
    });
  }

  async base(entity: string, id: string): Promise<Row | null> {
    return (await this.db.rows.get([entity, id]))?.base ?? null;
  }

  async saveBase(entity: string, id: string, base: Row): Promise<void> {
    await this.db.rows.update([entity, id], { base });
  }

  async deleteRow(entity: string, id: string): Promise<void> {
    await this.db.rows.delete([entity, id]);
  }

  async rows(entity: string): Promise<Row[]> {
    const recs = await this.db.rows.where('entity').equals(entity).toArray();
    return recs.map((r) => r.data).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async rowsOfItem(entity: string, itemId: string): Promise<Row[]> {
    const recs = await this.db.rows.where('[entity+itemId]').equals([entity, itemId]).toArray();
    return recs.map((r) => r.data).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** The newest rows of an entity by id (UUIDv7 ids sort by creation time) that pass `keep`. */
  async latest(entity: string, limit: number, keep: (row: Row) => boolean): Promise<Row[]> {
    const out: Row[] = [];
    await this.db.rows
      .where('[entity+id]')
      .between([entity, Dexie.minKey], [entity, Dexie.maxKey])
      .reverse()
      .until(() => out.length >= limit)
      .each((rec) => {
        if (keep(rec.data)) out.push(rec.data);
      });
    return out;
  }

  async rowIds(entity: string): Promise<string[]> {
    return (await this.db.rows.where('entity').equals(entity).primaryKeys()).map((k) => k[1]);
  }

  // -- outbox -----------------------------------------------------------------------------

  async append(change: Change, createdAt: string): Promise<void> {
    await this.db.outbox.add({
      clientChangeId: change.client_change_id,
      entity: change.entity,
      id: change.id,
      op: change.op,
      change,
      createdAt,
      attempts: 0,
      lastError: null,
      paused: null,
      detail: null,
    });
    this.afterCommit(() => this.onAppend?.());
  }

  /** Calls `fn` once the current transaction commits, or now when there is none. */
  private afterCommit(fn: () => void): void {
    const run = () => Dexie.ignoreTransaction(fn);
    const idb = Dexie.currentTransaction?.idbtrans;
    if (idb) idb.addEventListener('complete', run, { once: true });
    else run();
  }

  async outbox(filter?: { paused: boolean }): Promise<OutboxRecord[]> {
    const all = await this.db.outbox.orderBy('pos').toArray();
    if (!filter) return all;
    return all.filter((op) => (op.paused !== null) === filter.paused);
  }

  async outboxFor(entity: string, id: string): Promise<OutboxRecord[]> {
    const ops = await this.db.outbox.where('[entity+id]').equals([entity, id]).toArray();
    return ops.sort((a, b) => a.pos! - b.pos!);
  }

  async updateChange(clientChangeId: string, change: Change): Promise<void> {
    await this.db.outbox.where('clientChangeId').equals(clientChangeId).modify({ change });
  }

  async removeOp(clientChangeId: string): Promise<void> {
    await this.db.outbox.where('clientChangeId').equals(clientChangeId).delete();
  }

  async pauseOp(clientChangeId: string, status: string, detail: Record<string, unknown>) {
    await this.db.outbox
      .where('clientChangeId')
      .equals(clientChangeId)
      .modify({ paused: status, detail });
  }

  async unpauseAll(): Promise<void> {
    await this.db.outbox.toCollection().modify({ paused: null, detail: null });
  }

  /** Counts a push attempt for each op and returns the ops as stored now, in outbox order. */
  async markSent(clientChangeIds: string[]): Promise<OutboxRecord[]> {
    const ops = () => this.db.outbox.where('clientChangeId').anyOf(clientChangeIds);
    await ops().modify((op) => {
      op.attempts += 1;
    });
    return (await ops().toArray()).sort((a, b) => a.pos! - b.pos!);
  }

  async noteError(clientChangeIds: string[], error: string): Promise<void> {
    await this.db.outbox
      .where('clientChangeId')
      .anyOf(clientChangeIds)
      .modify({ lastError: error });
  }

  // -- notices ----------------------------------------------------------------------------

  async addNotice(kind: string, entity: string | null, rowId: string | null, detail: object) {
    await this.db.notices.add({ kind, entity, rowId, detail: detail as Record<string, unknown> });
  }

  async notices(): Promise<NoticeRecord[]> {
    return this.db.notices.orderBy('pos').toArray();
  }

  async clearNotices(kind?: string): Promise<void> {
    if (kind === undefined) await this.db.notices.clear();
    else await this.db.notices.where('kind').equals(kind).delete();
  }

  // -- bytes and uploads ------------------------------------------------------------------

  async putBytes(assetId: string, data: Uint8Array): Promise<void> {
    await this.db.blobs.put({ assetId, data });
  }

  async getBytes(assetId: string): Promise<Uint8Array | null> {
    return (await this.db.blobs.get(assetId))?.data ?? null;
  }

  async hasBytes(assetId: string): Promise<boolean> {
    return (await this.db.blobs.where('assetId').equals(assetId).count()) > 0;
  }

  async queueUpload(assetId: string): Promise<void> {
    if (await this.db.uploads.where('assetId').equals(assetId).count()) return;
    await this.db.uploads.add({ assetId, attempts: 0, lastError: null });
  }

  async uploads(): Promise<UploadQueueRecord[]> {
    return this.db.uploads.orderBy('pos').toArray();
  }

  async uploadFailed(assetId: string, error: string): Promise<void> {
    await this.db.uploads
      .where('assetId')
      .equals(assetId)
      .modify((u) => {
        u.attempts += 1;
        u.lastError = error;
      });
  }

  async uploadDone(assetId: string): Promise<void> {
    await this.db.uploads.where('assetId').equals(assetId).delete();
    await this.db.journal.delete(assetId);
  }
}

/** The BlobStore's UploadJournal over the account database. */
export class DexieUploadJournal implements UploadJournal {
  constructor(private readonly db: SaverDB) {}

  async get(assetId: string) {
    return this.db.journal.get(assetId);
  }

  async put(entry: UploadEntry) {
    await this.db.journal.put(entry);
  }

  async delete(assetId: string) {
    await this.db.journal.delete(assetId);
  }

  async list() {
    return this.db.journal.toArray();
  }
}

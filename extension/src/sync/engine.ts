// The TypeScript sync engine (docs/dev-plan/02 §2-§11) for one account on one install: local
// writes and the outbox, push, pull, full resync, merge on apply, HLC, acks, uploads and
// downloads, Needs attention and status. tools/syncsim/client.py is the reference.
//
// Every state change is in the account's IndexedDB database, so a suspended event page resumes
// from it. Only the in-flight set lives in memory; it is empty after a restart.
import { assetRow, putAsset, type PreparedFile } from '../acquire/save';
import { errorFields, type LogFields, type LogLevel, type Logger } from '../background/log';
import {
  BlobStore,
  BlobError,
  type AssetRef,
  type AssetRole,
  type UploadHooks,
} from '../blob/blobstore';
import { sha256Hex } from '../blob/sha256';
import { deriveStatus, type ItemStatus, type StatusAsset } from '../status';
import {
  DexieUploadJournal,
  SaverDB,
  Store,
  databaseName,
  type IdbDeps,
  type OutboxRecord,
} from './db';
import { HLC, iso, parseIsoMs, uuid7 } from './hlc';
import {
  CHILD_ENTITIES,
  DETAIL_ENTITIES,
  MAP_FIELDS,
  head,
  itemOf,
  leaves,
  overlay,
  tombstone,
  type Change,
  type Op,
  type Row,
} from './merge';
import { ruleTagRows, tagNorm, type RuleEvent, type TagRule } from './tags';

/** 2 adds the tracker entities (WP-6.1); the server accepts 1 and 2. */
export const PROTOCOL_VERSION = 2;
const PULL_LIMIT = 500;
const SNAPSHOT_LIMIT = 500;
const BATCH_CHANGES = 200;
const BATCH_BYTES = 900_000;

const PAUSE_STATUSES = new Set([
  'target_deleted',
  'forbidden_reference',
  'forbidden_field',
  'invalid',
]);
const CAPTURED_BY: Record<string, string> = {
  mac: 'mac',
  ios: 'ios',
  ipad: 'ios',
  firefox: 'extension',
  web: 'web',
};
const ROLE_MIME: Record<string, string> = {
  snapshot: 'text/html',
  article_html: 'text/html',
  transcript: 'application/json',
};
const ROLE_ACQUISITION: Record<string, string> = {
  screenshot: 'screenshot',
  thumbnail: 'page_local_reencoded',
};

/** A website's preview image or site icon: its page gives it again, so a lost one is looked up
 * again instead of waiting for the user (Engine.previewLost). */
const lookedUpAgain = (asset: Row): boolean => asset.role === 'preview' || asset.role === 'icon';

/** A failed asset the user hears about (Needs attention, asset_failed): not a website's preview
 * or icon, which is looked up again. */
export const assetNeedsAttention = (asset: Row): boolean =>
  asset.state === 'failed' && !lookedUpAgain(asset);

// Each class sets `name`: the log records it, and a minified build renames the classes.
/** The device has no network: nothing was sent. */
export class Offline extends Error {
  override name = 'Offline';
}
/** No valid session: push and pull wait for sign-in (02 §11). */
export class SessionInvalid extends Error {
  override name = 'SessionInvalid';
}
/** upgrade_required or account_deleted stopped sync for this account. */
export class SyncStopped extends Error {
  override name = 'SyncStopped';
}
/** The request did not complete, or its answer was lost. */
export class NetworkError extends Error {
  override name = 'NetworkError';
}
export class HttpError extends Error {
  override name = 'HttpError';
  constructor(
    readonly status: number,
    readonly body: unknown,
    path: string,
  ) {
    super(`HTTP ${status} for ${path}: ${JSON.stringify(body)}`);
  }
}

export type SessionState = 'valid' | 'expired' | 'none';

export interface EngineEnv {
  supabaseUrl: string;
  anonKey: string;
  fetch: typeof fetch;
  /** The device clock in ms. */
  now: () => number;
  online: () => boolean;
  platform: string;
  deviceName: string;
  appVersion?: string;
  idb?: IdbDeps;
  /** The diagnostic log: ids, states and error codes only (background/log.ts). */
  log?: Logger;
  /** TUS chunk size; tests use small chunks (the hosted project needs the 6 MiB default). */
  uploadChunkSize?: number;
}

/**
 * The active session's access token for a user; null when that user has no session here. It
 * throws when it cannot tell now (the auth server is not reachable): the session stays valid.
 */
export interface TokenSource {
  accessToken(userId: string, options?: { refresh?: boolean }): Promise<string | null>;
}

interface SnapshotProgress {
  snapshot_seq: number | null;
  cursor: { entity: string; id: string | null } | null;
  limit: number;
}

type Json = Record<string, unknown>;

export class Account {
  readonly blobs: BlobStore;
  private readonly inFlight = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly env: EngineEnv,
    readonly tokens: TokenSource,
    readonly userId: string,
    readonly store: Store,
    readonly deviceId: string,
    readonly hlc: HLC,
  ) {
    this.blobs = new BlobStore({
      supabaseUrl: env.supabaseUrl,
      anonKey: env.anonKey,
      userId,
      accessToken: async (options) => {
        if ((await this.sessionState()) !== 'valid') return null;
        return this.token(options?.refresh ?? false);
      },
      journal: new DexieUploadJournal(store.db),
      source: {
        read: async (asset) => {
          const bytes = await store.getBytes(asset.id);
          return bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>]) : null;
        },
      },
      fetch: env.fetch,
      chunkSize: env.uploadChunkSize,
    });
  }

  /** Opens (or creates) the account's database. The device id is made on first open. */
  static async open(env: EngineEnv, tokens: TokenSource, userId: string): Promise<Account> {
    const store = new Store(new SaverDB(databaseName(userId), env.idb));
    await store.db.open();
    let deviceId = await store.get<string | null>('device_id', null);
    if (!deviceId) {
      deviceId = uuid7();
      await store.put('device_id', deviceId);
    }
    const [ms, counter] = await store.get<[number, number]>('hlc', [0, 0]);
    return new Account(env, tokens, userId, store, deviceId, new HLC(deviceId, ms, counter));
  }

  close(): void {
    this.store.close();
  }

  private log(level: LogLevel, event: string, fields: LogFields = {}): void {
    this.env.log?.log(level, 'sync', event, { account: this.userId, ...fields });
  }

  /** Runs network work one at a time per account. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // -- session ----------------------------------------------------------------------------

  sessionState(): Promise<SessionState> {
    return this.store.get<SessionState>('session_state', 'none');
  }

  async setSessionState(state: SessionState): Promise<void> {
    await this.store.put('session_state', state);
  }

  private async expireIfValid(): Promise<void> {
    if ((await this.sessionState()) === 'valid') await this.store.put('session_state', 'expired');
  }

  /** After an extension update: an `upgrade_required` stop is tried again. */
  async resumeAfterUpdate(): Promise<void> {
    if ((await this.store.get('stopped', null)) === 'upgrade_required') {
      await this.store.put('stopped', null);
    }
  }

  // -- clock ------------------------------------------------------------------------------

  private async version(): Promise<string> {
    const v = this.hlc.tick(this.env.now());
    await this.store.put('hlc', [this.hlc.lastMs, this.hlc.counter]);
    return v;
  }

  private nowIso(): string {
    return iso(this.env.now());
  }

  private async receiveServerTime(serverTime: unknown): Promise<void> {
    if (typeof serverTime !== 'string') return;
    this.hlc.receive(parseIsoMs(serverTime));
    await this.store.put('hlc', [this.hlc.lastMs, this.hlc.counter]);
    await this.store.put('last_server_time', serverTime);
    // 21: clients also warn when their clock differs from server_time by more than 300 s.
    const skew = Math.round((this.env.now() - parseIsoMs(serverTime)) / 1000);
    await this.store.put('server_time_skew_seconds', Math.abs(skew) > 300 ? skew : null);
  }

  // -- local writes (02 §2) ---------------------------------------------------------------

  private makeChange(entity: string, id: string, op: Op, fields: Json | null, version: string) {
    const change: Change = { client_change_id: uuid7(), entity, id, op };
    if (op === 'upsert') {
      const versions: Record<string, string> = {};
      for (const [field, value] of Object.entries(fields ?? {})) {
        if (MAP_FIELDS.has(field) && value && typeof value === 'object') {
          for (const key of Object.keys(value)) versions[`${field}.${key}`] = version;
        } else {
          versions[field] = version;
        }
      }
      change.fields = fields ?? {};
      change.versions = versions;
    } else if (op === 'delete' || op === 'restore') {
      change.versions = { deleted_at: version };
    }
    return change;
  }

  private async record(change: Change): Promise<void> {
    const now = this.nowIso();
    await this.store.append(change, now);
    const row = (await this.store.row(change.entity, change.id)) ?? {
      id: change.id,
      deleted_at: null,
      field_versions: {},
    };
    const next = overlay(row, change, now);
    await this.store.saveRow(change.entity, next);
    if (change.entity === 'note_revisions') await this.refreshNote(next.item_id as string);
  }

  /** create and update: one upsert; every field gets the same new version. */
  write(entity: string, id: string, fields: Json): Promise<void> {
    return this.store.transaction(async () => {
      const values = { ...fields };
      const exists = (await this.store.row(entity, id)) !== null;
      if (entity === 'items' && !('captured_by' in values) && !exists) {
        values.captured_by = CAPTURED_BY[this.env.platform] ?? 'mac';
      }
      if ((entity === 'item_tags' || entity === 'item_collections') && !('added_at' in values)) {
        if (!exists) values.added_at = this.nowIso();
      }
      if (entity === 'item_tags' && typeof values.tag === 'string') {
        values.tag_norm = tagNorm(values.tag);
      }
      await this.record(this.makeChange(entity, id, 'upsert', values, await this.version()));
    });
  }

  delete(entity: string, id: string): Promise<void> {
    return this.store.transaction(async () => {
      await this.record(this.makeChange(entity, id, 'delete', null, await this.version()));
    });
  }

  restore(id: string): Promise<void> {
    return this.store.transaction(async () => {
      await this.record(this.makeChange('items', id, 'restore', null, await this.version()));
    });
  }

  /** "Delete now": the local row becomes the tombstone and the local children go. */
  purge(id: string): Promise<void> {
    return this.store.transaction(async () => {
      const now = this.nowIso();
      await this.store.append({ client_change_id: uuid7(), entity: 'items', id, op: 'purge' }, now);
      const row = (await this.store.row('items', id)) ?? { id };
      await this.store.saveRow('items', tombstone(row, now));
      for (const entity of CHILD_ENTITIES) {
        for (const child of await this.store.rowsOfItem(entity, id)) {
          await this.store.deleteRow(entity, child.id);
        }
      }
    });
  }

  /** 02 op report (WP-3.3): one outbox op; the server sets observed_*, last_* and refresh_state. */
  report(
    entity: 'auction_details' | 'product_details',
    id: string,
    observation: Record<string, unknown>,
  ): Promise<void> {
    return this.store.transaction(async () => {
      await this.store.append(
        { client_change_id: uuid7(), entity, id, op: 'report', observation },
        this.nowIso(),
      );
    });
  }

  /** refresh_claim (05 Coordination, WP-3.3): leases due listing checks to this device. */
  claimRefresh(p: Json): Promise<Json> {
    return this.exclusive(async () => {
      await this.requireNetwork();
      await this.ensureRegistered();
      return this.call('refresh_claim', {
        ...p,
        protocol_version: PROTOCOL_VERSION,
        device_id: this.deviceId,
      });
    });
  }

  addToCollection(itemId: string, collectionId: string, addId = uuid7()): Promise<void> {
    return this.store.transaction(async () => {
      await this.write('item_collections', addId, { item_id: itemId, collection_id: collectionId });
    });
  }

  /** Tombstones every live add this device knows for the pair (observed-remove set). */
  removeFromCollection(itemId: string, collectionId: string): Promise<void> {
    return this.store.transaction(async () => {
      for (const row of await this.store.rowsOfItem('item_collections', itemId)) {
        if (row.collection_id === collectionId && row.deleted_at == null) {
          await this.delete('item_collections', row.id);
        }
      }
    });
  }

  addTag(itemId: string, tag: string, rowId = uuid7()): Promise<void> {
    return this.write('item_tags', rowId, { item_id: itemId, tag, source: 'user' });
  }

  /** Tombstones every live row of the tag on the item, rule rows included. */
  removeTag(itemId: string, tag: string): Promise<void> {
    const norm = tagNorm(tag);
    return this.store.transaction(async () => {
      for (const row of await this.store.rowsOfItem('item_tags', itemId)) {
        if (row.tag_norm === norm && row.deleted_at == null) await this.delete('item_tags', row.id);
      }
    });
  }

  /**
   * Tag rules on the capturing client (02 tag_rules): adds the rule rows that a new item, or an
   * item added to a collection, gets. Capture code calls it after the item create.
   */
  applyTagRules(itemId: string, event: RuleEvent): Promise<string[]> {
    return this.store.transaction(async () => {
      const item = await this.store.row('items', itemId);
      if (!item) return [];
      const rules = (await this.store.rows('tag_rules')) as unknown as TagRule[];
      const existing = new Set(
        (await this.store.rowsOfItem('item_tags', itemId))
          .filter((r) => r.source === 'rule')
          .map((r) => r.id),
      );
      const rows = ruleTagRows(
        event,
        { id: itemId, type: item.type as string, source_domain: item.source_domain as string },
        rules,
        existing,
      );
      for (const { id, ...fields } of rows) await this.write('item_tags', id, fields);
      return rows.map((r) => r.id);
    });
  }

  revisions(itemId: string): Promise<Row[]> {
    return this.store.rowsOfItem('note_revisions', itemId);
  }

  /**
   * The editor writes `body`. This device's newest revision of the item is edited in place when
   * no push has carried it yet (02 coalescing); otherwise a new revision whose parent is the
   * displayed leaf. A push whose answer was lost can have applied the revision, and a re-push of
   * the same change is `already_applied`, so an in-place edit would be lost. Returns the id.
   */
  editNote(itemId: string, body: string, newId = uuid7()): Promise<string> {
    return this.store.transaction(async () => {
      const op = (await this.store.outbox({ paused: false })).findLast((o) => {
        const fields = o.change.fields ?? {};
        return (
          o.change.entity === 'note_revisions' &&
          fields.item_id === itemId &&
          fields.device_id === this.deviceId
        );
      });
      if (op && op.attempts === 0 && !this.inFlight.has(op.clientChangeId)) {
        const change = { ...op.change, fields: { ...op.change.fields, body_md: body } };
        await this.store.updateChange(op.clientChangeId, change);
        const row = await this.store.row('note_revisions', change.id);
        if (row) await this.store.saveRow('note_revisions', { ...row, body_md: body });
        await this.refreshNote(itemId);
        return change.id;
      }
      const parent = head(leaves(await this.revisions(itemId)));
      await this.write('note_revisions', newId, {
        item_id: itemId,
        parent_rev_id: parent?.id ?? null,
        resolves: [],
        device_id: this.deviceId,
        body_md: body,
      });
      return newId;
    });
  }

  /** Keep one leaf or combine: one revision whose parent and resolves name every leaf. */
  resolveConflict(
    itemId: string,
    choice: { keep: string } | { combine: string },
    newId = uuid7(),
  ): Promise<void> {
    return this.store.transaction(async () => {
      const current = leaves(await this.revisions(itemId));
      let parent: Row;
      let body: string;
      if ('keep' in choice) {
        const kept = current.find((r) => r.id === choice.keep);
        if (!kept) throw new Error(`revision ${choice.keep} is not a leaf`);
        parent = kept;
        body = kept.body_md as string;
      } else {
        parent = head(current)!;
        body = choice.combine;
      }
      await this.write('note_revisions', newId, {
        item_id: itemId,
        parent_rev_id: parent.id,
        resolves: current
          .filter((r) => r.id !== parent.id)
          .map((r) => r.id)
          .sort(),
        device_id: this.deviceId,
        body_md: body,
      });
    });
  }

  /** Local items.body_md and conflict from the revisions this device holds. */
  private async refreshNote(itemId: string): Promise<void> {
    const revs = await this.revisions(itemId);
    const item = await this.store.row('items', itemId);
    if (!revs.length || !item || item.purged_at) return;
    const current = leaves(revs);
    await this.store.saveRow('items', {
      ...item,
      body_md: head(current)!.body_md,
      conflict: current.length > 1,
    });
  }

  /**
   * Local bytes for an item: the asset row (pending_upload), the bytes and an upload queue entry
   * (acquire/save.ts assetRow and putAsset, the one asset row rule; phase-7 cr #10); with
   * `cover`, then an items update of cover_asset_id (02 §1: the asset first).
   */
  async attachAsset(
    itemId: string,
    assetId: string,
    role: AssetRole,
    data: Uint8Array,
    options: { fields?: Json; cover?: boolean } = {},
  ): Promise<void> {
    const file: PreparedFile = {
      bytes: data,
      mime: ROLE_MIME[role] ?? 'image/jpeg',
      sha256: await sha256Hex(data),
      width: null,
      height: null,
    };
    const row: Json = {
      ...assetRow(this, itemId, role, ROLE_ACQUISITION[role] ?? 'page_local', file, null),
      ...options.fields,
    };
    await this.store.transaction(async () => {
      await putAsset(this, assetId, file, row);
      if (options.cover) await this.write('items', itemId, { cover_asset_id: assetId });
    });
  }

  /**
   * A collection page's cover picture without an item (WP-10.35, ADR-0018 §7, migration 0032):
   * the collection_media row (pending_upload), the bytes and an upload queue entry in one
   * transaction. upload() sends the bytes to originals/{user_id}/{sha256} and media_mark_uploaded
   * writes `uploaded`. Inside a caller's transaction pass `sha256`: hashing there would end it.
   */
  async attachMedia(
    collectionId: string,
    mediaId: string,
    file: {
      bytes: Uint8Array;
      mime: string;
      width: number | null;
      height: number | null;
      sha256?: string;
    },
  ): Promise<void> {
    const sha256 = file.sha256 ?? (await sha256Hex(file.bytes));
    await this.store.transaction(async () => {
      await this.store.putBytes(mediaId, file.bytes);
      await this.store.queueUpload(mediaId);
      await this.write('collection_media', mediaId, {
        collection_id: collectionId,
        role: 'cover',
        mime: file.mime,
        width: file.width,
        height: file.height,
        bytes: file.bytes.length,
        sha256,
        bucket: 'originals',
        storage_path: `${this.userId}/${sha256}`,
        state: 'pending_upload',
      });
    });
  }

  // -- network ----------------------------------------------------------------------------

  private async requireNetwork(): Promise<void> {
    if (!this.env.online()) throw new Offline('offline');
    const stopped = await this.store.get<string | null>('stopped', null);
    if (stopped) throw new SyncStopped(stopped);
    if ((await this.sessionState()) !== 'valid') throw new SessionInvalid('no valid session');
  }

  private async post(name: string, p: Json, token: string): Promise<Response> {
    try {
      return await this.env.fetch(`${this.env.supabaseUrl}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          apikey: this.env.anonKey,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ p }),
      });
    } catch (error) {
      throw new NetworkError(error instanceof Error ? error.message : String(error));
    }
  }

  /** A token source that throws could not reach the auth server: a network failure. */
  private async token(refresh: boolean): Promise<string | null> {
    try {
      return await this.tokens.accessToken(this.userId, refresh ? { refresh } : undefined);
    } catch (error) {
      throw new NetworkError(`token: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** One client RPC. HTTP 401 tries the refresh token once, then marks the session expired. */
  private async call(name: string, p: Json): Promise<Json> {
    await this.requireNetwork();
    let token = await this.token(false);
    let res = token ? await this.post(name, p, token) : null;
    if (!res || res.status === 401) {
      token = await this.token(true);
      res = token ? await this.post(name, p, token) : null;
      if (!res || res.status === 401) {
        await this.store.put('session_state', 'expired');
        this.log('warn', 'session_refused', { rpc: name });
        throw new SessionInvalid('the server refused the session');
      }
    }
    let body: Json;
    try {
      const text = await res.text();
      body = text ? (JSON.parse(text) as Json) : {};
    } catch (error) {
      throw new NetworkError(`${name}: ${String(error)}`);
    }
    if (!res.ok) {
      this.log('warn', 'http_error', { rpc: name, status: res.status });
      throw new HttpError(res.status, body, name);
    }
    await this.receiveServerTime(body.server_time);
    if (body.status === 'account_deleted') {
      // 03 account deletion: stop sync and sign out.
      this.log('warn', 'stopped', { reason: 'account_deleted' });
      await this.store.put('stopped', 'account_deleted');
      await this.store.put('session_state', 'none');
      throw new SyncStopped('account_deleted');
    }
    if (body.upgrade_required) {
      this.log('warn', 'stopped', { reason: 'upgrade_required' });
      await this.store.put('stopped', 'upgrade_required');
      throw new SyncStopped('upgrade_required');
    }
    return body;
  }

  private async ensureRegistered(): Promise<void> {
    if (await this.store.get('registered', false)) return;
    const p: Json = {
      protocol_version: PROTOCOL_VERSION,
      device_id: this.deviceId,
      platform: this.env.platform,
      name: this.env.deviceName,
    };
    if (this.env.appVersion) p.app_version = this.env.appVersion;
    const res = await this.call('register_device', p);
    if (res.status !== 'applied') throw new Error(`register_device: ${JSON.stringify(res)}`);
    await this.store.put('registered', true);
    this.log('info', 'registered', { device: this.deviceId });
  }

  // -- push (02 §3) -----------------------------------------------------------------------

  /** Pushes every op that is not paused, in FIFO batches. Returns full_resync_required. */
  push(): Promise<boolean> {
    return this.exclusive(() => this.pushNow());
  }

  private async pushNow(): Promise<boolean> {
    await this.requireNetwork();
    await this.ensureRegistered();
    let resync = false;
    const sent = new Set<string>();
    for (;;) {
      const ops = (await this.store.outbox({ paused: false })).filter(
        (op) => !sent.has(op.clientChangeId),
      );
      if (!ops.length) return resync;
      const batch: OutboxRecord[] = [];
      let size = 0;
      for (const op of ops) {
        size += JSON.stringify(op.change).length;
        if (batch.length && (batch.length >= BATCH_CHANGES || size > BATCH_BYTES)) break;
        batch.push(op);
      }
      const ids = batch.map((op) => op.clientChangeId);
      for (const id of ids) {
        sent.add(id);
        this.inFlight.add(id);
      }
      let res: Json;
      let sending: OutboxRecord[];
      try {
        // The mark and the payloads in one transaction: a note edit lands before it and is sent,
        // or sees the mark and starts a new revision (editNote).
        sending = await this.store.transaction(() => this.store.markSent(ids));
        if (!sending.length) continue;
        res = await this.call('sync_push', {
          protocol_version: PROTOCOL_VERSION,
          device_id: this.deviceId,
          cursor: await this.store.get<number | null>('cursor', null),
          client_now: this.nowIso(),
          changes: sending.map((op) => op.change),
        });
      } catch (error) {
        if (error instanceof NetworkError) {
          await this.store.noteError(ids, error.message);
          this.log('warn', 'push_failed', { ops: ids.length, ...errorFields(error) });
        }
        throw error;
      } finally {
        for (const id of ids) this.inFlight.delete(id);
      }
      await this.store.put('clock_skew_seconds', res.clock_skew_seconds ?? null);
      resync = resync || Boolean(res.full_resync_required);
      const acks = new Map(
        ((res.acks as Json[]) ?? []).map((a) => [a.client_change_id as string, a]),
      );
      await this.store.transaction(async () => {
        for (const op of sending) await this.ack(op, acks.get(op.clientChangeId));
      });
      this.log('info', 'push', {
        ops: sending.length,
        acked: sending.filter((op) => acks.has(op.clientChangeId)).length,
        resync: Boolean(res.full_resync_required),
        clock_skew_seconds: (res.clock_skew_seconds as number | null | undefined) ?? null,
      });
    }
  }

  /** 02 Acknowledgements: the client action for each status. */
  private async ack(op: { clientChangeId: string; entity: string; id: string }, ack?: Json) {
    if (!ack) {
      await this.store.noteError([op.clientChangeId], 'no ack');
      return;
    }
    const status = ack.status as string;
    if (status === 'applied' || status === 'already_applied') {
      await this.store.removeOp(op.clientChangeId);
    } else if (status === 'purged') {
      this.log('warn', 'restore_dropped', { entity: op.entity, id: op.id });
      await this.store.removeOp(op.clientChangeId);
      await this.store.addNotice('purged', op.entity, op.id, ack);
      // The answer names the purge: the item is its tombstone now, not after the next pull.
      const row = await this.store.row(op.entity, op.id);
      await this.applyIncoming(op.entity, {
        id: op.id,
        seq: row?.seq ?? null,
        deleted_at: (ack.deleted_at as string | null | undefined) ?? (ack.purged_at as string),
        purged_at: ack.purged_at as string,
      } as Row);
    } else if (PAUSE_STATUSES.has(status)) {
      this.log('warn', 'op_paused', { status, entity: op.entity, id: op.id });
      await this.store.pauseOp(op.clientChangeId, status, ack);
    } else {
      this.log('error', 'unknown_ack', { status });
      throw new Error(`unknown ack status ${status}: ${JSON.stringify(ack)}`);
    }
  }

  // -- pull (02 §4) -----------------------------------------------------------------------

  /** Pulls pages until caught up. full_resync_required runs a full resync, then pulls on. */
  pull(): Promise<void> {
    return this.exclusive(() => this.pullNow());
  }

  private async pullNow(): Promise<void> {
    await this.requireNetwork();
    let changes = 0;
    for (;;) {
      const res = await this.call('sync_pull', {
        protocol_version: PROTOCOL_VERSION,
        since: (await this.store.get<number | null>('cursor', null)) ?? 0,
        limit: PULL_LIMIT,
        device_id: this.deviceId,
      });
      if (res.full_resync_required) {
        await this.fullResyncNow();
        continue;
      }
      await this.store.transaction(async () => {
        for (const change of res.changes as Json[]) {
          if (change.op === 'purge') {
            await this.applyPurge(change.entity as string, change.id as string);
          } else {
            await this.applyIncoming(change.entity as string, change.row as Row);
          }
        }
        await this.store.put('cursor', res.cursor);
      });
      changes += (res.changes as Json[]).length;
      if (!res.has_more) {
        if (changes) this.log('info', 'pull', { changes, cursor: res.cursor as number });
        return;
      }
    }
  }

  private async applyPurge(entity: string, id: string): Promise<void> {
    const row = await this.store.row(entity, id);
    await this.store.deleteRow(entity, id);
    if (entity === 'note_revisions' && row) await this.refreshNote(row.item_id as string);
  }

  /**
   * Merge on apply: the server row, then every pending local op of that row on top with the
   * server's rules. A purged item is only its tombstone; nothing is merged into it.
   */
  private async applyIncoming(entity: string, row: Row): Promise<void> {
    const before = `${this.hlc.lastMs}:${this.hlc.counter}`;
    for (const version of Object.values(row.field_versions ?? {})) {
      this.hlc.receiveVersion(version);
    }
    if (`${this.hlc.lastMs}:${this.hlc.counter}` !== before) {
      await this.store.put('hlc', [this.hlc.lastMs, this.hlc.counter]);
    }
    if (entity === 'items' && row.purged_at) {
      const stone = tombstone(row, row.purged_at as string);
      await this.store.saveRow('items', stone);
      await this.store.saveBase('items', row.id, stone);
      return;
    }
    const itemId = itemOf(entity, row);
    if (itemId && (await this.purgePending(itemId))) return;
    await this.rebuild(entity, row.id, row);
  }

  /**
   * Local row = the server's row (base) with every pending op of the row on top. Without a base
   * and without ops the row goes (a local create that was discarded).
   */
  private async rebuild(entity: string, id: string, base: Row | null): Promise<void> {
    const ops = (await this.store.outboxFor(entity, id)).filter((op) => op.op !== 'purge');
    if (base === null && !ops.length) {
      await this.applyPurge(entity, id);
      return;
    }
    let merged: Row = base ? { ...base } : { id, deleted_at: null, field_versions: {} };
    for (const op of ops) merged = overlay(merged, op.change, this.nowIso());
    await this.store.saveRow(entity, merged);
    if (base !== null) await this.store.saveBase(entity, id, base);
    if (entity === 'note_revisions') await this.refreshNote(merged.item_id as string);
    else if (entity === 'items') await this.refreshNote(merged.id);
  }

  private async purgePending(itemId: string): Promise<boolean> {
    return (await this.store.outboxFor('items', itemId)).some((op) => op.op === 'purge');
  }

  // -- full resync (02 §5) ----------------------------------------------------------------

  /**
   * Runs or resumes a full resync. Returns true when finished, false when it stopped after
   * `stopAfterPages` pages (progress stays in the database).
   */
  fullResync(options: { pageLimit?: number; stopAfterPages?: number } = {}): Promise<boolean> {
    return this.exclusive(() => this.fullResyncNow(options));
  }

  private async fullResyncNow(
    options: { pageLimit?: number; stopAfterPages?: number } = {},
  ): Promise<boolean> {
    await this.requireNetwork();
    let pages = 0;
    for (;;) {
      let snap = await this.store.get<SnapshotProgress | null>('snapshot', null);
      if (!snap) {
        snap = { snapshot_seq: null, cursor: null, limit: options.pageLimit ?? SNAPSHOT_LIMIT };
        await this.store.db.seen.clear();
      }
      const p: Json = {
        protocol_version: PROTOCOL_VERSION,
        limit: snap.limit,
        device_id: this.deviceId,
      };
      if (snap.snapshot_seq !== null) {
        p.snapshot_seq = snap.snapshot_seq;
        p.cursor = snap.cursor;
      }
      const res = await this.call('sync_snapshot', p);
      if (res.full_resync_required) {
        this.log('warn', 'snapshot_restarted');
        await this.store.put('snapshot', null);
        continue;
      }
      const progress = snap;
      await this.store.transaction(async () => {
        progress.snapshot_seq = res.snapshot_seq as number;
        for (const item of res.rows as { entity: string; id: string; row: Row }[]) {
          await this.applyIncoming(item.entity, item.row);
          await this.store.db.seen.put({ entity: item.entity, id: item.id });
        }
        for (const entity of res.completed_entities as string[]) await this.prune(entity);
        progress.cursor = res.cursor as SnapshotProgress['cursor'];
        if (res.has_more) {
          await this.store.put('snapshot', progress);
        } else {
          await this.store.put('snapshot', null);
          await this.store.db.seen.clear();
          await this.store.put('cursor', progress.snapshot_seq);
          await this.store.put('full_resyncs', (await this.store.get('full_resyncs', 0)) + 1);
        }
      });
      if (!res.has_more) this.log('info', 'full_resync', { pages: pages + 1 });
      if (!res.has_more) return true;
      pages += 1;
      if (options.stopAfterPages !== undefined && pages >= options.stopAfterPages) return false;
    }
  }

  /** §5 step 4: local rows that were in no page and have no pending op go. */
  private async prune(entity: string): Promise<void> {
    for (const id of await this.store.rowIds(entity)) {
      if (await this.store.db.seen.get([entity, id])) continue;
      if ((await this.store.outboxFor(entity, id)).length) continue;
      await this.applyPurge(entity, id);
    }
  }

  async snapshotUnfinished(): Promise<boolean> {
    return (await this.store.get('snapshot', null)) !== null;
  }

  // -- sync -------------------------------------------------------------------------------

  /**
   * Push, then pull until caught up. No cursor yet (first sign-in) or full_resync_required runs
   * a full resync; an unfinished full resync resumes first.
   */
  sync(): Promise<void> {
    return this.exclusive(async () => {
      await this.requireNetwork();
      await this.ensureRegistered();
      if (await this.snapshotUnfinished()) await this.fullResyncNow();
      const resync = await this.pushNow();
      if (resync || (await this.store.get('cursor', null)) === null) await this.fullResyncNow();
      await this.pullNow();
    });
  }

  /** A Realtime broadcast: pull when seq is above the cursor. Returns true when it pulled. */
  async onBroadcast(seq: number): Promise<boolean> {
    if (seq <= ((await this.store.get<number | null>('cursor', null)) ?? 0)) return false;
    await this.pull();
    return true;
  }

  // -- blobs (02 §8) ----------------------------------------------------------------------

  /**
   * Uploads queued bytes whose asset row the server has (the asset create was acked), then
   * verifies them with asset_mark_uploaded (BlobStore). Entries whose asset row is gone, or no
   * longer pending_upload, leave the queue with their journal entries.
   */
  upload(assetId?: string): Promise<void> {
    return this.exclusive(async () => {
      await this.requireNetwork();
      await this.pruneJournal();
      const outbox = await this.store.outbox();
      const unacked = new Set(
        outbox
          .filter((op) => op.entity === 'assets' || op.entity === 'collection_media')
          .map((op) => op.id),
      );
      // Writes saved while the upload runs (a note added after an image save) are pushed next to
      // the transfer, not after the whole upload (WP-10.11, ADR-0013 §1): each new outbox op, and
      // each TUS PATCH (a small image has only one), starts a push that runs beside the PATCH.
      // Pushes run one at a time, before each blob too. A full resync a push asks for waits
      // until the blob is done.
      const seen = new Set(outbox.map((op) => op.clientChangeId));
      let resync = false;
      const pushNew = async () => {
        const pending = await this.store.outbox({ paused: false });
        const added = pending.filter((op) => !seen.has(op.clientChangeId));
        if (!added.length) return;
        for (const op of added) seen.add(op.clientChangeId);
        try {
          if (await this.pushNow()) resync = true;
        } catch (error) {
          // Not sent: the push before the next blob tries them again.
          for (const op of added) seen.delete(op.clientChangeId);
          throw error;
        }
      };
      let pushing: Promise<void> = Promise.resolve();
      const pushInTurn = (): Promise<void> => {
        const run = pushing.then(pushNew);
        pushing = run.catch(() => undefined);
        return run;
      };
      let queued = false;
      const pushAlongside = () => {
        if (queued) return;
        queued = true;
        const run = pushing.then(() => {
          queued = false;
          return pushNew();
        });
        pushing = run.catch((error: unknown) => {
          // The ops stay in the outbox; the blob goes on.
          this.log('warn', 'upload_push_failed', errorFields(error));
        });
      };
      const hooks = { beforeChunk: pushAlongside };
      this.store.onAppend = pushAlongside;
      try {
        await this.uploadEach(assetId, unacked, hooks, async () => {
          await pushInTurn();
          if (resync) {
            resync = false;
            // In the push chain: a write saved meanwhile is pushed after the snapshot, not beside
            // it (the snapshot's prune would take its acked row for one the server dropped).
            const run = pushing.then(async () => {
              await this.fullResyncNow();
            });
            pushing = run.catch(() => undefined);
            await run;
          }
        });
      } finally {
        this.store.onAppend = null;
        await pushing;
      }
      if (resync) await this.fullResyncNow();
    });
  }

  /** The upload queue, one blob at a time; `beforeBlob` runs before each one. */
  private async uploadEach(
    assetId: string | undefined,
    unacked: Set<string>,
    hooks: UploadHooks,
    beforeBlob: () => Promise<void>,
  ): Promise<void> {
    for (const entry of await this.store.uploads()) {
      const aid = entry.assetId;
      if ((assetId && aid !== assetId) || unacked.has(aid)) continue;
      await beforeBlob();
      // An entry names an asset or, for a page cover, a collection_media row (WP-10.35).
      const asset = await this.store.row('assets', aid);
      const entity = asset ? 'assets' : 'collection_media';
      const row = asset ?? (await this.store.row('collection_media', aid));
      if (!row || row.state !== 'pending_upload') {
        await this.store.uploadDone(aid);
        continue;
      }
      const ref = { ...row, kind: asset ? 'asset' : 'media' } as unknown as AssetRef;
      const result = await this.blobs.upload(ref, hooks);
      switch (result.status) {
        case 'uploaded':
          await this.store.transaction(async () => {
            await this.store.uploadDone(aid);
            await this.applyIncoming(entity, result.asset as Row);
          });
          break;
        case 'paused':
          await this.expireIfValid();
          this.log('warn', 'upload_session', { asset: aid });
          throw new SessionInvalid('the server refused the session');
        case 'bytes_missing':
          // The bytes are gone here and on the server: the asset is failed (02 assets).
          this.log(lookedUpAgain(row) ? 'warn' : 'error', 'asset_failed', {
            asset: aid,
            reason: result.reason,
          });
          await this.store.transaction(async () => {
            await this.store.uploadDone(aid);
            await this.write(entity, aid, { state: 'failed' });
            if (asset && lookedUpAgain(row)) await this.previewLost(row);
          });
          break;
        case 'rejected':
          this.log('warn', 'upload_rejected', { asset: aid, reason: result.reason });
          if (result.reason === 'target_deleted' || result.reason === 'forbidden_reference') {
            await this.store.uploadDone(aid);
          } else if (result.reason === 'too_large') {
            // Storage refused the size (HTTP 413): no retry gets it in. The asset is failed, so
            // Needs attention lists it (asset_failed); the bytes stay here.
            await this.store.transaction(async () => {
              await this.store.uploadDone(aid);
              await this.write(entity, aid, { state: 'failed' });
              if (asset && lookedUpAgain(row)) await this.previewLost(row);
            });
          } else {
            await this.store.uploadFailed(aid, result.reason);
          }
          break;
        default:
          this.log('warn', 'upload_retry', { asset: aid });
          await this.store.uploadFailed(aid, result.reason);
      }
    }
  }

  /**
   * A website's preview or icon whose object is gone (link-preview stored it, this device never
   * held its bytes, and Storage GC removed it while the row waited in the outbox): it stops being
   * the cover, and the item's preview_checked_at is cleared so the preview is looked up again
   * (link_preview.ts backfill, the web library's preview queue). Inside the caller's transaction.
   */
  private async previewLost(asset: Row): Promise<void> {
    const itemId = asset.item_id as string;
    const item = await this.store.row('items', itemId);
    if (!item || item.deleted_at || item.purged_at) return;
    const fields: Json = { preview_checked_at: null };
    if (item.cover_asset_id === asset.id) fields.cover_asset_id = null;
    await this.write('items', itemId, fields);
  }

  /** Journal entries without an upload queue entry (the asset or item went) are dropped. */
  private async pruneJournal(): Promise<void> {
    const queued = new Set((await this.store.uploads()).map((u) => u.assetId));
    for (const entry of await this.store.db.journal.toArray()) {
      if (!queued.has(entry.assetId)) await this.store.db.journal.delete(entry.assetId);
    }
  }

  /** Downloads uploaded assets this device does not hold and checks their sha256. */
  download(filter: { assetId?: string; itemId?: string } = {}): Promise<void> {
    return this.exclusive(async () => {
      await this.requireNetwork();
      for (const row of await this.store.rows('assets')) {
        if (row.state !== 'uploaded' || (await this.store.hasBytes(row.id))) continue;
        if (filter.assetId && row.id !== filter.assetId) continue;
        if (filter.itemId && row.item_id !== filter.itemId) continue;
        let blob: Blob;
        try {
          blob = await this.blobs.download(row as unknown as AssetRef);
        } catch (error) {
          if (error instanceof BlobError && error.kind === 'session') {
            await this.expireIfValid();
            throw new SessionInvalid('the server refused the session');
          }
          if (error instanceof TypeError) throw new NetworkError(error.message);
          throw error;
        }
        await this.store.putBytes(row.id, new Uint8Array(await blob.arrayBuffer()));
      }
    });
  }

  // -- Needs attention and status ---------------------------------------------------------

  /**
   * Kinds of the open Needs attention entries: paused ops (their ack status), dropped restores
   * (purged) and failed assets (asset_failed) other than website previews and icons, which are
   * looked up again (assetNeedsAttention).
   */
  async attention(): Promise<string[]> {
    const kinds = (await this.store.outbox({ paused: true })).map((op) => op.paused!);
    kinds.push(...(await this.store.notices()).map((n) => n.kind));
    for (const a of await this.store.rows('assets')) {
      if (assetNeedsAttention(a)) kinds.push('asset_failed');
    }
    return kinds.sort();
  }

  /**
   * Drops paused ops (and notices) of `kind`, or all. Each row returns to the server's state with
   * the remaining pending ops on top.
   */
  discard(kind?: string): Promise<void> {
    return this.store.transaction(async () => {
      const rows = new Map<string, [string, string]>();
      for (const op of await this.store.outbox({ paused: true })) {
        if (kind === undefined || op.paused === kind) {
          await this.store.removeOp(op.clientChangeId);
          if (op.id != null) rows.set(`${op.entity}/${op.id}`, [op.entity, op.id]);
        }
      }
      await this.store.clearNotices(kind);
      for (const key of [...rows.keys()].sort()) {
        const [entity, id] = rows.get(key)!;
        const base = await this.store.base(entity, id);
        if (entity === 'items' && base?.purged_at) continue;
        await this.rebuild(entity, id, base);
      }
    });
  }

  /** Retry: every paused op goes with the next push. */
  retry(): Promise<void> {
    return this.store.transaction(() => this.store.unpauseAll());
  }

  private async opItem(change: Change & { item_id?: string }): Promise<string | null> {
    if (change.entity === 'jobs') return change.item_id ?? null;
    if (change.entity === 'items' || DETAIL_ENTITIES.has(change.entity)) return change.id;
    const fields = change.fields ?? {};
    if ('item_id' in fields) return fields.item_id as string;
    const row = await this.store.row(change.entity, change.id);
    return (row?.item_id as string | undefined) ?? null;
  }

  /** 02 §12 for one item from this device's local state. */
  async itemStatus(itemId: string): Promise<ItemStatus> {
    const item = (await this.store.row('items', itemId)) ?? ({ id: itemId } as Row);
    const ops = [];
    for (const op of await this.store.outbox()) {
      if ((await this.opItem(op.change)) === itemId) ops.push(op);
    }
    const paused = ops.filter((op) => op.paused).map((op) => op.paused!);
    const inFlight = ops.filter((op) => this.inFlight.has(op.clientChangeId)).length;
    const detail = await this.store.row(
      item.type === 'video' ? 'transcripts' : 'reading_content',
      itemId,
    );
    const assets: StatusAsset[] = [];
    for (const a of await this.store.rowsOfItem('assets', itemId)) {
      assets.push({
        id: a.id,
        role: a.role as string,
        server_state: a.state as StatusAsset['server_state'],
        origin_here: a.origin_device_id === this.deviceId,
        local: await this.store.hasBytes(a.id),
        mime: (a.mime as string | null | undefined) ?? null,
        deleted_at: (a.deleted_at as string | null | undefined) ?? null,
      });
    }
    return deriveStatus({
      type: (item.type as string | undefined) ?? 'note',
      cover_asset_id: (item.cover_asset_id as string | null | undefined) ?? null,
      outbox: {
        pending: ops.length - paused.length - inFlight,
        in_flight: inFlight,
        paused_error: paused[0] ?? null,
      },
      network: this.env.online() ? 'online' : 'offline',
      session: await this.sessionState(),
      assets,
      reading: (detail?.state as string | undefined) ?? null,
    });
  }
}

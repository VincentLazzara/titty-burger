// One install: the extension in one Firefox profile (or a simulated device in tests). It keeps one
// Account (database, outbox, upload queue, device id) per user id and never mixes them, plus the
// unassigned store for captures made while signed out (docs/dev-plan/02 §11).
import { Auth, type KeyValueStore } from './auth';
import { SaverDB, UNASSIGNED, databaseName } from './db';
import { Account, type EngineEnv, type TokenSource } from './engine';
import type { Change } from './merge';

const ACTIVE_KEY = 'saver.active';

export interface InstallOptions extends EngineEnv {
  /** browser.storage.local in the extension. Holds the session and the active account id. */
  kv: KeyValueStore;
  /** Defaults to an Auth over `kv`. */
  auth?: Auth;
  authStorageKey?: string;
}

export class Install {
  auth: Auth;
  readonly accounts = new Map<string, Account>();
  active: Account | null = null;
  private unassignedStore: Account | null = null;
  private readonly tokens: TokenSource;

  constructor(readonly options: InstallOptions) {
    this.auth = options.auth ?? this.newAuth();
    this.tokens = { accessToken: (userId, o) => this.auth.accessToken(userId, o) };
  }

  private newAuth(): Auth {
    return new Auth({
      supabaseUrl: this.options.supabaseUrl,
      anonKey: this.options.anonKey,
      storage: this.options.kv,
      storageKey: this.options.authStorageKey,
      fetch: this.options.fetch,
    });
  }

  /** Reads the active account from storage: the event page calls this on every start. */
  async load(): Promise<this> {
    const active = await this.options.kv.get(ACTIVE_KEY);
    this.active = active ? await this.account(active) : null;
    return this;
  }

  async account(userId: string): Promise<Account> {
    let account = this.accounts.get(userId);
    if (!account) {
      account = await Account.open(this.options, this.tokens, userId);
      this.accounts.set(userId, account);
    }
    return account;
  }

  /** Captures go to the active account, or to the unassigned store while signed out. */
  async captureTarget(): Promise<Account> {
    return this.active ?? this.unassigned();
  }

  async unassigned(): Promise<Account> {
    this.unassignedStore ??= await Account.open(this.options, this.tokens, UNASSIGNED);
    return this.unassignedStore;
  }

  /** Makes the account of a fresh session active. Another account's database stays as it is. */
  async activate(userId: string): Promise<Account> {
    const account = await this.account(userId);
    await account.setSessionState('valid');
    this.active = account;
    await this.options.kv.set(ACTIVE_KEY, userId);
    return account;
  }

  async signInWithPassword(email: string, password: string): Promise<Account> {
    const session = await this.auth.signInWithPassword(email, password);
    return this.activate(session.userId);
  }

  /** After a sign-in finished elsewhere (the options page): adopt the stored session. */
  async adoptStoredSession(): Promise<Account | null> {
    const session = await this.auth.current();
    return session ? this.activate(session.userId) : null;
  }

  /** Signs out and keeps the account's database and pending work (02 §11). */
  async signOut(): Promise<void> {
    if (this.options.online()) await this.auth.signOut();
    else await this.options.kv.remove(this.auth.storageKey);
    if (this.active) await this.active.setSessionState('none');
    this.active = null;
    await this.options.kv.remove(ACTIVE_KEY);
  }

  /** Item ids in the unassigned store (captures made while signed out). */
  async unassignedItems(): Promise<string[]> {
    const store = await this.unassigned();
    return (await store.store.rows('items')).filter((r) => !r.deleted_at).map((r) => r.id);
  }

  /**
   * Moves the signed-out captures into `target` (the user said yes at sign-in): every queued
   * change is written again in order under the target account, with that account's device id,
   * storage paths and new versions; bytes and upload entries move with it. Then the unassigned
   * store is emptied.
   */
  async adoptUnassigned(target: Account): Promise<number> {
    const source = await this.unassigned();
    const ops = await source.store.outbox();
    const assetIds = (await source.store.uploads()).map((u) => u.assetId);
    const bytes = new Map<string, Uint8Array>();
    for (const id of assetIds) {
      const data = await source.store.getBytes(id);
      if (data) bytes.set(id, data);
    }
    await target.store.transaction(async () => {
      for (const { change } of ops) await this.replay(target, change);
      for (const [id, data] of bytes) await target.store.putBytes(id, data);
      for (const id of assetIds) {
        if (bytes.has(id)) await target.store.queueUpload(id);
      }
    });
    const items = new Set(ops.filter((op) => op.entity === 'items').map((op) => op.id)).size;
    await this.clearUnassigned();
    return items;
  }

  private async replay(target: Account, change: Change): Promise<void> {
    if (change.op === 'delete') return target.delete(change.entity, change.id);
    if (change.op === 'restore') return target.restore(change.id);
    if (change.op === 'purge') return target.purge(change.id);
    const fields = { ...change.fields };
    if (change.entity === 'assets') {
      if ('storage_path' in fields) fields.storage_path = `${target.userId}/${fields.sha256}`;
      if ('origin_device_id' in fields) fields.origin_device_id = target.deviceId;
    }
    if (change.entity === 'note_revisions' && 'device_id' in fields) {
      fields.device_id = target.deviceId;
    }
    return target.write(change.entity, change.id, fields);
  }

  /** Discards the signed-out captures (the user chose to discard them). */
  async clearUnassigned(): Promise<void> {
    const store = await this.unassigned();
    store.close();
    this.unassignedStore = null;
    await new SaverDB(databaseName(UNASSIGNED), this.options.idb).delete();
  }

  /** The app quits and starts again: memory is lost; databases and the session stay. */
  async restart(): Promise<void> {
    this.close();
    if (!this.options.auth) this.auth = this.newAuth();
    await this.load();
  }

  close(): void {
    for (const account of this.accounts.values()) account.close();
    this.accounts.clear();
    this.unassignedStore?.close();
    this.unassignedStore = null;
    this.active = null;
  }
}

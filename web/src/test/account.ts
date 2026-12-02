// An offline Account over an in-memory IndexedDB, for unit tests. Test code only.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { Account, type EngineEnv } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';

export interface OfflineAccount {
  account: Account;
  env: EngineEnv;
  idb: IDBFactory;
  setNow(ms: number): void;
}

export async function offlineAccount(userId: string, nowMs = Date.now()): Promise<OfflineAccount> {
  let now = nowMs;
  const idb = new IDBFactory();
  const env: EngineEnv = {
    supabaseUrl: 'http://127.0.0.1:1',
    anonKey: 'test',
    fetch: () => Promise.reject(new TypeError('offline')),
    now: () => now,
    online: () => false,
    platform: 'web',
    deviceName: 'Web test',
    idb: { indexedDB: idb, IDBKeyRange },
  };
  const account = await Account.open(env, { accessToken: async () => null }, userId);
  return { account, env, idb, setNow: (ms) => (now = ms) };
}

/** Stores server rows as a pull would: the row and its base. */
export async function seed(account: Account, rows: { entity: string; row: Row }[]): Promise<void> {
  await account.store.transaction(async () => {
    for (const { entity, row } of rows) {
      await account.store.saveRow(entity, row);
      await account.store.saveBase(entity, row.id, row);
    }
  });
}

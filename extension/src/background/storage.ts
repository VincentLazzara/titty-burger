// browser.storage.local as the string key-value store for the session and the active account.
import type { KeyValueStore } from '../sync/auth';

export class StorageLocal implements KeyValueStore {
  async get(key: string): Promise<string | null> {
    const value = (await browser.storage.local.get(key))[key];
    return typeof value === 'string' ? value : null;
  }

  async set(key: string, value: string): Promise<void> {
    await browser.storage.local.set({ [key]: value });
  }

  async remove(key: string): Promise<void> {
    await browser.storage.local.remove(key);
  }
}

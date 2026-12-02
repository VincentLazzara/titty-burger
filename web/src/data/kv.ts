// The KeyValueStore the extension's Auth and Install use (extension/src/sync/auth.ts), over the
// tab's localStorage: the session and the PKCE verifier survive the sign-in redirect.
import type { KeyValueStore } from '@saver/extension/sync/auth';

export class LocalStorageKV implements KeyValueStore {
  constructor(private readonly storage: Storage = localStorage) {}

  async get(key: string): Promise<string | null> {
    return this.storage.getItem(key);
  }

  async set(key: string, value: string): Promise<void> {
    this.storage.setItem(key, value);
  }

  async remove(key: string): Promise<void> {
    this.storage.removeItem(key);
  }
}

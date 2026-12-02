// vitest:upload_too_large (WP-10.60): Storage refuses a file over its size limit with HTTP 413
// (BlobStore: rejected too_large). No retry can get it in, so the upload stops for good: the
// asset is failed, it leaves the upload queue (no request on the next sync), Needs attention
// lists it (asset_failed), and the bytes stay on this device.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetRow, putAsset } from '../acquire/save';
import { sha256Hex } from '../blob/sha256';
import { MemoryKeyValueStore } from './auth';
import { uuid7 } from './hlc';
import { Install } from './install';
import { TestStack, type ScenarioUser } from './testing/stack';

const stack = new TestStack();
let user: ScenarioUser;
const TIMEOUT = 60_000;

beforeAll(async () => {
  user = await stack.createUser('too-large');
});

afterAll(async () => {
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

describe('an upload Storage refuses as too large', () => {
  it(
    'marks the asset failed and never tries it again',
    async () => {
      let creates = 0;
      const install = new Install({
        supabaseUrl: stack.url,
        anonKey: stack.anonKey,
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url.endsWith('/storage/v1/upload/resumable') && init?.method === 'POST') {
            creates++;
            return new Response('{"error":"Payload too large"}', { status: 413 });
          }
          return fetch(input, init);
        },
        now: () => Date.now(),
        online: () => true,
        platform: 'firefox',
        deviceName: 'firefox-413',
        idb: { indexedDB: new IDBFactory(), IDBKeyRange },
        kv: new MemoryKeyValueStore(),
      });
      const account = await install.signInWithPassword(user.email, user.password);
      const item = uuid7();
      const original = uuid7();
      const data = new TextEncoder().encode(`a large video ${item}`);
      const file = {
        bytes: data,
        mime: 'video/mp4',
        sha256: await sha256Hex(data),
        width: 640,
        height: 360,
      };
      await account.store.transaction(async () => {
        await account.write('items', item, { type: 'video', source_url: 'https://x.example/v' });
        await putAsset(
          account,
          original,
          file,
          assetRow(account, item, 'original', 'background_fetch', file, null),
        );
      });
      await account.sync();
      await account.upload();
      expect(creates).toBe(1);
      expect(await account.store.row('assets', original)).toMatchObject({ state: 'failed' });
      expect(await account.store.uploads()).toEqual([]);
      expect(await account.attention()).toEqual(['asset_failed']);
      expect(await account.store.hasBytes(original)).toBe(true);

      await account.sync();
      await account.upload();
      expect(creates).toBe(1);
      const [server] = await stack.select('assets', { id: `eq.${original}` });
      expect(server).toMatchObject({ state: 'failed' });
      install.close();
    },
    TIMEOUT,
  );
});

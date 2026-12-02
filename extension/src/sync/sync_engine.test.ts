// vitest:sync_engine (WP-10.11, ADR-0013 §1): a write saved while an upload runs, such as the
// note the user adds in the HUD after saving an image, is pushed while the blob goes up (next to
// its TUS PATCH, so also for a one-chunk image), not after the whole upload. Runs against the local
// stack.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetRow, putAsset } from '../acquire/save';
import { MemoryKeyValueStore } from './auth';
import type { Account } from './engine';
import { uuid7 } from './hlc';
import { Install } from './install';
import { TestStack, type ScenarioUser } from './testing/stack';

const stack = new TestStack();
let user: ScenarioUser;

const TIMEOUT = 60_000;
/** Small TUS chunks so one test image takes several (the local stack accepts any size). */
const CHUNK = 128 * 1024;

beforeAll(async () => {
  user = await stack.createUser('A');
});

afterAll(async () => {
  await stack.deleteUser(user.id).catch(() => undefined);
});

const bytes = (text: string) => new TextEncoder().encode(text);

/** Resolves once `ready()` holds, or after `ms` (the caller's expectations then fail). */
async function until(ready: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
}

/** An install whose requests are logged: "upload" for each new TUS upload (one per blob),
 * "push:<entities>" for each sync_push and, with `onPatch`, "patch" for each TUS chunk.
 * `onUpload` runs when an upload starts, `onPatch` when a chunk starts. `failPush(n)` makes the
 * n-th sync_push fail as a network error. No `chunkSize` means the production TUS chunk size. */
function device(
  onUpload: (n: number) => Promise<void> | void,
  options: {
    chunkSize?: number;
    onPatch?: (n: number) => Promise<void> | void;
    failPush?: (n: number) => boolean;
  } = {},
) {
  const events: string[] = [];
  let uploads = 0;
  let patches = 0;
  let pushes = 0;
  const install = new Install({
    uploadChunkSize: options.chunkSize,
    supabaseUrl: stack.url,
    anonKey: stack.anonKey,
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.endsWith('/storage/v1/upload/resumable') && method === 'POST') {
        events.push('upload');
        await onUpload(++uploads);
      } else if (
        options.onPatch &&
        url.includes('/storage/v1/upload/resumable/') &&
        method === 'PATCH'
      ) {
        events.push('patch');
        await options.onPatch?.(++patches);
      } else if (url.endsWith('/rest/v1/rpc/sync_push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          p?: { changes?: { entity: string }[] };
        };
        const entities = new Set((body.p?.changes ?? []).map((c) => c.entity));
        events.push(`push:${[...entities].join(',')}`);
        if (options.failPush?.(++pushes)) throw new TypeError('Failed to fetch');
      }
      return fetch(input, init);
    },
    now: () => Date.now(),
    online: () => true,
    platform: 'firefox',
    deviceName: 'firefox1',
    idb: { indexedDB: new IDBFactory(), IDBKeyRange },
    kv: new MemoryKeyValueStore(),
  });
  return { install, events };
}

describe('sync engine: upload and push', () => {
  it(
    'pushes a note written during a multi-blob upload before the next blob',
    async () => {
      let account: Account | null = null;
      const item = uuid7();
      let noteWritten: Promise<string> | null = null;
      const { install, events } = device(async (n) => {
        // The user adds a note while the first image uploads.
        if (n === 1 && account) noteWritten = account.editNote(item, 'Bid at most 60');
        if (noteWritten) await noteWritten;
      });
      account = await install.signInWithPassword(user.email, user.password);
      await account.write('items', item, { type: 'image', title: 'Three photos' });
      const assets = [uuid7(), uuid7(), uuid7()];
      for (const [i, id] of assets.entries()) {
        await account.attachAsset(item, id, 'original', bytes(`photo ${i} of ${item}`), {
          cover: i === 0,
        });
      }
      await account.sync();
      events.length = 0;

      await account.upload();

      // The note went out right after the first blob, and nothing waits once the upload ends.
      expect(events).toEqual(['upload', 'push:note_revisions', 'upload', 'upload']);
      expect(await account.store.outbox()).toEqual([]);
      const notes = await stack.select('note_revisions', { item_id: `eq.${item}` });
      expect(notes).toMatchObject([{ body_md: 'Bid at most 60' }]);
      const uploaded = await stack.select('assets', { item_id: `eq.${item}` });
      expect(uploaded.map((a) => a.state)).toEqual(['uploaded', 'uploaded', 'uploaded']);
      install.close();
    },
    TIMEOUT,
  );

  it(
    'pushes a note written during a one-image multi-chunk upload before the upload ends',
    async () => {
      let account: Account | null = null;
      const item = uuid7();
      let noteWritten: Promise<string> | null = null;
      const { install, events } = device(() => undefined, {
        chunkSize: CHUNK,
        onPatch: async (n) => {
          // The user adds a note while the first chunk of the only image goes up; that chunk
          // takes as long as the push needs.
          if (n === 1 && account) noteWritten = account.editNote(item, 'Pick up Friday');
          if (noteWritten) await noteWritten;
          if (n === 1) await until(() => events.includes('push:note_revisions'));
        },
      });
      account = await install.signInWithPassword(user.email, user.password);
      await account.write('items', item, { type: 'image', title: 'One photo' });
      const photo = new Uint8Array(CHUNK * 3 + 1000);
      crypto.getRandomValues(photo.subarray(0, 65_536));
      photo.set(bytes(item), 70_000);
      await account.attachAsset(item, uuid7(), 'original', photo, { cover: true });
      await account.sync();
      events.length = 0;

      await account.upload();

      // The note went out after the first chunk, while three chunks of the blob were still to go.
      expect(events).toEqual(['upload', 'patch', 'push:note_revisions', 'patch', 'patch', 'patch']);
      expect(await account.store.outbox()).toEqual([]);
      const notes = await stack.select('note_revisions', { item_id: `eq.${item}` });
      expect(notes).toMatchObject([{ body_md: 'Pick up Friday' }]);
      const uploaded = await stack.select('assets', { item_id: `eq.${item}` });
      expect(uploaded.map((a) => a.state)).toEqual(['uploaded']);
      install.close();
    },
    TIMEOUT,
  );

  it(
    'pushes a note written during a one-chunk image upload while its only PATCH runs',
    async () => {
      let account: Account | null = null;
      const item = uuid7();
      const { install, events } = device(() => undefined, {
        // No chunkSize: the production 6 MiB TUS chunk, so this image goes up in one PATCH.
        onPatch: async (n) => {
          // The user adds a note while the only chunk goes up; the PATCH takes as long as the
          // push needs, so a push that waits for the upload never comes.
          if (n !== 1 || !account) return;
          await account.editNote(item, 'Ask about the frame');
          await until(() => events.includes('push:note_revisions'));
        },
      });
      account = await install.signInWithPassword(user.email, user.password);
      await account.write('items', item, { type: 'image', title: 'One small photo' });
      const photo = new Uint8Array(300_000);
      crypto.getRandomValues(photo.subarray(0, 65_536));
      photo.set(bytes(item), 70_000);
      await account.attachAsset(item, uuid7(), 'original', photo, { cover: true });
      await account.sync();
      events.length = 0;

      await account.upload();

      expect(events).toEqual(['upload', 'patch', 'push:note_revisions']);
      expect(await account.store.outbox()).toEqual([]);
      const notes = await stack.select('note_revisions', { item_id: `eq.${item}` });
      expect(notes).toMatchObject([{ body_md: 'Ask about the frame' }]);
      const uploaded = await stack.select('assets', { item_id: `eq.${item}` });
      expect(uploaded.map((a) => a.state)).toEqual(['uploaded']);
      install.close();
    },
    TIMEOUT,
  );

  it(
    'pushes a note written while the image is verified, before the upload returns',
    async () => {
      let account: Account | null = null;
      const item = uuid7();
      let written = false;
      const { install, events } = device(() => undefined, {
        onPatch: () => undefined,
      });
      account = await install.signInWithPassword(user.email, user.password);
      await account.write('items', item, { type: 'image', title: 'Verified photo' });
      await account.attachAsset(item, uuid7(), 'original', bytes(`verify ${item}`), {
        cover: true,
      });
      await account.sync();
      events.length = 0;
      const original = account.blobs.upload.bind(account.blobs);
      account.blobs.upload = async (asset, hooks) => {
        const result = await original(asset, hooks);
        // A note saved after the last chunk, before the upload call returns.
        if (!written) {
          written = true;
          await account!.editNote(item, 'Saved late');
        }
        return result;
      };

      await account.upload();

      expect(events).toEqual(['upload', 'patch', 'push:note_revisions']);
      expect(await account.store.outbox()).toEqual([]);
      install.close();
    },
    TIMEOUT,
  );

  it(
    'pushes again before the next blob when the push next to a chunk failed',
    async () => {
      let account: Account | null = null;
      const item = uuid7();
      let failNext = false;
      const { install, events } = device(() => undefined, {
        onPatch: async (n) => {
          if (n !== 1 || !account) return;
          await account.editNote(item, 'Retry me');
          await until(() => events.includes('push:note_revisions'));
        },
        failPush: () => {
          const fail = failNext;
          failNext = false;
          return fail;
        },
      });
      account = await install.signInWithPassword(user.email, user.password);
      await account.write('items', item, { type: 'image', title: 'Two photos, flaky push' });
      for (const [i, id] of [uuid7(), uuid7()].entries()) {
        await account.attachAsset(item, id, 'original', bytes(`flaky ${i} of ${item}`));
      }
      await account.sync();
      events.length = 0;
      failNext = true;

      await account.upload();

      // The push next to the first PATCH failed; the note goes out before the second blob.
      expect(events).toEqual([
        'upload',
        'patch',
        'push:note_revisions',
        'push:note_revisions',
        'upload',
        'patch',
      ]);
      expect(await account.store.outbox()).toEqual([]);
      const notes = await stack.select('note_revisions', { item_id: `eq.${item}` });
      expect(notes).toMatchObject([{ body_md: 'Retry me' }]);
      install.close();
    },
    TIMEOUT,
  );

  it(
    'does not push a note written during a full resync the upload runs until the resync ends',
    async () => {
      let account: Account | null = null;
      const item = uuid7();
      const { install, events } = device(async (n) => {
        // A note while the first blob goes up: its push asks for a full resync.
        if (n === 1 && account) {
          await account.editNote(item, 'Before the resync');
          await until(() => events.includes('push:note_revisions'));
        }
      });
      account = await install.signInWithPassword(user.email, user.password);
      await account.write('items', item, { type: 'image', title: 'Two photos, resync' });
      for (const [i, id] of [uuid7(), uuid7()].entries()) {
        await account.attachAsset(item, id, 'original', bytes(`resync ${i} of ${item}`));
      }
      await account.sync();
      events.length = 0;
      const inner = account as unknown as {
        pushNow(): Promise<boolean>;
        fullResyncNow(options?: unknown): Promise<void>;
      };
      const push = inner.pushNow.bind(account);
      let askResync = true;
      inner.pushNow = async () => {
        const resync = await push();
        if (!askResync) return resync;
        askResync = false;
        return true;
      };
      const resync = inner.fullResyncNow.bind(account);
      let during: string[] | null = null;
      let second = '';
      inner.fullResyncNow = async (options) => {
        if (during) return resync(options);
        during = [];
        const start = events.length;
        // The user saves another note while the snapshot is read.
        const note = account!.editNote(item, 'During the resync');
        await resync(options);
        second = await note;
        await new Promise((r) => setTimeout(r, 300));
        during = events.slice(start);
      };

      await account.upload();

      // The resync ran before the second blob, and no push ran beside it.
      expect(during).not.toBeNull();
      expect(during!.filter((e) => e.startsWith('push'))).toEqual([]);
      // The note saved meanwhile is still here, and goes out with the next push.
      expect(await account.store.row('note_revisions', second)).toBeTruthy();
      await account.sync();
      expect(await account.store.outbox()).toEqual([]);
      const notes = await stack.select('note_revisions', { item_id: `eq.${item}` });
      expect(notes.map((r) => r.body_md)).toContain('During the resync');
      install.close();
    },
    TIMEOUT,
  );

  it(
    'does not push again between blobs when nothing new was written',
    async () => {
      const { install, events } = device(() => undefined);
      const account = await install.signInWithPassword(user.email, user.password);
      const item = uuid7();
      await account.write('items', item, { type: 'image', title: 'Two photos' });
      for (const [i, id] of [uuid7(), uuid7()].entries()) {
        await account.attachAsset(item, id, 'original', bytes(`still ${i} of ${item}`));
      }
      await account.sync();
      events.length = 0;
      await account.upload();
      expect(events).toEqual(['upload', 'upload']);
      install.close();
    },
    TIMEOUT,
  );
});

describe('sync engine: a website preview whose object is gone', () => {
  it(
    'is marked failed, leaves the cover and is looked up again (phase-8 R2)',
    async () => {
      // link-preview stored the preview and icon; the device keeps no bytes for them. The rows
      // waited in the outbox longer than a day (browser closed), so Storage GC removed the
      // unreferenced objects. The upload finds the bytes neither here nor on the server.
      const { install } = device(() => undefined);
      const account = await install.signInWithPassword(user.email, user.password);
      const item = uuid7();
      const preview = uuid7();
      const icon = uuid7();
      // Hashes of objects that were never stored (or were removed): unique to this test.
      const sha = (n: number) => `${uuid7().replace(/-/g, '')}${String(n).repeat(32)}`;
      await account.store.transaction(async () => {
        await account.write('items', item, {
          type: 'link',
          source_url: 'https://example.org/gone',
          preview_checked_at: '2026-11-05T12:00:00.000Z',
        });
        for (const [id, role, n] of [
          [preview, 'preview', 1],
          [icon, 'icon', 2],
        ] as const) {
          const file = { mime: 'image/png', sha256: sha(n), width: 10, height: 10, size: 1234 };
          await putAsset(
            account,
            id,
            file,
            assetRow(account, item, role, 'server_fetch', file, `https://cdn.example/${role}.png`),
          );
        }
        await account.write('items', item, { cover_asset_id: preview });
      });
      await account.sync();

      await account.upload();
      await account.sync();

      expect(await account.store.uploads()).toEqual([]);
      for (const id of [preview, icon]) {
        expect(await account.store.row('assets', id)).toMatchObject({ state: 'failed' });
      }
      const local = await account.store.row('items', item);
      expect(local).toMatchObject({ cover_asset_id: null });
      expect(local!.preview_checked_at ?? null).toBeNull();
      const [server] = await stack.select('items', { id: `eq.${item}` });
      expect(server).toMatchObject({ cover_asset_id: null, preview_checked_at: null });
      const states = await stack.select('assets', { item_id: `eq.${item}` });
      expect(states.map((a) => a.state)).toEqual(['failed', 'failed']);
      // Nothing for the user to do: the preview is looked up again.
      expect(await account.attention()).toEqual([]);
      expect(await account.store.outbox()).toEqual([]);
      install.close();
    },
    TIMEOUT,
  );

  it(
    'another role whose bytes are gone stays the cover and in Needs attention',
    async () => {
      // Only a website's preview or icon is looked up again: a lost original is the user's to
      // see (asset_failed), and the item's cover and preview check are left as they are.
      const { install } = device(() => undefined);
      const account = await install.signInWithPassword(user.email, user.password);
      const item = uuid7();
      const original = uuid7();
      const checked = '2026-11-05T12:00:00.000Z';
      const file = {
        mime: 'image/jpeg',
        sha256: `${uuid7().replace(/-/g, '')}${'3'.repeat(32)}`,
        width: 10,
        height: 10,
        size: 1234,
      };
      await account.store.transaction(async () => {
        await account.write('items', item, {
          type: 'image',
          source_url: 'https://example.org/kept',
          preview_checked_at: checked,
        });
        await putAsset(
          account,
          original,
          file,
          assetRow(account, item, 'original', 'page_local', file, null),
        );
        await account.write('items', item, { cover_asset_id: original });
      });
      await account.sync();

      await account.upload();
      await account.sync();

      expect(await account.store.row('assets', original)).toMatchObject({ state: 'failed' });
      const local = await account.store.row('items', item);
      expect(local).toMatchObject({ cover_asset_id: original });
      expect(Date.parse(String(local!.preview_checked_at))).toBe(Date.parse(checked));
      expect(await account.attention()).toEqual(['asset_failed']);
      install.close();
    },
    TIMEOUT,
  );
});

// WP-10.35 (ADR-0018 §7): a page cover uploaded from a file is a collection_media row, not an
// asset of an item. Its bytes go up through the same upload queue and BlobStore.
describe('sync engine: a page cover without an item', () => {
  it(
    'uploads a collection_media row and marks it uploaded, with no item or asset',
    async () => {
      const { install } = device(() => undefined);
      const account = await install.signInWithPassword(user.email, user.password);
      const collection = uuid7();
      const media = uuid7();
      await account.write('collections', collection, { name: 'Apartment', sort_key: 'V' });
      await account.sync();
      const before = (await account.store.rows('items')).length;
      const picture = bytes(`cover of ${collection}`);
      await account.attachMedia(collection, media, {
        bytes: picture,
        mime: 'image/png',
        width: 1600,
        height: 900,
      });
      expect(await account.store.row('collection_media', media)).toMatchObject({
        collection_id: collection,
        role: 'cover',
        state: 'pending_upload',
        bucket: 'originals',
        bytes: picture.length,
      });
      await account.sync();

      await account.upload();

      expect(await stack.select('collection_media', { id: `eq.${media}` })).toMatchObject([
        { state: 'uploaded', collection_id: collection, width: 1600 },
      ]);
      expect((await account.store.row('collection_media', media))?.state).toBe('uploaded');
      expect(await account.store.uploads()).toEqual([]);
      expect((await account.store.rows('items')).length).toBe(before);
      const sha256 = (await account.store.row('collection_media', media))?.sha256 as string;
      expect(await stack.select('assets', { sha256: `eq.${sha256}` })).toEqual([]);
      install.close();
    },
    TIMEOUT,
  );
});

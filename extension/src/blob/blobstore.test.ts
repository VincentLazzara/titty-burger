// vitest:blobstore (WP-0.6) against the local stack: sha path, 409 handling, expired URL retry,
// resume after a simulated suspension, and nothing marked uploaded without the verify call.
import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BlobStore,
  TUS_CHUNK_SIZE,
  bucketForRole,
  type AssetRef,
  type AssetRole,
  type BlobStoreOptions,
} from './blobstore';
import { MemoryUploadJournal } from './journal';
import { sha256Hex } from './sha256';
import {
  change,
  createUser,
  expiredToken,
  loadStack,
  push,
  rpc,
  serverAsset,
  type Stack,
  type TestUser,
} from './test-stack';

const CHUNK = 128 * 1024;

type Kind = 'create' | 'head' | 'patch' | 'rpc' | 'sign' | 'download';

interface Call {
  kind: Kind;
  /** 1-based count of calls of this kind. */
  n: number;
  url: string;
  bodyBytes: number;
}

/**
 * Fault hook: return a Response to answer without the server, 'lose' to send the request and
 * then fail as if the event page stopped before reading the answer, or throw to fail first.
 */
type Fault = (call: Call) => Response | 'lose' | undefined;

function kindOf(method: string, url: string): Kind {
  if (url.includes('/rest/v1/rpc/')) return 'rpc';
  if (url.includes('/object/sign/')) return method === 'POST' ? 'sign' : 'download';
  if (method === 'HEAD') return 'head';
  if (method === 'PATCH') return 'patch';
  return 'create';
}

function recorder(fault?: Fault) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const kind = kindOf(init?.method ?? 'GET', url);
    const body = init?.body;
    const call: Call = {
      kind,
      n: calls.filter((c) => c.kind === kind).length + 1,
      url,
      bodyBytes: body instanceof Blob ? body.size : typeof body === 'string' ? body.length : 0,
    };
    calls.push(call);
    const action = fault?.(call);
    if (action instanceof Response) return action;
    const res = await fetch(input, init);
    if (action === 'lose') throw new TypeError('suspended after the request was sent');
    return res;
  };
  const of = (kind: Kind) => calls.filter((c) => c.kind === kind);
  return { fetch: fetchImpl, calls, of };
}

let stack: Stack;
let user: TestUser;
let device: string;
const bytesById = new Map<string, Blob>();

beforeAll(async () => {
  stack = loadStack();
  user = await createUser(stack);
  device = randomUUID();
  await rpc(stack, user.accessToken, 'register_device', {
    protocol_version: 1,
    device_id: device,
    platform: 'firefox',
  });
});

/** Pushes an image item and its pending asset row, and keeps the bytes as the local source. */
async function saveAsset(
  data: Uint8Array,
  options: { role?: AssetRole; sha256?: string } = {},
): Promise<AssetRef> {
  const role = options.role ?? 'original';
  const sha256 = options.sha256 ?? (await sha256Hex(data));
  const itemId = randomUUID();
  const asset: AssetRef = {
    id: randomUUID(),
    role,
    sha256,
    bytes: data.length,
    mime: 'image/jpeg',
    bucket: bucketForRole(role),
    storage_path: `${user.id}/${sha256}`,
  };
  await push(stack, user.accessToken, device, [
    change('items', itemId, { type: 'image', captured_by: 'extension' }, device),
    change(
      'assets',
      asset.id,
      {
        item_id: itemId,
        role,
        acquisition: 'page_local',
        mime: asset.mime,
        bytes: asset.bytes,
        sha256,
        bucket: asset.bucket,
        storage_path: asset.storage_path,
        state: 'pending_upload',
        origin_device_id: device,
      },
      device,
    ),
  ]);
  bytesById.set(asset.id, new Blob([data.slice()]));
  return asset;
}

function store(overrides: Partial<BlobStoreOptions> = {}): BlobStore {
  return new BlobStore({
    supabaseUrl: stack.url,
    anonKey: stack.anonKey,
    userId: user.id,
    accessToken: async () => user.accessToken,
    journal: new MemoryUploadJournal(),
    source: { read: async (asset) => bytesById.get(asset.id) ?? null },
    chunkSize: CHUNK,
    ...overrides,
  });
}

async function serverState(id: string) {
  return (await serverAsset(stack, user.accessToken, id))?.state;
}

describe('BlobStore', () => {
  it('uses 6 MiB TUS chunks by default', () => {
    expect(TUS_CHUNK_SIZE).toBe(6 * 1024 * 1024);
  });

  describe('sha path', () => {
    it('stores the bytes at {user_id}/{sha256} and verifies them', async () => {
      const data = randomBytes(300_000);
      const asset = await saveAsset(data);
      const rec = recorder();
      const journal = new MemoryUploadJournal();
      const blobs = store({ fetch: rec.fetch, journal });

      const result = await blobs.upload(asset);

      expect(result).toMatchObject({ status: 'uploaded', asset: { state: 'uploaded' } });
      expect(asset.storage_path).toBe(`${user.id}/${await sha256Hex(data)}`);
      expect(rec.of('patch').map((c) => c.bodyBytes)).toEqual([CHUNK, CHUNK, 300_000 - 2 * CHUNK]);
      expect(await serverState(asset.id)).toBe('uploaded');
      expect(await journal.list()).toEqual([]);
      const back = await blobs.download(asset);
      expect(Buffer.from(await back.arrayBuffer()).equals(data)).toBe(true);
    });

    it('puts thumbnails in the derived bucket', async () => {
      const asset = await saveAsset(randomBytes(2_000), { role: 'thumbnail' });
      expect(asset.bucket).toBe('derived');
      expect(await store().upload(asset)).toMatchObject({ status: 'uploaded' });
    });

    it('sends no bytes when the local bytes do not match the sha256 of the row', async () => {
      const data = randomBytes(5_000);
      const asset = await saveAsset(data, { sha256: await sha256Hex(randomBytes(5_000)) });
      const rec = recorder();

      expect(await store({ fetch: rec.fetch }).upload(asset)).toEqual({
        status: 'bytes_missing',
        reason: 'hash',
      });
      expect(rec.calls.map((c) => c.kind)).toEqual(['rpc']);
      expect(await serverState(asset.id)).toBe('pending_upload');
    });

    it('refuses a row whose path is not {user_id}/{sha256}', async () => {
      const asset = await saveAsset(randomBytes(1_000));
      const rec = recorder();
      const result = await store({ fetch: rec.fetch }).upload({
        ...asset,
        storage_path: `${randomUUID()}/${asset.sha256}`,
      });
      expect(result).toMatchObject({ status: 'rejected', reason: 'invalid' });
      expect(rec.calls).toEqual([]);
    });
  });

  describe('409 handling', () => {
    it('counts "already exists" on create as success and still verifies', async () => {
      const data = randomBytes(200_000);
      const first = await saveAsset(data);
      expect(await store().upload(first)).toMatchObject({ status: 'uploaded' });

      const second = await saveAsset(data);
      const rec = recorder();
      const result = await store({ fetch: rec.fetch }).upload(second);

      expect(result).toMatchObject({ status: 'uploaded', asset: { id: second.id } });
      expect(rec.of('create')).toHaveLength(1);
      expect(rec.of('patch')).toHaveLength(0);
      expect(rec.of('rpc')).toHaveLength(1);
    });

    it('counts "already exists" on the last PATCH as success', async () => {
      const data = randomBytes(50_000);
      const slow = await saveAsset(data);
      const journal = new MemoryUploadJournal();
      const stopped = store({
        journal,
        fetch: recorder((c) => {
          if (c.kind === 'patch') throw new TypeError('suspended');
        }).fetch,
      });
      expect(await stopped.upload(slow)).toMatchObject({ status: 'retry' });
      expect((await journal.get(slow.id))?.uploadUrl).toBeTruthy();

      // Another upload of the same bytes finishes first.
      expect(await store().upload(await saveAsset(data))).toMatchObject({ status: 'uploaded' });

      const rec = recorder();
      const result = await store({ journal, fetch: rec.fetch }).upload(slow);
      expect(result).toMatchObject({ status: 'uploaded' });
      expect(rec.of('patch')).toHaveLength(1);
      expect(await serverState(slow.id)).toBe('uploaded');
    });
  });

  describe('expired URL retry', () => {
    it('signs a download URL again when the cached one has expired', async () => {
      const asset = await saveAsset(randomBytes(10_000));
      expect(await store().upload(asset)).toMatchObject({ status: 'uploaded' });
      const frozen = Date.now();
      const rec = recorder();
      // The clock stands still, so the cache believes the 1 s URL is still valid.
      const blobs = store({ fetch: rec.fetch, signedUrlTtlSeconds: 1, now: () => frozen });

      await blobs.download(asset);
      await blobs.download(asset);
      expect(rec.of('sign')).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 2_100));

      const blob = await blobs.download(asset);
      expect(await sha256Hex(blob)).toBe(asset.sha256);
      expect(rec.of('sign')).toHaveLength(2);
      expect(rec.of('download')).toHaveLength(4);
    });

    it('signs again after the TTL margin without a failed download', async () => {
      const asset = await saveAsset(randomBytes(1_000));
      expect(await store().upload(asset)).toMatchObject({ status: 'uploaded' });
      let now = Date.now();
      const rec = recorder();
      const blobs = store({ fetch: rec.fetch, now: () => now });
      await blobs.signedUrl(asset);
      now += 3_600_000 - 59_000;
      await blobs.signedUrl(asset);
      expect(rec.of('sign')).toHaveLength(2);
    });

    it('starts a new TUS upload when the saved upload URL is gone', async () => {
      const data = randomBytes(150_000);
      const asset = await saveAsset(data);
      const journal = new MemoryUploadJournal();
      await journal.put({
        assetId: asset.id,
        userId: user.id,
        bucket: asset.bucket,
        path: asset.storage_path,
        size: asset.bytes,
        phase: 'uploading',
        uploadUrl: `${stack.url}/storage/v1/upload/resumable/${Buffer.from(
          `originals/${asset.storage_path}/${randomUUID()}`,
        ).toString('base64url')}`,
        offset: CHUNK,
        attempts: 1,
        lastError: 'suspended',
        updatedAt: new Date().toISOString(),
      });
      const rec = recorder();

      const result = await store({ journal, fetch: rec.fetch }).upload(asset);

      expect(result).toMatchObject({ status: 'uploaded' });
      expect(rec.calls.map((c) => c.kind).slice(0, 3)).toEqual(['head', 'create', 'patch']);
    });

    it('gets a new access token when the JWT has expired mid-upload', async () => {
      const asset = await saveAsset(randomBytes(300_000));
      let current = user.accessToken;
      const refreshes: boolean[] = [];
      const rec = recorder((c) => {
        // The token expires after the first chunk.
        if (c.kind === 'patch' && c.n === 1) current = expiredToken(stack, user.id);
        return undefined;
      });
      const blobs = store({
        fetch: rec.fetch,
        accessToken: async (options) => {
          if (options?.refresh) {
            refreshes.push(true);
            current = user.accessToken;
          }
          return current;
        },
      });

      expect(await blobs.upload(asset)).toMatchObject({ status: 'uploaded' });
      expect(refreshes).toEqual([true]);
      expect(rec.of('patch').map((c) => c.bodyBytes)).toEqual([
        CHUNK,
        CHUNK,
        CHUNK,
        300_000 - 2 * CHUNK,
      ]);
    });

    it('pauses with its progress kept when the session cannot be renewed', async () => {
      const asset = await saveAsset(randomBytes(300_000));
      const journal = new MemoryUploadJournal();
      let calls = 0;
      const blobs = store({
        journal,
        accessToken: async (options) => {
          calls += 1;
          if (options?.refresh) return null;
          return calls <= 2 ? user.accessToken : expiredToken(stack, user.id);
        },
      });

      expect(await blobs.upload(asset)).toEqual({ status: 'paused', reason: 'session' });
      expect(await journal.get(asset.id)).toMatchObject({ phase: 'uploading', offset: CHUNK });
      expect(await serverState(asset.id)).toBe('pending_upload');

      expect(await store({ journal }).upload(asset)).toMatchObject({ status: 'uploaded' });
    });

    it('keeps the upload URL when the session expired during a suspension', async () => {
      const size = 300_000;
      const asset = await saveAsset(randomBytes(size));
      const journal = new MemoryUploadJournal();
      const first = recorder((c) => {
        if (c.kind === 'patch' && c.n === 2) throw new TypeError('event page suspended');
      });
      expect(await store({ journal, fetch: first.fetch }).upload(asset)).toMatchObject({
        status: 'retry',
      });
      const saved = await journal.get(asset.id);
      expect(saved).toMatchObject({ phase: 'uploading', offset: CHUNK });

      // The event page starts again with an expired JWT that cannot be renewed.
      const asleep = recorder();
      const blobs = store({
        journal,
        fetch: asleep.fetch,
        accessToken: async (options) => (options?.refresh ? null : expiredToken(stack, user.id)),
      });
      expect(await blobs.upload(asset)).toEqual({ status: 'paused', reason: 'session' });
      expect(asleep.calls.map((c) => c.kind)).toEqual(['head']);
      expect(await journal.get(asset.id)).toMatchObject({
        uploadUrl: saved!.uploadUrl,
        offset: CHUNK,
      });

      const awake = recorder();
      expect(await store({ journal, fetch: awake.fetch }).upload(asset)).toMatchObject({
        status: 'uploaded',
      });
      expect(awake.calls[0].kind).toBe('head');
      expect(awake.of('create')).toHaveLength(0);
      expect(awake.of('patch').reduce((sum, c) => sum + c.bodyBytes, 0)).toBe(size - CHUNK);
    });
  });

  describe('resume after a simulated suspension', () => {
    it('continues from the confirmed offset in a new BlobStore', async () => {
      const size = 700_000;
      const data = randomBytes(size);
      const asset = await saveAsset(data);
      const journal = new MemoryUploadJournal();
      const first = recorder((c) => {
        if (c.kind === 'patch' && c.n === 3) throw new TypeError('event page suspended');
      });

      expect(await store({ journal, fetch: first.fetch }).upload(asset)).toMatchObject({
        status: 'retry',
      });
      const saved = await journal.get(asset.id);
      expect(saved).toMatchObject({ phase: 'uploading', offset: 2 * CHUNK, attempts: 1 });
      expect(await serverState(asset.id)).toBe('pending_upload');

      const second = recorder();
      const result = await store({ journal, fetch: second.fetch }).upload(asset);

      expect(result).toMatchObject({ status: 'uploaded' });
      expect(second.calls[0].kind).toBe('head');
      expect(second.of('create')).toHaveLength(0);
      const resent = second.of('patch').reduce((sum, c) => sum + c.bodyBytes, 0);
      expect(resent).toBe(size - 2 * CHUNK);
      expect(await journal.list()).toEqual([]);
      const back = await store().download(asset);
      expect(await sha256Hex(back)).toBe(asset.sha256);
    });

    it('trusts the server offset when a chunk arrived but its answer was lost', async () => {
      const size = 500_000;
      const asset = await saveAsset(randomBytes(size));
      const journal = new MemoryUploadJournal();
      const first = recorder((c) => (c.kind === 'patch' && c.n === 2 ? 'lose' : undefined));

      expect(await store({ journal, fetch: first.fetch }).upload(asset)).toMatchObject({
        status: 'retry',
      });
      expect((await journal.get(asset.id))?.offset).toBe(CHUNK);

      const second = recorder();
      expect(await store({ journal, fetch: second.fetch }).upload(asset)).toMatchObject({
        status: 'uploaded',
      });
      expect(second.of('patch').reduce((sum, c) => sum + c.bodyBytes, 0)).toBe(size - 2 * CHUNK);
    });

    it('only verifies when the bytes were sent before the suspension', async () => {
      const asset = await saveAsset(randomBytes(100_000));
      const journal = new MemoryUploadJournal();
      const first = recorder((c) => {
        if (c.kind === 'rpc') throw new TypeError('event page suspended');
      });

      expect(await store({ journal, fetch: first.fetch }).upload(asset)).toMatchObject({
        status: 'retry',
      });
      expect(await journal.get(asset.id)).toMatchObject({ phase: 'transferred' });
      expect(await serverState(asset.id)).toBe('pending_upload');

      const second = recorder();
      expect(await store({ journal, fetch: second.fetch }).upload(asset)).toMatchObject({
        status: 'uploaded',
      });
      expect(second.calls.map((c) => c.kind)).toEqual(['rpc']);
    });

    it('lists unfinished uploads of this account only', async () => {
      const journal = new MemoryUploadJournal();
      const asset = await saveAsset(randomBytes(300_000));
      await store({
        journal,
        fetch: recorder((c) => {
          if (c.kind === 'patch') throw new TypeError('suspended');
        }).fetch,
      }).upload(asset);
      await journal.put({ ...(await journal.get(asset.id))!, assetId: 'x', userId: randomUUID() });

      expect((await store({ journal }).pending()).map((e) => e.assetId)).toEqual([asset.id]);
    });
  });

  describe('nothing marked uploaded without the verify call', () => {
    it('does not report a false 409 as uploaded', async () => {
      const asset = await saveAsset(randomBytes(20_000));
      const rec = recorder((c) =>
        c.kind === 'create'
          ? new Response('The resource already exists', { status: 409 })
          : undefined,
      );

      const result = await store({ fetch: rec.fetch }).upload(asset);

      expect(result).toEqual({ status: 'retry', reason: 'object_missing' });
      expect(rec.of('rpc')).toHaveLength(2);
      expect(await serverState(asset.id)).toBe('pending_upload');
      expect(await store().upload(asset)).toMatchObject({ status: 'uploaded' });
    });

    it('waits for the asset row before it reports success', async () => {
      const data = randomBytes(3_000);
      const sha256 = await sha256Hex(data);
      const asset: AssetRef = {
        id: randomUUID(),
        role: 'original',
        sha256,
        bytes: data.length,
        mime: 'image/jpeg',
        bucket: 'originals',
        storage_path: `${user.id}/${sha256}`,
      };
      bytesById.set(asset.id, new Blob([data]));
      const journal = new MemoryUploadJournal();

      const result = await store({ journal }).upload(asset);

      expect(result).toMatchObject({ status: 'rejected', reason: 'forbidden_reference' });
      expect(await journal.get(asset.id)).toMatchObject({ phase: 'transferred' });
    });

    it.each([
      ['size_mismatch', { status: 'size_mismatch', expected_bytes: 10, actual_bytes: 9 }],
      ['target_deleted', { status: 'target_deleted', deleted_at: 'x', purged_at: 'y' }],
      ['account_deleted', { status: 'account_deleted' }],
    ])('reports %s as rejected and drops the upload', async (reason, answer) => {
      const asset = await saveAsset(randomBytes(4_000));
      const journal = new MemoryUploadJournal();
      const rec = recorder((c) =>
        c.kind === 'rpc'
          ? Response.json({ ...answer, upgrade_required: false, server_time: 'now' })
          : undefined,
      );

      const result = await store({ journal, fetch: rec.fetch }).upload(asset);

      expect(result).toMatchObject({ status: 'rejected', reason });
      expect(await journal.list()).toEqual([]);
      expect(await serverState(asset.id)).toBe('pending_upload');
    });

    it('keeps the upload when the server needs a newer protocol', async () => {
      const asset = await saveAsset(randomBytes(4_000));
      const journal = new MemoryUploadJournal();
      const rec = recorder((c) =>
        c.kind === 'rpc'
          ? Response.json({ upgrade_required: true, min_protocol_version: 2, server_time: 'now' })
          : undefined,
      );

      expect(await store({ journal, fetch: rec.fetch }).upload(asset)).toMatchObject({
        status: 'rejected',
        reason: 'upgrade_required',
      });
      expect(await journal.get(asset.id)).toMatchObject({ phase: 'transferred' });
    });

    it('reports lost local bytes so the caller can mark the asset failed', async () => {
      const asset = await saveAsset(randomBytes(4_000));
      bytesById.delete(asset.id);
      expect(await store().upload(asset)).toEqual({ status: 'bytes_missing', reason: 'missing' });
      expect(await serverState(asset.id)).toBe('pending_upload');
    });

    it('verifies instead of reporting lost bytes when the server has the object', async () => {
      const data = randomBytes(6_000);
      expect(await store().upload(await saveAsset(data))).toMatchObject({ status: 'uploaded' });
      const second = await saveAsset(data);
      bytesById.delete(second.id);
      const journal = new MemoryUploadJournal();

      expect(await store({ journal }).upload(second)).toMatchObject({
        status: 'uploaded',
        asset: { id: second.id, state: 'uploaded' },
      });
      expect(await journal.list()).toEqual([]);
    });

    it('keeps the lost-bytes upload for later when the verify call fails', async () => {
      const asset = await saveAsset(randomBytes(4_000));
      bytesById.delete(asset.id);
      const journal = new MemoryUploadJournal();
      const rec = recorder((c) => {
        if (c.kind === 'rpc') throw new TypeError('offline');
      });

      expect(await store({ journal, fetch: rec.fetch }).upload(asset)).toMatchObject({
        status: 'retry',
      });
      expect(await journal.get(asset.id)).toMatchObject({ phase: 'uploading' });
    });
  });

  describe('beforeChunk hook (WP-10.11)', () => {
    it('is called before the only PATCH of a blob under the production chunk size', async () => {
      const asset = await saveAsset(randomBytes(300_000));
      const order: string[] = [];
      const rec = recorder((call) => {
        if (call.kind === 'patch') order.push('patch');
        return undefined;
      });
      const blobs = store({ fetch: rec.fetch, chunkSize: TUS_CHUNK_SIZE });

      const result = await blobs.upload(asset, { beforeChunk: () => void order.push('hook') });

      expect(result).toMatchObject({ status: 'uploaded' });
      expect(order).toEqual(['hook', 'patch']);
    });

    it('is called before every chunk and is not awaited', async () => {
      const asset = await saveAsset(randomBytes(300_000));
      const order: string[] = [];
      const rec = recorder((call) => {
        if (call.kind === 'patch') order.push('patch');
        return undefined;
      });
      const blobs = store({ fetch: rec.fetch });
      let release!: () => void;
      const never = new Promise<void>((r) => (release = r));

      const result = await blobs.upload(asset, {
        beforeChunk: () => {
          order.push('hook');
          // Work the caller starts runs next to the PATCH; the upload never waits for it.
          void never.then(() => order.push('late'));
        },
      });
      release();

      expect(result).toMatchObject({ status: 'uploaded' });
      expect(order).toEqual(['hook', 'patch', 'hook', 'patch', 'hook', 'patch']);
    });

    it('never stops the upload when it throws', async () => {
      const asset = await saveAsset(randomBytes(2_000));
      const blobs = store();
      const result = await blobs.upload(asset, {
        beforeChunk: () => {
          throw new Error('caller failed');
        },
      });
      expect(result).toMatchObject({ status: 'uploaded' });
    });
  });

  it('joins concurrent uploads of one asset', async () => {
    const asset = await saveAsset(randomBytes(200_000));
    const rec = recorder();
    const blobs = store({ fetch: rec.fetch });
    const [a, b] = await Promise.all([blobs.upload(asset), blobs.upload(asset)]);
    expect(a).toEqual(b);
    expect(rec.of('create')).toHaveLength(1);
  });

  // WP-10.35 (ADR-0018 §7): a page cover is a collection_media row, which no assets row names.
  describe('media', () => {
    async function saveMedia(data: Uint8Array): Promise<AssetRef> {
      const sha256 = await sha256Hex(data);
      const collectionId = randomUUID();
      const media: AssetRef = {
        id: randomUUID(),
        kind: 'media',
        role: 'cover',
        sha256,
        bytes: data.length,
        mime: 'image/png',
        bucket: 'originals',
        storage_path: `${user.id}/${sha256}`,
      };
      await push(stack, user.accessToken, device, [
        change('collections', collectionId, { name: 'Apartment', sort_key: 'V' }, device),
        change(
          'collection_media',
          media.id,
          {
            collection_id: collectionId,
            role: 'cover',
            mime: media.mime,
            bytes: media.bytes,
            sha256,
            bucket: 'originals',
            storage_path: media.storage_path,
            state: 'pending_upload',
          },
          device,
        ),
      ]);
      bytesById.set(media.id, new Blob([data.slice()]));
      return media;
    }

    it('uploads a blob no assets row names and verifies it with media_mark_uploaded', async () => {
      const media = await saveMedia(randomBytes(3_000));
      const rec = recorder();
      const result = await store({ fetch: rec.fetch }).upload(media);
      expect(result).toMatchObject({
        status: 'uploaded',
        asset: { id: media.id, state: 'uploaded' },
      });
      expect(rec.of('rpc').map((c) => c.url.split('/').pop())).toEqual(['media_mark_uploaded']);
      const res = await fetch(
        `${stack.url}/rest/v1/collection_media?id=eq.${media.id}&select=state`,
        {
          headers: { apikey: stack.anonKey, authorization: `Bearer ${user.accessToken}` },
        },
      );
      expect(await res.json()).toEqual([{ state: 'uploaded' }]);
    });

    it('refuses a media path outside originals', async () => {
      const media = await saveMedia(randomBytes(1_000));
      const result = await store().upload({ ...media, bucket: 'derived' });
      expect(result).toMatchObject({ status: 'rejected', reason: 'invalid' });
    });
  });
});

// vitest:preview_queue (WP-10.12, LIB-15; ADR-0013 §2): the web library's preview queue. Two
// lookups at a time, newest first, only while this tab holds the lock and is online; refused
// domains (tools/fixtures/fetch-policy-cases.json and fetch-url's deny list) are never asked;
// preview_checked_at is written after a success or a permanent failure only; the asset rows have
// the extension's shape; "Refresh preview" clears the check and runs the item now.
import { readFileSync } from 'node:fs';
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { beforeEach, describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '../test/account';
import { readFixture } from '../test/fixtures';
import {
  DENIED_DOMAINS,
  FACTS_RECHECK_BEFORE,
  factFields,
  factWrites,
  isDeniedHost,
  PREVIEW_CONCURRENCY,
  previewNote,
  PreviewQueue,
  type PreviewQueueDeps,
} from './previews';

const USER = '0192f000-0000-7000-8000-00000000a11c';
const SHA_P = 'a'.repeat(64);
const SHA_I = 'b'.repeat(64);
const ENDPOINT = 'http://127.0.0.1:54321/functions/v1/link-preview';

interface Call {
  url: string;
  token: string | null;
  respond(status: number, body?: unknown, headers?: Record<string, string>): void;
  fail(error?: unknown): void;
}

/** A fetch whose replies the test gives, one call at a time. */
function fakeFetch() {
  const calls: Call[] = [];
  let auto: ((url: string) => { status: number; body?: unknown }) | null = null;
  const fetch: typeof globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe(ENDPOINT);
    expect(init?.method).toBe('POST');
    const url = (JSON.parse(String(init?.body)) as { url: string }).url;
    const headers = new Headers(init?.headers);
    return new Promise<Response>((resolve, reject) => {
      const call: Call = {
        url,
        token: headers.get('authorization'),
        respond: (status, body = {}, h = {}) =>
          resolve(
            new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json', ...h },
            }),
          ),
        fail: (error = new TypeError('NetworkError when attempting to fetch resource.')) =>
          reject(error),
      };
      calls.push(call);
      if (auto) {
        const r = auto(url);
        call.respond(r.status, r.body);
      }
    });
  }) as typeof globalThis.fetch;
  return {
    fetch,
    calls,
    /** Every later call answers at once with this reply. */
    answer(fn: (url: string) => { status: number; body?: unknown }) {
      auto = fn;
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 20) {
  for (let i = 0; i < n; i++) await tick();
}
/** Waits for a condition that IndexedDB work leads to, however busy the machine is. */
async function until(done: () => boolean, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function reply(url: string, extra: Record<string, unknown> = {}) {
  const host = new URL(url).hostname;
  return {
    title: `Title of ${host}`,
    description: `What ${host} is about.`,
    siteName: `Site ${host}`,
    themeColor: '#1a2b3c',
    canonical: url,
    preview: {
      role: 'preview',
      acquisition: 'server_fetch',
      bucket: 'derived',
      storage_path: `${USER}/${SHA_P}`,
      sha256: SHA_P,
      bytes: 48_000,
      mime: 'image/jpeg',
      width: 1200,
      height: 630,
      source_image_url: `https://${host}/og.jpg`,
      final_url: `https://cdn.${host}/og.jpg`,
    },
    icon: {
      role: 'icon',
      acquisition: 'server_fetch',
      bucket: 'derived',
      storage_path: `${USER}/${SHA_I}`,
      sha256: SHA_I,
      bytes: 2_100,
      mime: 'image/png',
      width: 180,
      height: 180,
      source_image_url: `https://${host}/apple-touch-icon.png`,
      final_url: `https://${host}/apple-touch-icon.png`,
    },
    ...extra,
  };
}

let account: Account;
let net: ReturnType<typeof fakeFetch>;
let now: number;
let active: boolean;
let online: boolean;
let timers: { at: number; fn: () => void }[];
let refreshes: number;

function queue(over: Partial<PreviewQueueDeps> = {}) {
  return new PreviewQueue({
    account,
    endpoint: ENDPOINT,
    fetch: net.fetch,
    token: async (refresh) => {
      if (refresh) refreshes++;
      return refresh ? 'fresh-token' : 'token';
    },
    online: () => online,
    active: () => active,
    now: () => now,
    schedule: (fn, ms) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return () => (timers = timers.filter((x) => x !== t));
    },
    ...over,
  });
}

/** Moves the clock and runs the timers that came due. */
function advance(ms: number) {
  now += ms;
  const due = timers.filter((t) => t.at <= now);
  timers = timers.filter((t) => t.at > now);
  for (const t of due) t.fn();
}

let n = 0;
function itemRow(fields: Record<string, unknown> = {}): Row {
  n++;
  const created = new Date(Date.UTC(2026, 9, 1) + n * 60_000).toISOString();
  return {
    user_id: USER,
    type: 'bookmark',
    title: null,
    source_url: `https://site${n}.example.com/page`,
    source_domain: `site${n}.example.com`,
    created_at: created,
    updated_at: created,
    deleted_at: null,
    cover_asset_id: null,
    preview_checked_at: null,
    source_description: null,
    source_site_name: null,
    source_theme_color: null,
    ...fields,
    id: `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  };
}

async function items(...rows: Row[]): Promise<Row[]> {
  await seed(
    account,
    rows.map((row) => ({ entity: 'items', row })),
  );
  return rows;
}

const row = (id: string) => account.store.row('items', id) as Promise<Row>;
const assets = (id: string) => account.store.rowsOfItem('assets', id);

beforeEach(async () => {
  account = (await offlineAccount(USER)).account;
  net = fakeFetch();
  now = Date.UTC(2026, 10, 7, 12);
  active = true;
  online = true;
  timers = [];
  refreshes = 0;
});

describe('which items', () => {
  it('asks two at a time, newest first', async () => {
    const list = await items(itemRow({}), itemRow({}), itemRow({}), itemRow({}), itemRow({}));
    const q = queue();
    q.start();
    await until(() => net.calls.length >= 2);
    await settle();
    expect(PREVIEW_CONCURRENCY).toBe(2);
    expect(net.calls.map((c) => c.url)).toEqual([list[4].source_url, list[3].source_url]);
    expect(net.calls[0].token).toBe('Bearer token');
    net.calls[1].respond(200, reply(String(list[3].source_url)));
    await until(() => net.calls.length >= 3);
    await settle();
    expect(net.calls.map((c) => c.url)).toEqual([
      list[4].source_url,
      list[3].source_url,
      list[2].source_url,
    ]);
    net.answer((url) => ({ status: 200, body: reply(url) }));
    net.calls[0].respond(200, reply(String(list[4].source_url)));
    net.calls[2].respond(200, reply(String(list[2].source_url)));
    await q.idle();
    expect(net.calls.map((c) => c.url)).toEqual([4, 3, 2, 1, 0].map((i) => list[i].source_url));
    expect(q.peak).toBe(2);
    q.stop();
  });

  it('asks product and auction pages too; skips other types, trashed and checked items, and odd addresses', async () => {
    const ok = itemRow({ type: 'article' });
    // WP-10.39: link-preview reads their page metadata (never a price, a bid or an end time).
    const listings = [
      itemRow({ source_url: 'https://www.hibid.com/lot/1' }),
      itemRow({ source_url: 'https://www.amazon.co.uk/dp/B000' }),
      itemRow({ source_url: 'https://bid.wattsara.com/ui/auctions/1/2' }),
      itemRow({ source_url: 'https://a.co/d/abc' }),
    ];
    const skipped = [
      itemRow({ source_url: 'http://localhost:5174/' }),
      itemRow({ source_url: 'http://192.168.1.9/admin' }),
      itemRow({ source_url: 'ftp://files.example.com/a' }),
      itemRow({ source_url: null }),
      itemRow({ type: 'image' }),
      itemRow({ type: 'note' }),
      itemRow({ type: 'product' }),
      itemRow({ deleted_at: '2026-11-01T00:00:00Z' }),
      itemRow({ preview_checked_at: '2026-11-01T00:00:00Z', source_site_name: 'Known' }),
      itemRow({ preview_checked_at: '2026-11-09T00:00:00Z' }),
    ];
    await items(ok, ...listings, ...skipped);
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls.map((c) => c.url).sort()).toEqual(
      [ok, ...listings].map((r) => String(r.source_url)).sort(),
    );
    for (const s of skipped.slice(0, 3)) {
      // Refused here, but not checked: the Firefox extension can still read them on the device.
      expect((await row(s.id)).preview_checked_at).toBeNull();
    }
    q.stop();
  });

  it('runs only while this tab holds the lock and is online', async () => {
    const [a] = await items(itemRow({}));
    net.answer((url) => ({ status: 200, body: reply(url) }));
    active = false;
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(0);
    active = true;
    online = false;
    q.kick();
    await q.idle();
    expect(net.calls).toHaveLength(0);
    online = true;
    q.kick();
    await q.idle();
    expect(net.calls.map((c) => c.url)).toEqual([a.source_url]);
    q.stop();
  });

  it('writes nothing when the tab loses the lock during a lookup', async () => {
    const [a] = await items(itemRow({}));
    const q = queue();
    q.start();
    await until(() => net.calls.length >= 1);
    expect(net.calls).toHaveLength(1);
    q.stop();
    net.calls[0].respond(200, reply(String(a.source_url)));
    await q.idle();
    expect((await row(a.id)).preview_checked_at).toBeNull();
    expect(await assets(a.id)).toHaveLength(0);
    expect(await account.store.outbox()).toHaveLength(0);
  });
});

describe('what a success writes', () => {
  it('asset rows as the extension writes them, the fields and the cover', async () => {
    const [a] = await items(itemRow({}));
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue();
    q.start();
    await q.idle();
    const rows = await assets(a.id);
    expect(rows).toHaveLength(2);
    const preview = rows.find((r) => r.role === 'preview')!;
    const icon = rows.find((r) => r.role === 'icon')!;
    // extension/src/background/link_preview.ts assetRow: the same keys and values.
    const shape = (r: Row) => {
      const out = { ...r };
      for (const k of [
        'id',
        'user_id',
        'created_at',
        'updated_at',
        'deleted_at',
        'field_versions',
      ]) {
        delete out[k];
      }
      return out;
    };
    expect(shape(preview)).toEqual({
      item_id: a.id,
      role: 'preview',
      acquisition: 'server_fetch',
      source_image_url: `https://${new URL(String(a.source_url)).hostname}/og.jpg`,
      mime: 'image/jpeg',
      width: 1200,
      height: 630,
      bytes: 48_000,
      sha256: SHA_P,
      bucket: 'derived',
      storage_path: `${USER}/${SHA_P}`,
      state: 'pending_upload',
      origin_device_id: account.deviceId,
    });
    expect(shape(icon)).toMatchObject({
      role: 'icon',
      acquisition: 'server_fetch',
      bucket: 'derived',
      storage_path: `${USER}/${SHA_I}`,
      state: 'pending_upload',
      mime: 'image/png',
    });
    // uuid7 ids, and queued for upload: the engine verifies the stored object and marks it
    // uploaded (the web never holds the bytes).
    expect(preview.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    const uploads = (await account.store.uploads()).map((u) => u.assetId);
    expect(uploads.sort()).toEqual([preview.id, icon.id].sort());
    expect(await account.store.getBytes(preview.id as string)).toBeNull();

    const item = await row(a.id);
    const host = new URL(String(a.source_url)).hostname;
    expect(item).toMatchObject({
      title: `Title of ${host}`,
      source_description: `What ${host} is about.`,
      source_site_name: `Site ${host}`,
      source_theme_color: '#1a2b3c',
      cover_asset_id: preview.id,
      preview_checked_at: new Date(now).toISOString(),
    });
    // The asset rows go out before the item update that names the cover (02 §1).
    const outbox = await account.store.outbox();
    const order = outbox.map((op) => op.entity);
    expect(order.indexOf('assets')).toBeLessThan(order.lastIndexOf('items'));
    q.stop();
  });

  it('never replaces what the item has: the title, its fields, its cover, its images', async () => {
    const cover = {
      id: '0192f000-0000-7000-8000-0000000c0fe4',
      user_id: USER,
      role: 'screenshot',
      state: 'uploaded',
      deleted_at: null,
      mime: 'image/jpeg',
    };
    const icon = { ...cover, id: '0192f000-0000-7000-8000-00000001c0e4', role: 'icon' };
    const [a] = await items(
      itemRow({
        title: 'My name for it',
        source_site_name: 'Set at save',
        cover_asset_id: cover.id,
      }),
    );
    await seed(account, [
      { entity: 'assets', row: { ...cover, item_id: a.id } },
      { entity: 'assets', row: { ...icon, item_id: a.id } },
    ]);
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue();
    q.start();
    await q.idle();
    const item = await row(a.id);
    expect(item.title).toBe('My name for it');
    expect(item.source_site_name).toBe('Set at save');
    expect(item.source_description).toMatch(/is about/);
    expect(item.cover_asset_id).toBe(cover.id);
    const roles = (await assets(a.id)).map((r) => r.role).sort();
    // The preview image is added; the icon it already had is kept, not doubled.
    expect(roles).toEqual(['icon', 'preview', 'screenshot']);
    q.stop();
  });

  it('a failed preview cover (its object was lost) is replaced by the new preview', async () => {
    // Phase 8: a lost preview is marked failed and looked up again; an older client may have
    // left it as the cover. The new preview becomes the cover, as extension writeAsset does.
    const lost = {
      id: '0192f000-0000-7000-8000-0000000f0a11',
      user_id: USER,
      role: 'preview',
      state: 'failed',
      deleted_at: null,
      mime: 'image/jpeg',
    };
    const [a] = await items(itemRow({ cover_asset_id: lost.id }));
    await seed(account, [{ entity: 'assets', row: { ...lost, item_id: a.id } }]);
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue();
    q.start();
    await q.idle();
    const fresh = (await assets(a.id)).find((r) => r.role === 'preview' && r.id !== lost.id);
    expect(fresh).toBeDefined();
    expect((await row(a.id)).cover_asset_id).toBe(fresh!.id);
    q.stop();
  });

  it('refuses an asset that is not in the caller’s derived prefix or not an image', async () => {
    const [a] = await items(itemRow({}));
    net.answer((url) => {
      const r = reply(url);
      return {
        status: 200,
        body: {
          ...r,
          themeColor: 'red',
          preview: { ...r.preview, storage_path: `someone-else/${SHA_P}` },
          icon: { ...r.icon, mime: 'text/html' },
        },
      };
    });
    const q = queue();
    q.start();
    await q.idle();
    expect(await assets(a.id)).toHaveLength(0);
    const item = await row(a.id);
    expect(item.source_theme_color).toBeNull();
    expect(item.cover_asset_id).toBeNull();
    expect(item.preview_checked_at).not.toBeNull();
    q.stop();
  });
});

describe('failures', () => {
  it.each([400, 403, 413, 422])('a permanent failure (%i) checks the item', async (status) => {
    const [a] = await items(itemRow({}));
    net.answer(() => ({ status, body: { error: 'denied_host' } }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(1);
    expect((await row(a.id)).preview_checked_at).toBe(new Date(now).toISOString());
    expect(q.state(a.id)).toMatchObject({ kind: 'failed', permanent: true });
    q.stop();
  });

  it.each([404, 408, 429, 500, 502, 503, 504, 0])(
    'a passing failure (%i) backs off and does not check the item',
    async (status) => {
      const [a] = await items(itemRow({}));
      net.answer(() => ({ status: status || 500, body: { error: 'x' } }));
      if (status === 0) {
        net.answer(() => {
          throw new TypeError('NetworkError');
        });
      }
      const q = queue();
      q.start();
      await q.idle();
      expect(net.calls).toHaveLength(1);
      expect((await row(a.id)).preview_checked_at).toBeNull();
      expect(q.state(a.id)).toMatchObject({ kind: 'failed', permanent: false });
      // Not asked again at once.
      q.kick();
      await q.idle();
      expect(net.calls).toHaveLength(1);
      // Asked again after the backoff, and checked once it works.
      net.answer((url) => ({ status: 200, body: reply(url) }));
      advance(60 * 60_000);
      await q.idle();
      expect(net.calls).toHaveLength(2);
      expect((await row(a.id)).preview_checked_at).not.toBeNull();
      q.stop();
    },
  );

  it('a dead link does not hold up the others', async () => {
    const [older, newer] = await items(itemRow({}), itemRow({}));
    net.answer((url) =>
      url === newer.source_url
        ? { status: 502, body: { error: 'upstream_status' } }
        : { status: 200, body: reply(url) },
    );
    const q = queue();
    q.start();
    await q.idle();
    expect((await row(older.id)).preview_checked_at).not.toBeNull();
    expect((await row(newer.id)).preview_checked_at).toBeNull();
    q.stop();
  });

  it('a 401 asks once more with a refreshed token, and does not check the item', async () => {
    const [a] = await items(itemRow({}));
    net.answer(() => ({ status: 401, body: { error: 'unauthorized' } }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls.map((c) => c.token)).toEqual(['Bearer token', 'Bearer fresh-token']);
    expect(refreshes).toBe(1);
    expect((await row(a.id)).preview_checked_at).toBeNull();
    q.stop();
  });

  it('a local write that throws backs off, leaves no spinner and rejects nothing', async () => {
    const [a] = await items(itemRow({}));
    let broken = true;
    const flaky = {
      userId: account.userId,
      deviceId: account.deviceId,
      store: account.store,
      write: (async (...args: Parameters<Account['write']>) => {
        if (broken) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return account.write(...args);
      }) as Account['write'],
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      net.answer((url) => ({ status: 200, body: reply(url) }));
      const q = queue({ account: flaky });
      q.start();
      await q.idle();
      await settle();
      // One call, not a loop that asks again at once.
      expect(net.calls).toHaveLength(1);
      expect(q.state(a.id)).toMatchObject({ kind: 'failed', permanent: false });
      expect((await row(a.id)).preview_checked_at).toBeNull();
      q.kick();
      await q.idle();
      expect(net.calls).toHaveLength(1);
      // "Refresh preview" says it failed instead of rejecting.
      expect(await q.refresh(a.id)).toBe('failed');
      expect(q.state(a.id)).toMatchObject({ kind: 'failed', permanent: false });
      // The write works again: asked after the backoff, and checked.
      broken = false;
      advance(60 * 60_000);
      await q.idle();
      expect((await row(a.id)).preview_checked_at).not.toBeNull();
      expect(q.state(a.id)).toMatchObject({ kind: 'done' });
      await settle();
      expect(unhandled).toEqual([]);
      q.stop();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('an item trashed during its lookup keeps no spinner once restored', async () => {
    const [a] = await items(itemRow({}));
    const q = queue();
    q.start();
    await until(() => net.calls.length >= 1);
    expect(q.state(a.id)).toEqual({ kind: 'running' });
    await account.write('items', a.id, { deleted_at: '2026-11-07T12:00:00Z' });
    net.calls[0].respond(200, reply(String(a.source_url)));
    await q.idle();
    expect(q.state(a.id)).toBeUndefined();
    await account.write('items', a.id, { deleted_at: null });
    const item = await row(a.id);
    expect(previewNote(item, [], q.state(a.id))).toBeNull();
    q.stop();
  });

  it('never looks up one item twice at once when a refresh meets a pass', async () => {
    const [a] = await items(itemRow({}));
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let scanned = false;
    const store = Object.create(account.store) as Account['store'];
    store.latest = (async (...args: Parameters<Account['store']['latest']>) => {
      const found = await account.store.latest(...args);
      scanned = true;
      await hold;
      return found;
    }) as Account['store']['latest'];
    const q = queue({
      account: {
        userId: account.userId,
        deviceId: account.deviceId,
        store,
        write: account.write.bind(account),
      },
    });
    q.start();
    await until(() => scanned);
    // The pass found the item; a refresh starts it before the pass launches.
    const done = q.refresh(a.id);
    await until(() => net.calls.length >= 1);
    release();
    await settle();
    expect(net.calls.map((c) => c.url)).toEqual([a.source_url]);
    expect(q.peak).toBe(1);
    net.calls[0].respond(200, reply(String(a.source_url)));
    expect(await done).toBe('updated');
    await q.idle();
    expect(net.calls).toHaveLength(1);
    q.stop();
  });

  it('no session: nothing is asked', async () => {
    await items(itemRow({}));
    const q = queue({ token: async () => null });
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(0);
    q.stop();
  });
});

describe('backfill (WP-10.37)', () => {
  it('asks once more for an item checked before link-preview was deployed that found nothing', async () => {
    // The extension's "Save link for later" took the gateway's 404 (no function yet) as final.
    const [stale, known, covered, later] = await items(
      itemRow({ preview_checked_at: '2026-11-02T10:00:00Z' }),
      itemRow({ preview_checked_at: '2026-11-02T10:00:00Z', source_description: 'Has words' }),
      itemRow({ preview_checked_at: '2026-11-02T10:00:00Z', cover_asset_id: 'x' }),
      itemRow({ preview_checked_at: '2026-11-09T10:00:00Z' }),
    );
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls.map((c) => c.url)).toEqual([stale.source_url]);
    expect((await row(stale.id)).preview_checked_at).toBe(new Date(now).toISOString());
    expect((await assets(stale.id)).map((a) => a.role).sort()).toEqual(['icon', 'preview']);
    for (const r of [known, covered, later]) expect(await assets(r.id)).toHaveLength(0);
    q.stop();
  });

  it('asks a re-checked item only once in a tab, even when its new check is still old', async () => {
    const [a] = await items(itemRow({ preview_checked_at: '2026-11-02T10:00:00Z' }));
    // A clock behind the deploy writes a check that still looks stale.
    now = Date.UTC(2026, 10, 1);
    net.answer(() => ({ status: 200, body: { title: null, preview: null, icon: null } }));
    const q = queue();
    q.start();
    await q.idle();
    q.kick();
    await q.idle();
    expect(net.calls).toHaveLength(1);
    expect((await row(a.id)).preview_checked_at).toBe(new Date(now).toISOString());
    q.stop();
  });

  it('never asks one site twice at the same time', async () => {
    const same = (path: string) =>
      itemRow({
        source_url: `https://news.example.org/${path}`,
        source_domain: 'news.example.org',
      });
    const list = await items(itemRow({}), same('a'), same('b'), same('c'));
    const q = queue();
    q.start();
    await until(() => net.calls.length >= 2);
    await settle();
    // The newest of the one site, then another site: not two of news.example.org.
    expect(net.calls.map((c) => c.url)).toEqual([list[3].source_url, list[0].source_url]);
    net.answer((url) => ({ status: 200, body: reply(url) }));
    net.calls[0].respond(200, reply(String(list[3].source_url)));
    net.calls[1].respond(200, reply(String(list[0].source_url)));
    await q.idle();
    expect(net.calls).toHaveLength(4);
    expect(q.peak).toBe(2);
    q.stop();
  });

  it('asks at most `perHour` sites an hour, then waits for the hour to pass', async () => {
    await items(itemRow({}), itemRow({}), itemRow({}), itemRow({}));
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue({ perHour: 3 });
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(3);
    advance(30 * 60_000);
    await q.idle();
    expect(net.calls).toHaveLength(3);
    advance(31 * 60_000);
    await q.idle();
    expect(net.calls).toHaveLength(4);
    q.stop();
  });
});

describe('no repeat lookups (WP-10.39)', () => {
  const asset = (item: Row, role: string, fields: Partial<Row> = {}) => ({
    entity: 'assets',
    row: {
      id: `0192f000-0000-7000-9000-${String(++n).padStart(12, '0')}`,
      user_id: USER,
      item_id: item.id,
      role,
      state: 'uploaded',
      deleted_at: null,
      mime: 'image/png',
      ...fields,
    } as Row,
  });

  it('asks nothing for an item that has a picture, an icon and a description, and checks it', async () => {
    const [full, partial] = await items(
      itemRow({ source_description: 'Words', cover_asset_id: 'cover' }),
      itemRow({ source_description: 'Words' }),
    );
    await seed(account, [asset(full, 'icon'), asset(partial, 'icon')]);
    net.answer((url) => ({ status: 200, body: reply(url) }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls.map((c) => c.url)).toEqual([partial.source_url]);
    expect((await row(full.id)).preview_checked_at).toBe(new Date(now).toISOString());
    expect(await assets(full.id)).toHaveLength(1);
    q.stop();
  });

  it('sends the item id, so the server fetches only what the item lacks', async () => {
    const [a] = await items(itemRow({}));
    const bodies: unknown[] = [];
    const q = queue({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(reply(String(a.source_url))), { status: 200 });
      }) as typeof fetch,
    });
    q.start();
    await q.idle();
    expect(bodies).toEqual([{ url: a.source_url, item_id: a.id }]);
    // "Refresh preview" asks for everything again: no id.
    bodies.length = 0;
    await q.refresh(a.id);
    expect(bodies).toEqual([{ url: a.source_url }]);
    q.stop();
  });

  it('looks one page up once for several items saved from it', async () => {
    const url = 'https://same.example.org/page#top';
    const [older, newer] = await items(
      itemRow({ source_url: url }),
      itemRow({ source_url: 'https://SAME.example.org/page' }),
    );
    net.answer((u) => ({ status: 200, body: reply(u) }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(1);
    for (const r of [older, newer]) {
      expect((await row(r.id)).source_site_name).toBe('Site same.example.org');
      expect((await assets(r.id)).map((x) => x.sha256).sort()).toEqual([SHA_P, SHA_I]);
    }
    q.stop();
  });

  it('takes a checked item’s preview for another item of the same page, in a new session', async () => {
    const url = 'https://kept.example.org/a';
    const [done, fresh] = await items(
      itemRow({
        source_url: url,
        preview_checked_at: '2026-11-07T00:00:00Z',
        source_site_name: 'Kept',
        source_description: 'Kept words',
        source_theme_color: '#112233',
      }),
      itemRow({ source_url: url }),
    );
    await seed(account, [
      asset(done, 'preview', {
        acquisition: 'server_fetch',
        bucket: 'derived',
        storage_path: `${USER}/${SHA_P}`,
        sha256: SHA_P,
        bytes: 48_000,
        width: 1200,
        height: 630,
      }),
      asset(done, 'icon', {
        acquisition: 'server_fetch',
        bucket: 'derived',
        storage_path: `${USER}/${SHA_I}`,
        sha256: SHA_I,
        bytes: 2_100,
      }),
    ]);
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(0);
    const r = await row(fresh.id);
    expect(r).toMatchObject({ source_site_name: 'Kept', source_description: 'Kept words' });
    expect(r.preview_checked_at).not.toBeNull();
    expect((await assets(fresh.id)).map((x) => x.role).sort()).toEqual(['icon', 'preview']);
    q.stop();
  });

  it('asks once more for an Amazon or auction link the server refused before', async () => {
    // Checked with nothing when link-preview refused listing sites (403 denied_host).
    const [shop, plain] = await items(
      itemRow({
        source_url: 'https://www.amazon.com/dp/B0X',
        preview_checked_at: '2026-11-08T20:00:00Z',
      }),
      itemRow({ preview_checked_at: '2026-11-08T20:00:00Z' }),
    );
    net.answer((u) => ({ status: 200, body: reply(u) }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls.map((c) => c.url)).toEqual([shop.source_url]);
    expect(await assets(plain.id)).toHaveLength(0);
    q.stop();
  });
});

describe('Refresh preview', () => {
  it('clears the check and runs the item now, replacing its fields but never the title', async () => {
    const [a] = await items(
      itemRow({
        title: 'Kept',
        preview_checked_at: '2026-10-01T00:00:00Z',
        source_description: 'Old words',
      }),
    );
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(0);
    const done = q.refresh(a.id);
    await until(() => net.calls.length >= 1);
    expect(q.state(a.id)).toEqual({ kind: 'running' });
    expect((await row(a.id)).preview_checked_at).toBeNull();
    net.calls[0].respond(200, reply(String(a.source_url)));
    expect(await done).toBe('updated');
    const item = await row(a.id);
    expect(item.title).toBe('Kept');
    expect(item.source_description).toMatch(/is about/);
    expect(item.preview_checked_at).not.toBeNull();
    // Again: nothing new.
    net.answer((url) => ({ status: 200, body: reply(url) }));
    expect(await q.refresh(a.id)).toBe('unchanged');
    q.stop();
  });

  it('says what happened when it cannot', async () => {
    const [refused, broken, flaky] = await items(
      itemRow({ source_url: 'http://192.168.1.9/admin' }),
      itemRow({}),
      itemRow({}),
    );
    const q = queue();
    expect(await q.refresh(refused.id)).toBe('refused');
    net.answer((url) =>
      url === broken.source_url
        ? { status: 422, body: { error: 'dns_failed' } }
        : { status: 503, body: { error: 'x' } },
    );
    expect(await q.refresh(broken.id)).toBe('none');
    expect((await row(broken.id)).preview_checked_at).not.toBeNull();
    expect(await q.refresh(flaky.id)).toBe('failed');
    expect((await row(flaky.id)).preview_checked_at).toBeNull();
    online = false;
    expect(await q.refresh(flaky.id)).toBe('offline');
  });
});

describe('the overlay’s status line', () => {
  const asset = (role: string) => ({ id: role, role, state: 'uploaded', deleted_at: null });
  it('says nothing for an item with its preview, or one not yet checked', () => {
    const item = itemRow({ preview_checked_at: '2026-11-01T00:00:00Z' });
    expect(previewNote(item, [asset('preview')], undefined)).toBeNull();
    expect(previewNote(itemRow({}), [], undefined)).toBeNull();
    expect(previewNote(itemRow({ type: 'image' }), [], undefined)).toBeNull();
  });
  it('a refused address, a lookup that found nothing, one that will be tried again, one running', () => {
    expect(previewNote(itemRow({ source_url: 'http://10.0.0.7/x' }), [], undefined)).toBe(
      'refused',
    );
    // Listing sites are read for their page metadata since WP-10.39.
    expect(previewNote(itemRow({ source_url: 'https://hibid.com/lot/1' }), [], undefined)).toBe(
      null,
    );
    expect(
      previewNote(itemRow({ source_url: 'http://10.0.0.7/x' }), [asset('screenshot')], undefined),
    ).toBeNull();
    const checked = itemRow({ preview_checked_at: '2026-11-01T00:00:00Z' });
    expect(previewNote(checked, [], undefined)).toBe('none');
    expect(previewNote({ ...checked, source_description: 'Words' }, [], undefined)).toBeNull();
    expect(
      previewNote(itemRow({}), [], { kind: 'failed', permanent: false, error: 'server_503' }),
    ).toBe('retrying');
    expect(previewNote(itemRow({}), [], { kind: 'running' })).toBe('running');
  });
});

describe('the deny list', () => {
  const fixture = readFixture<{
    url_cases: { id: string; url: string; expect: string; reason?: string }[];
  }>('fetch-policy-cases.json');

  it('agrees with the fetch policy fixture', () => {
    const denied = fixture.url_cases.filter((c) => c.reason === 'denied_host');
    expect(denied.length).toBeGreaterThan(30);
    for (const c of denied)
      expect([c.id, isDeniedHost(new URL(c.url).hostname)]).toEqual([c.id, true]);
    for (const c of fixture.url_cases.filter((x) => x.expect === 'allow')) {
      expect([c.id, isDeniedHost(new URL(c.url).hostname)]).toEqual([c.id, false]);
    }
  });

  it('is the list in supabase/functions/fetch-url/policy.ts', () => {
    const source = readFileSync(
      new URL('../../../supabase/functions/fetch-url/policy.ts', import.meta.url),
      'utf8',
    );
    const block = /const DENIED_DOMAINS = \[([\s\S]*?)\];/.exec(source)![1];
    const listed = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...DENIED_DOMAINS]).toEqual(listed);
  });
});

// WP-10.55: the page's facts (link-preview parse.ts PageFacts) become the item's fields.
const FACTS = {
  kind: 'article',
  author: 'Ada Lovelace',
  published: '2026-10-30T08:00:00+01:00',
  section: 'Culture',
  minutes: 9,
  wordCount: 2070,
  ingredients: null,
  yield: null,
  isbn: null,
  year: null,
};

describe('page facts', () => {
  it('become the item fields 0039 names, only what the page states, clipped to the columns', () => {
    expect(factFields(FACTS)).toEqual({
      source_kind: 'article',
      source_author: 'Ada Lovelace',
      source_published_at: '2026-10-30T07:00:00.000Z',
      source_section: 'Culture',
      source_facts: { minutes: 9, word_count: 2070 },
    });
    expect(
      factFields({
        kind: 'recipe',
        author: null,
        published: 'not a date',
        section: null,
        minutes: 45,
        wordCount: null,
        ingredients: 9,
        yield: '4 servings',
        isbn: null,
        year: null,
      }),
    ).toEqual({
      source_kind: 'recipe',
      source_facts: { minutes: 45, ingredients: 9, yield: '4 servings' },
    });
    // Nothing stated: no fields, no empty object.
    expect(
      factFields({
        ...FACTS,
        kind: 'website',
        author: ' ',
        published: null,
        section: null,
        minutes: 0,
        wordCount: -3,
      }),
    ).toEqual({});
    expect(factFields(null)).toEqual({});
    const long = factFields({ ...FACTS, author: 'a'.repeat(300), section: 's'.repeat(90) });
    expect([...(long.source_author as string)]).toHaveLength(120);
    expect([...(long.source_section as string)]).toHaveLength(60);
    expect(factFields({ kind: 'book', isbn: '978-0-14-143951-8', year: 1813 })).toEqual({
      source_kind: 'book',
      source_facts: { isbn: '978-0-14-143951-8', year: 1813 },
    });
  });

  it('never write over a kind the user chose; the page beats the model', () => {
    const base = itemRow({});
    expect(
      factWrites({ ...base, source_kind: 'book', source_kind_by: 'user' }, FACTS, true),
    ).not.toHaveProperty('source_kind');
    expect(
      factWrites({ ...base, source_kind: 'video', source_kind_by: 'ai' }, FACTS, false),
    ).toMatchObject({
      source_kind: 'article',
      source_kind_by: 'page',
    });
    expect(
      factWrites({ ...base, source_kind: 'article', source_kind_by: 'page' }, FACTS, false),
    ).not.toHaveProperty('source_kind');
  });

  it('fill what the item lacks, and replace it all on a refresh', () => {
    const had = itemRow({ source_author: 'Kept Author', source_facts: { minutes: 3 } });
    const filled = factWrites(had, FACTS, false);
    expect(filled).not.toHaveProperty('source_author');
    expect(filled).not.toHaveProperty('source_facts');
    expect(filled).toMatchObject({ source_section: 'Culture' });
    expect(factWrites(had, FACTS, true)).toMatchObject({
      source_author: 'Ada Lovelace',
      source_facts: { minutes: 9, word_count: 2070 },
    });
  });

  it('are written with the preview, and a sibling of the same page takes them', async () => {
    const url = 'https://magazine.example.org/story';
    const [first, second] = await items(itemRow({ source_url: url }), itemRow({ source_url: url }));
    net.answer((u) => ({ status: 200, body: reply(u, { facts: FACTS }) }));
    const q = queue();
    q.start();
    await q.idle();
    expect(net.calls).toHaveLength(1);
    for (const id of [first.id, second.id]) {
      expect(await row(id)).toMatchObject({
        source_kind: 'article',
        source_kind_by: 'page',
        source_author: 'Ada Lovelace',
        source_section: 'Culture',
        source_facts: { minutes: 9, word_count: 2070 },
      });
    }
    q.stop();
  });

  it('a reply without facts (an older link-preview) writes none', async () => {
    const [a] = await items(itemRow({}));
    net.answer((u) => ({ status: 200, body: reply(u) }));
    const q = queue();
    q.start();
    await q.idle();
    const r = await row(a.id);
    expect(r.source_kind ?? null).toBeNull();
    expect(r.source_facts ?? null).toBeNull();
    q.stop();
  });

  it('a page checked before link-preview read facts is asked once more, for them', async () => {
    const before = new Date(FACTS_RECHECK_BEFORE - 86_400_000).toISOString();
    const after = new Date(FACTS_RECHECK_BEFORE + 60_000).toISOString();
    const known = { source_site_name: 'Known', source_description: 'Words' };
    const [old, withFacts, later] = await items(
      itemRow({ preview_checked_at: before, ...known }),
      itemRow({
        preview_checked_at: before,
        ...known,
        source_kind: 'book',
        source_kind_by: 'user',
      }),
      itemRow({ preview_checked_at: after, ...known }),
    );
    // It has everything a look-up gives but its facts: it is asked all the same.
    const own = (role: string, k: number) => ({
      entity: 'assets',
      row: {
        id: `0192f000-0000-7000-9100-${String(k).padStart(12, '0')}`,
        user_id: USER,
        item_id: old.id,
        role,
        state: 'uploaded',
        deleted_at: null,
        mime: 'image/png',
      } as Row,
    });
    await seed(account, [own('preview', 1), own('icon', 2)]);
    // Without the cutoff (the default), checked pages stay checked.
    const plain = queue();
    plain.start();
    await plain.idle();
    expect(net.calls).toHaveLength(0);
    plain.stop();
    net.answer((u) => ({ status: 200, body: reply(u, { facts: FACTS }) }));
    now = FACTS_RECHECK_BEFORE + 3_600_000;
    const q = queue({ factsBefore: FACTS_RECHECK_BEFORE });
    q.start();
    await q.idle();
    expect(net.calls.map((c) => c.url)).toEqual([old.source_url]);
    expect(await row(old.id)).toMatchObject({
      source_kind: 'article',
      source_author: 'Ada Lovelace',
    });
    expect((await row(withFacts.id)).source_kind_by).toBe('user');
    expect((await row(later.id)).source_kind ?? null).toBeNull();
    // Asked once: the new check is after the cutoff.
    q.kick();
    await q.idle();
    expect(net.calls).toHaveLength(1);
    q.stop();
  });
});

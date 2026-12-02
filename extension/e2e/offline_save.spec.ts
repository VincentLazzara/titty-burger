// e2e:offline_save (WP-1.1, TEST-17; fixtures in docs/dev-plan/06): an image saved while Firefox
// is offline is still there after a restart and uploads once on reconnect; an image saved right
// before Firefox is killed (SIGKILL) is still there after the restart and uploads. Firefox's
// offline switch (Services.io.offline) keeps the extension from reaching the local stack, so the
// server has nothing until the test reconnects; the restart keeps the profile and the extension's
// storage (harness.restart).
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { sha256Hex } from '../src/blob/sha256';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import {
  addToImageBoard,
  extensionLog,
  poll,
  serverItems,
  setOffline,
  settledHud,
  signIn,
} from './acquire_helpers';
import {
  ACQUIRE_PREFS,
  imageSha,
  startAcquireServer,
  type AcquireServer,
} from './fixtures/acquire_server';
import { startHarness, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: AcquireServer;

beforeAll(async () => {
  user = await stack.createUser('offline');
  server = await startAcquireServer();
  harness = await startHarness({ prefs: ACQUIRE_PREFS });
  const options = await signIn(harness, user.email, user.password);
  await options.close();
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) console.log(await extensionLog(harness));
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const pageUrl = (name: string) => server.url('page.test', `/page/${name}.html`);

interface LocalFile {
  id: string;
  role: string;
  sha256: string;
  /** sha256 of the stored bytes, or null when there are none. */
  bytesSha: string | null;
}

interface LocalState {
  items: string[];
  files: LocalFile[];
  /** Asset ids in the upload queue. */
  uploads: string[];
  /** Row ids with an outbox op. */
  outbox: string[];
}

/** The item saved from a fixture page as the account's IndexedDB holds it, read in an extension page. */
async function localState(name: string): Promise<LocalState> {
  const page = await harness.openExtensionPage('options/options.html');
  try {
    return await page.evaluate(
      async (dbName, url) => {
        type Rec = {
          entity: string;
          id: string;
          itemId: string | null;
          data: Record<string, unknown>;
        };
        const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
          const open = indexedDB.open(dbName);
          // Never create the database: Dexie owns its schema.
          open.onupgradeneeded = () => open.transaction?.abort();
          open.onsuccess = () => resolve(open.result);
          open.onerror = () =>
            open.error?.name === 'AbortError' ? resolve(null) : reject(open.error);
        });
        if (!db) return { items: [], files: [], uploads: [], outbox: [] };
        const all = <T>(store: string) =>
          new Promise<T[]>((resolve, reject) => {
            const req = db.transaction(store).objectStore(store).getAll();
            req.onsuccess = () => resolve(req.result as T[]);
            req.onerror = () => reject(req.error);
          });
        const hex = async (bytes: Uint8Array) =>
          [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))]
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
        try {
          const rows = await all<Rec>('rows');
          const items = rows.filter((r) => r.entity === 'items' && r.data.source_url === url);
          const ids = new Set(items.map((i) => i.id));
          const blobs = await all<{ assetId: string; data: Uint8Array }>('blobs');
          const files = [];
          for (const a of rows.filter((r) => r.entity === 'assets' && ids.has(r.itemId ?? ''))) {
            const blob = blobs.find((b) => b.assetId === a.id);
            files.push({
              id: a.id,
              role: String(a.data.role),
              sha256: String(a.data.sha256),
              bytesSha: blob ? await hex(blob.data) : null,
            });
          }
          return {
            items: [...ids],
            files,
            uploads: (await all<{ assetId: string }>('uploads')).map((u) => u.assetId),
            outbox: (await all<{ id: string }>('outbox')).map((o) => o.id),
          };
        } finally {
          db.close();
        }
      },
      `saver-account-${user.id}`,
      pageUrl(name),
    );
  } finally {
    await page.close();
  }
}

/** Saves the fixture page's image while Firefox is offline; returns the item id. */
async function saveOffline(name: string): Promise<string> {
  const page: Page = await harness.browser.newPage();
  await page.goto(pageUrl(name));
  await setOffline(harness.browser, true);
  await addToImageBoard(harness, page);
  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Saved' });
  return card.item;
}

/** One item with its original and thumbnail in local storage, bytes matching their sha256. */
async function expectLocal(name: string, itemId: string): Promise<LocalState> {
  const local = await localState(name);
  expect(local.items).toEqual([itemId]);
  expect(local.files.map((f) => f.role).sort()).toEqual(['original', 'thumbnail']);
  for (const f of local.files) expect(f.bytesSha).toBe(f.sha256);
  expect(local.files.find((f) => f.role === 'original')?.sha256).toBe(imageSha(name));
  return local;
}

/** One item on the server, both files uploaded, the original's object equal to the served bytes. */
async function expectUploaded(name: string, itemId: string) {
  const { items, assets } = await poll(
    () => serverItems(stack, user.id, pageUrl(name)),
    (r) => r.assets.length === 2 && r.assets.every((a) => a.state === 'uploaded'),
    45_000,
  );
  expect(items.map((i) => i.id)).toEqual([itemId]);
  const original = assets.find((a) => a.role === 'original')!;
  expect(original).toMatchObject({ sha256: imageSha(name), acquisition: 'page_local' });
  const bytes = await stack.serviceDownload(
    original.bucket as string,
    original.storage_path as string,
  );
  expect(await sha256Hex(bytes)).toBe(imageSha(name));
  // The device's queues are empty: nothing is sent twice.
  const local = await poll(
    () => localState(name),
    (l) =>
      !l.uploads.length &&
      !l.outbox.some((id) => [...l.items, ...l.files.map((f) => f.id)].includes(id)),
  );
  for (const f of local.files) expect(local.uploads).not.toContain(f.id);
}

test('offline save, restart, reconnect: one item, upload completes, no duplicate', async () => {
  const itemId = await saveOffline('offline');
  expect((await serverItems(stack, user.id, pageUrl('offline'))).items).toEqual([]);

  // Firefox starts offline again (the offline switch does not survive a restart).
  await harness.restart({ beforeInstall: (browser) => setOffline(browser, true).then(() => {}) });
  const local = await expectLocal('offline', itemId);
  expect(local.uploads.sort()).toEqual(local.files.map((f) => f.id).sort());
  expect(local.outbox).toContain(itemId);
  expect((await serverItems(stack, user.id, pageUrl('offline'))).items).toEqual([]);

  // Reconnect: the event page's online listener pushes and uploads.
  await setOffline(harness.browser, false);
  await expectUploaded('offline', itemId);
});

test('Firefox killed right after "Saved": item and bytes present after restart; upload completes', async () => {
  // Offline at the save, so nothing leaves the device before the kill.
  const itemId = await saveOffline('crash');
  await harness.restart({ kill: true });
  await expectLocal('crash', itemId);
  // Online after the restart: the sync at install pushes and uploads.
  await expectUploaded('crash', itemId);
});

// vitest:account_switch (WP-0.9, TEST-20, docs/dev-plan/02 §11): one install, two accounts.
// Databases, outboxes, upload queues and blob caches stay separate; captures made while signed
// out go to the unassigned store and join an account only when the user adds them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuid7 } from './hlc';
import { SimDevice } from './testing/runner';
import { TestStack, type ScenarioUser } from './testing/stack';

const stack = new TestStack();
let a: ScenarioUser;
let b: ScenarioUser;

const TIMEOUT = 60_000;

beforeAll(async () => {
  a = await stack.createUser('A');
  b = await stack.createUser('B');
});

afterAll(async () => {
  for (const user of [a, b]) await stack.deleteUser(user.id).catch(() => undefined);
});

const bytes = (text: string) => new TextEncoder().encode(text);

async function serverItem(id: string) {
  return (await stack.select('items', { id: `eq.${id}` }))[0];
}

describe('account switch', () => {
  it(
    'keeps databases, outboxes, upload queues and caches separate per account',
    async () => {
      const dev = new SimDevice(stack, 'firefox1', 'firefox');
      const accA = await dev.install.signInWithPassword(a.email, a.password);
      const itemA = uuid7();
      const assetA = uuid7();
      await accA.write('items', itemA, { type: 'image', title: 'A photo' });
      await accA.attachAsset(itemA, assetA, 'original', bytes(`A bytes ${itemA}`), { cover: true });
      expect(await accA.store.row('items', itemA)).toMatchObject({ captured_by: 'extension' });

      dev.online = false;
      const offlineA = uuid7();
      await accA.write('items', offlineA, { type: 'note', title: 'A, offline' });
      dev.online = true;

      await dev.install.signOut();
      expect(await accA.sessionState()).toBe('none');
      const accB = await dev.install.signInWithPassword(b.email, b.password);
      expect(accB).not.toBe(accA);
      expect(accB.deviceId).not.toBe(accA.deviceId);
      expect(accB.store.db.name).toBe(`saver-account-${b.id}`);
      expect(accA.store.db.name).toBe(`saver-account-${a.id}`);
      const names = (await dev.idb.indexedDB.databases()).map((d) => d.name).sort();
      expect(names).toEqual([`saver-account-${a.id}`, `saver-account-${b.id}`].sort());

      await accB.sync();
      await accB.upload();
      expect(await accB.store.outbox()).toEqual([]);
      expect(await accB.store.row('items', itemA)).toBeNull();
      expect(await accB.store.getBytes(assetA)).toBeNull();
      expect(await accB.store.uploads()).toEqual([]);
      expect(await accB.store.rows('items')).toEqual([]);
      // A's work never left A's database.
      expect((await accA.store.outbox()).length).toBe(4);
      expect((await accA.store.uploads()).map((u) => u.assetId)).toEqual([assetA]);
      expect(await accA.store.getBytes(assetA)).not.toBeNull();
      expect(await serverItem(offlineA)).toBeUndefined();

      await dev.install.signOut();
      const back = await dev.install.signInWithPassword(a.email, a.password);
      expect(back).toBe(accA);
      await back.sync();
      await back.upload();
      expect(await back.store.outbox()).toEqual([]);
      expect(await back.store.uploads()).toEqual([]);
      expect(await serverItem(offlineA)).toMatchObject({ user_id: a.id, title: 'A, offline' });
      expect((await stack.select('assets', { id: `eq.${assetA}` }))[0]).toMatchObject({
        user_id: a.id,
        state: 'uploaded',
        storage_path: `${a.id}/${(await back.store.row('assets', assetA))!.sha256}`,
      });
      expect((await back.itemStatus(itemA)).sync).toBe('synced');

      // The active account survives a restart; the other account's database is untouched.
      await dev.restart();
      expect(dev.install.active?.userId).toBe(a.id);
      const reopenedB = await dev.install.account(b.id);
      expect(await reopenedB.store.rows('items')).toEqual([]);
      dev.install.close();
    },
    TIMEOUT,
  );

  it(
    'puts signed-out captures in the unassigned store and adds them on request',
    async () => {
      const dev = new SimDevice(stack, 'firefox2', 'firefox');
      await dev.install.signInWithPassword(a.email, a.password);
      await dev.install.signOut();
      expect(dev.install.active).toBeNull();

      const target = await dev.install.captureTarget();
      expect(target.userId).toBe('unassigned');
      const item = uuid7();
      const asset = uuid7();
      const rev = uuid7();
      await target.write('items', item, { type: 'note', title: 'Saved while signed out' });
      await target.editNote(item, 'note body', rev);
      await target.attachAsset(item, asset, 'original', bytes(`unassigned ${item}`));
      expect(await dev.install.unassignedItems()).toEqual([item]);
      const accA = await dev.install.account(a.id);
      expect(await accA.store.row('items', item)).toBeNull();

      // Signing in to B and choosing "Not now" leaves the captures where they are.
      const accB = await dev.install.signInWithPassword(b.email, b.password);
      await accB.sync();
      expect(await accB.store.row('items', item)).toBeNull();
      expect(await dev.install.unassignedItems()).toEqual([item]);
      await dev.install.signOut();

      const signedIn = await dev.install.signInWithPassword(a.email, a.password);
      expect(await dev.install.adoptUnassigned(signedIn)).toBe(1);
      const names = (await dev.idb.indexedDB.databases()).map((d) => d.name);
      expect(names).not.toContain('saver-unassigned');
      expect(await dev.install.unassignedItems()).toEqual([]);

      const sha = (await signedIn.store.row('assets', asset))!.sha256;
      expect(await signedIn.store.row('assets', asset)).toMatchObject({
        storage_path: `${a.id}/${sha}`,
        origin_device_id: signedIn.deviceId,
      });
      expect(await signedIn.store.row('note_revisions', rev)).toMatchObject({
        device_id: signedIn.deviceId,
      });
      await signedIn.sync();
      await signedIn.upload();
      await signedIn.sync();
      expect(await signedIn.store.outbox()).toEqual([]);
      expect(await serverItem(item)).toMatchObject({ user_id: a.id, body_md: 'note body' });
      expect((await stack.select('assets', { id: `eq.${asset}` }))[0]).toMatchObject({
        state: 'uploaded',
      });
      expect(await accB.store.row('items', item)).toBeNull();
      dev.install.close();
    },
    TIMEOUT,
  );
});

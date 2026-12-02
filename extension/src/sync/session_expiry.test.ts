// vitest:session_expiry (WP-0.9, TEST-24, docs/dev-plan/02 §11): an expired session pauses push,
// pull and uploads without losing local data; signing in again resumes. Also the alarm refresh
// (Auth.refreshIfDue) and the silent refresh after an HTTP 401.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expiredToken, loadStack } from '../blob/test-stack';
import { NetworkError, SessionInvalid } from './engine';
import { uuid7 } from './hlc';
import { SimDevice, expireSession } from './testing/runner';
import { TestStack, type ScenarioUser } from './testing/stack';

const stack = new TestStack();
let a: ScenarioUser;
let b: ScenarioUser;

const TIMEOUT = 60_000;
/** supabase-js retries a refresh that gets no answer, with backoff, for about 25 s. */
const OUTAGE_TIMEOUT = 150_000;

beforeAll(async () => {
  a = await stack.createUser('A');
  b = await stack.createUser('B');
});

afterAll(async () => {
  for (const user of [a, b]) await stack.deleteUser(user.id).catch(() => undefined);
});

async function serverItem(id: string) {
  return (await stack.select('items', { id: `eq.${id}` }))[0];
}

describe('session expiry', () => {
  it(
    'pauses sync without data loss and resumes after signing in again',
    async () => {
      const dev = new SimDevice(stack, 'firefox1', 'firefox');
      const acc = await dev.install.signInWithPassword(a.email, a.password);
      const item1 = uuid7();
      await acc.write('items', item1, { type: 'link', title: 'Before expiry' });
      await acc.sync();
      expect(await serverItem(item1)).toMatchObject({ favorite: false });

      await expireSession(dev, stack);
      const item2 = uuid7();
      const asset = uuid7();
      await acc.write('items', item2, { type: 'image', title: 'Written while expired' });
      await acc.attachAsset(item2, asset, 'original', new TextEncoder().encode(`img ${item2}`));
      await acc.write('items', item1, { favorite: true });

      await expect(acc.sync()).rejects.toBeInstanceOf(SessionInvalid);
      expect(await acc.sessionState()).toBe('expired');
      expect((await acc.store.outbox({ paused: false })).length).toBe(3);
      expect(await acc.attention()).toEqual([]);
      expect(await acc.itemStatus(item2)).toMatchObject({ sync: 'waiting' });
      expect(await acc.store.row('items', item1)).toMatchObject({ favorite: true });
      expect(await acc.store.getBytes(asset)).not.toBeNull();
      expect(await serverItem(item2)).toBeUndefined();
      expect(await serverItem(item1)).toMatchObject({ favorite: false });
      // Every network path stops; local writes go on.
      await expect(acc.upload()).rejects.toBeInstanceOf(SessionInvalid);
      await expect(acc.pull()).rejects.toBeInstanceOf(SessionInvalid);
      expect((await acc.store.uploads()).length).toBe(1);
      await acc.write('items', item1, { title: 'Edited while expired' });
      await expect(dev.install.auth.refreshIfDue(60 * 60 * 24)).resolves.toBe(false);

      // Another account does not receive the pending work.
      const accB = await dev.install.signInWithPassword(b.email, b.password);
      await accB.sync();
      expect(await accB.store.outbox()).toEqual([]);
      expect(await accB.store.row('items', item2)).toBeNull();
      expect((await acc.store.outbox()).length).toBe(4);

      // The same account again: everything is pushed and uploaded.
      const again = await dev.install.signInWithPassword(a.email, a.password);
      expect(again).toBe(acc);
      expect(await acc.sessionState()).toBe('valid');
      await acc.sync();
      await acc.upload();
      expect(await acc.store.outbox()).toEqual([]);
      expect(await acc.store.uploads()).toEqual([]);
      expect(await serverItem(item1)).toMatchObject({
        favorite: true,
        title: 'Edited while expired',
      });
      expect(await serverItem(item2)).toMatchObject({ user_id: a.id });
      expect((await stack.select('assets', { id: `eq.${asset}` }))[0]).toMatchObject({
        state: 'uploaded',
      });
      dev.install.close();
    },
    TIMEOUT,
  );

  it(
    'refreshes an access token the server refuses, without asking the user',
    async () => {
      const dev = new SimDevice(stack, 'firefox2', 'firefox');
      const acc = await dev.install.signInWithPassword(a.email, a.password);
      const key = dev.install.auth.storageKey;
      const session = JSON.parse((await dev.kv.get(key))!) as { access_token: string };
      // A signed token whose exp has passed, stored as if it were still fresh.
      session.access_token = expiredToken(loadStack(), a.id);
      await dev.kv.set(key, JSON.stringify(session));

      const item = uuid7();
      await acc.write('items', item, { type: 'note', title: 'After a silent refresh' });
      await acc.sync();
      expect(await acc.sessionState()).toBe('valid');
      expect(await acc.store.outbox()).toEqual([]);
      expect(await serverItem(item)).toMatchObject({ user_id: a.id });
      const stored = JSON.parse((await dev.kv.get(key))!) as { access_token: string };
      expect(stored.access_token).not.toBe(session.access_token);
      dev.install.close();
    },
    TIMEOUT,
  );

  it(
    'keeps the session when the auth server does not answer a refresh',
    async () => {
      const dev = new SimDevice(stack, 'firefox4', 'firefox');
      await dev.install.signInWithPassword(a.email, a.password);
      const key = dev.install.auth.storageKey;
      const nowS = () => Math.floor(Date.now() / 1000);
      const item = uuid7();
      await dev.install.active!.write('items', item, { type: 'note', title: 'Auth outage' });
      // 1: the stored token has expired (a night asleep), so getSession refreshes and fails.
      // 2: the server refuses a token that looks fresh, and the refresh after the 401 fails.
      for (const expiresAt of [nowS() - 60, nowS() + 3600]) {
        const session = JSON.parse((await dev.kv.get(key))!) as Record<string, unknown>;
        session.access_token = expiredToken(loadStack(), a.id);
        session.expires_at = expiresAt;
        await dev.kv.set(key, JSON.stringify(session));
        dev.authUnreachable = true;
        await dev.restart();
        const acc = dev.install.active!;
        await expect(acc.sync()).rejects.toBeInstanceOf(NetworkError);
        expect(await acc.sessionState()).toBe('valid');
        expect(await acc.attention()).toEqual([]);
        expect((await acc.store.outbox()).length).toBe(1);
      }

      // The auth server answers again: the same session syncs without a new sign-in.
      dev.authUnreachable = false;
      await dev.restart();
      const acc = dev.install.active!;
      await acc.sync();
      expect(await acc.sessionState()).toBe('valid');
      expect(await acc.store.outbox()).toEqual([]);
      expect(await serverItem(item)).toMatchObject({ user_id: a.id, title: 'Auth outage' });
      dev.install.close();
    },
    OUTAGE_TIMEOUT,
  );

  it(
    'refreshes on the alarm only when the token is about to expire',
    async () => {
      const dev = new SimDevice(stack, 'firefox3', 'firefox');
      await dev.install.signInWithPassword(a.email, a.password);
      const before = (await dev.install.auth.current())!.accessToken;
      expect(await dev.install.auth.refreshIfDue(60)).toBe(true);
      expect((await dev.install.auth.current())!.accessToken).toBe(before);
      // A margin longer than the token lifetime (1 h) forces the refresh.
      expect(await dev.install.auth.refreshIfDue(2 * 3600)).toBe(true);
      const after = (await dev.install.auth.current())!;
      expect(after.accessToken).not.toBe(before);
      expect(after.userId).toBe(a.id);
      dev.install.close();
    },
    TIMEOUT,
  );
});

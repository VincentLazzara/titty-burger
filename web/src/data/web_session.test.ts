// vitest:web_session (WP-10.3): sign-in, the sign-in redirect, the first sync as a `web` device,
// the unsynced-work count before Sign Out, Sign Out deleting the local library, and the sync
// loop (one run at a time, errors recorded). Uses the local stack.
// liveQuery only reacts when a global indexedDB exists, as it always does in a browser.
import 'fake-indexeddb/auto';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKeyValueStore } from '@saver/extension/sync/auth';
import { databaseName } from '@saver/extension/sync/db';
import type { Account, EngineEnv } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack, type ScenarioUser } from '@saver/extension/sync/testing/stack';
import { offlineAccount } from '../test/account';
import { deviceName } from './env';
import { callbackUrl, isSignupRefused, SignupRefused, WebSession } from './session';
import { SyncLoop } from './sync';

const stack = new TestStack();
let user: ScenarioUser;

beforeAll(async () => {
  user = await stack.createUser('web');
});
afterAll(async () => {
  await stack.deleteUser(user.id).catch(() => undefined);
});

function session(idb = new IDBFactory()) {
  const env: EngineEnv = {
    supabaseUrl: stack.url,
    anonKey: stack.anonKey,
    fetch: (i, init) => fetch(i, init),
    now: () => Date.now(),
    online: () => true,
    platform: 'web',
    deviceName: 'Web · Firefox on macOS',
    idb: { indexedDB: idb, IDBKeyRange },
  };
  const replaced: string[] = [];
  const assigned: string[] = [];
  const forgotten: string[] = [];
  const s = new WebSession({
    env,
    kv: new MemoryKeyValueStore(),
    location: {
      href: 'http://localhost:5174/#/all',
      origin: 'http://localhost:5174',
      assign: (u) => assigned.push(u),
    },
    replaceUrl: (u) => replaced.push(u),
    forget: async (id) => void forgotten.push(id),
  });
  return { s, idb, replaced, assigned, forgotten };
}

async function databases(idb: IDBFactory): Promise<string[]> {
  return (await idb.databases()).map((d) => d.name!);
}

describe('web session', () => {
  it('names the device after the browser and the OS', () => {
    const ff =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.0; rv:140.0) Gecko/20100101 Firefox/140.0';
    expect(deviceName(ff)).toBe('Web · Firefox on macOS');
    expect(
      deviceName('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'),
    ).toBe('Web · Firefox on Linux');
    // An iPhone's user agent says "like Mac OS X".
    expect(
      deviceName(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Web · Safari on iOS');
    expect(
      deviceName(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36',
      ),
    ).toBe('Web · Chrome on Android');
  });

  it('sends Google back to the site root', async () => {
    const { s, assigned } = session();
    await s.signInWithGoogle();
    const url = new URL(assigned[0]);
    expect(url.pathname).toBe('/auth/v1/authorize');
    expect(url.searchParams.get('provider')).toBe('google');
    expect(url.searchParams.get('redirect_to')).toBe(callbackUrl('http://localhost:5174'));
    expect(url.searchParams.get('code_challenge_method')).toBe('s256');
  });

  it('reports a failed redirect and cleans the address bar', async () => {
    const { s, replaced } = session();
    s.deps.location.href = 'http://localhost:5174/?error_description=Access+denied#/inbox';
    await expect(s.start()).rejects.toThrow('Access denied');
    expect(replaced).toEqual(['http://localhost:5174/#/inbox']);
    expect(s.account).toBeNull();
  });

  // WP-10.41: Auth's before-user-created hook refuses a new account with "not_a_cool_guy"; Auth
  // sends it back as error_description in the query and again in the fragment.
  it('knows the signup gate refusal from any other sign-in error', () => {
    expect(isSignupRefused('not_a_cool_guy')).toBe(true);
    expect(isSignupRefused('Error running hook URI: not_a_cool_guy')).toBe(true);
    expect(isSignupRefused('Access denied')).toBe(false);
    expect(isSignupRefused(null)).toBe(false);
  });

  it('turns the gate refusal into SignupRefused and cleans the query and fragment', async () => {
    const { s, replaced } = session();
    const finish = vi.spyOn(s.install.auth, 'finishOAuth');
    s.deps.location.href =
      'http://localhost:5174/?error=access_denied&error_code=&error_description=not_a_cool_guy' +
      '#error=access_denied&error_description=not_a_cool_guy&sb=';
    await expect(s.start()).rejects.toBeInstanceOf(SignupRefused);
    expect(finish).not.toHaveBeenCalled();
    expect(replaced).toEqual(['http://localhost:5174/']);
    expect(s.account).toBeNull();
  });

  it('reads the refusal from the fragment alone', async () => {
    const { s, replaced } = session();
    s.deps.location.href =
      'http://localhost:5174/#error=access_denied&error_description=not_a_cool_guy';
    await expect(s.start()).rejects.toBeInstanceOf(SignupRefused);
    expect(replaced).toEqual(['http://localhost:5174/']);
  });

  it('exchanges the sign-in code once when the page starts twice (React development)', async () => {
    const { s } = session();
    s.deps.location.href = 'http://localhost:5174/?code=abc#/inbox';
    const finish = vi
      .spyOn(s.install.auth, 'finishOAuth')
      .mockRejectedValue(new Error('code already used'));
    const [a, b] = await Promise.allSettled([s.start(), s.start()]);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('signs in, syncs as a web device, and Sign Out deletes the local library', async () => {
    const { s, idb, forgotten } = session();
    const account = await s.signInWithPassword(user.email, user.password);
    const loop = new SyncLoop({ account, online: () => true, now: () => Date.now() });
    await loop.sync();
    expect(await account.store.get('last_sync_error', 'x')).toBeNull();
    expect(await account.store.get('last_sync_at', null)).not.toBeNull();
    const device = (await stack.select('devices', { id: `eq.${account.deviceId}` }))[0];
    expect(device).toMatchObject({
      platform: 'web',
      name: 'Web · Firefox on macOS',
      notifications: 'unknown',
    });

    const idea = uuid7();
    await account.write('items', idea, { type: 'text', title: 'Paint the hall' });
    expect(await s.unsynced()).toBe(1);
    await loop.sync();
    expect(await s.unsynced()).toBe(0);
    expect((await stack.select('items', { id: `eq.${idea}` }))[0]).toMatchObject({
      captured_by: 'web',
    });

    expect(await databases(idb)).toContain(databaseName(user.id));
    await s.signOut();
    expect(s.account).toBeNull();
    expect(await databases(idb)).not.toContain(databaseName(user.id));
    expect(forgotten).toEqual([user.id]);

    // The same browser signs in again: a fresh database, filled from the server.
    const again = await s.signInWithPassword(user.email, user.password);
    await new SyncLoop({ account: again, online: () => true, now: () => Date.now() }).sync();
    expect((await again.store.row('items', idea))?.title).toBe('Paint the hall');
    await s.signOut();
  });
});

describe('sync loop', () => {
  it('runs one sync at a time and one more after a call during a run', async () => {
    const { account } = await offlineAccount(uuid7());
    let release!: () => void;
    const calls: number[] = [];
    const sync = vi.spyOn(account, 'sync').mockImplementation(async () => {
      calls.push(calls.length);
      if (calls.length === 1) await new Promise<void>((r) => (release = r));
    });
    vi.spyOn(account, 'upload').mockResolvedValue();
    const loop = new SyncLoop({ account, online: () => true, now: () => 0 });
    const first = loop.sync();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    void loop.sync();
    void loop.sync();
    release();
    await first;
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await vi.waitFor(() => expect(loop.busy).toBe(false));
    expect(sync).toHaveBeenCalledTimes(2);
    account.close();
  });

  it('pushes soon after a change is saved in this browser', async () => {
    const { account } = await offlineAccount(uuid7());
    const sync = vi.spyOn(account, 'sync').mockResolvedValue();
    vi.spyOn(account, 'upload').mockResolvedValue();
    const loop = new SyncLoop({ account, online: () => true, now: () => 0 });
    loop.start();
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1)); // the run on start
    await vi.waitFor(() => expect(loop.busy).toBe(false));

    await account.write('items', uuid7(), { type: 'note', title: 'web edit' });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2), { timeout: 4_000 });
    loop.stop();
    account.close();
  });

  it('runs again after a stop and a start (React runs effects twice in development)', async () => {
    const { account } = await offlineAccount(uuid7());
    const sync = vi.spyOn(account, 'sync').mockResolvedValue();
    vi.spyOn(account, 'upload').mockResolvedValue();
    const loop = new SyncLoop({ account, online: () => true, now: () => 0 });
    loop.start();
    loop.stop();
    loop.start();
    await vi.waitFor(() => expect(loop.busy).toBe(false));
    const before = sync.mock.calls.length;
    await loop.sync();
    expect(sync.mock.calls.length).toBe(before + 1);
    loop.stop();
    account.close();
  });

  it('keeps one Realtime channel, and none after a stop', async () => {
    const { account } = await offlineAccount(uuid7());
    vi.spyOn(account, 'sessionState').mockResolvedValue('valid');
    let open = 0;
    let gate!: () => void;
    const ready = new Promise<void>((r) => (gate = r));
    const client = {
      auth: { getSession: async () => (await ready, { data: { session: null } }) },
      realtime: { setAuth: () => undefined },
      channel: () => {
        const ch = { on: () => ch, subscribe: () => (open++, ch) };
        return ch;
      },
      removeChannel: async () => void open--,
    } as unknown as SupabaseClient;
    const loop = new SyncLoop({ account, client, online: () => true, now: () => 0 });
    const both = Promise.all([loop.connectRealtime(), loop.connectRealtime()]);
    gate();
    await both;
    expect(open).toBe(1);

    const late = loop.connectRealtime();
    loop.stop();
    await late;
    await new Promise((r) => setTimeout(r, 0));
    expect(open).toBe(0);
    account.close();
  });

  it('records why a run failed', async () => {
    const { account } = await offlineAccount(uuid7());
    const loop = new SyncLoop({ account: account as Account, online: () => false, now: () => 0 });
    await loop.sync();
    expect(await account.store.get('last_sync_error', null)).toBe('offline');
    account.close();
  });
});

// WP-0.9 review (docs/dev-plan/02 note_revisions, §3): typing is coalesced into this device's
// newest revision only while no push has carried it. A re-push of a carried change is
// `already_applied` by its receipt, so an in-place edit after a lost answer would be lost.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NetworkError, type Account } from './engine';
import { uuid7 } from './hlc';
import { leaves } from './merge';
import { SimDevice } from './testing/runner';
import { TestStack, type ScenarioUser } from './testing/stack';

const stack = new TestStack();
let a: ScenarioUser;

const TIMEOUT = 60_000;

beforeAll(async () => {
  a = await stack.createUser('A');
});

afterAll(async () => {
  await stack.deleteUser(a.id).catch(() => undefined);
});

async function newNote(name: string): Promise<{ dev: SimDevice; acc: Account; item: string }> {
  const dev = new SimDevice(stack, name, 'firefox');
  const acc = await dev.install.signInWithPassword(a.email, a.password);
  const item = uuid7();
  await acc.write('items', item, { type: 'note' });
  await acc.sync();
  return { dev, acc, item };
}

async function expectBody(acc: Account, item: string, body: string): Promise<void> {
  expect(await acc.store.outbox()).toEqual([]);
  const server = (await stack.select('items', { id: `eq.${item}` }))[0];
  expect(server).toMatchObject({ body_md: body, conflict: false });
  expect(leaves(await acc.revisions(item)).map((r) => r.body_md)).toEqual([body]);
  expect(await acc.store.row('items', item)).toMatchObject({ body_md: body, conflict: false });
}

describe('note coalescing', () => {
  it(
    'starts a new revision after a push whose answer was lost',
    async () => {
      const { dev, acc, item } = await newNote('firefox1');
      const first = await acc.editNote(item, 'v1');
      dev.dropNextPushResponse = true;
      await expect(acc.push()).rejects.toBeInstanceOf(NetworkError);
      // The server holds v1 now; the device does not know it.
      const second = await acc.editNote(item, 'v2');
      expect(second).not.toBe(first);
      expect((await acc.store.row('note_revisions', second))!.parent_rev_id).toBe(first);
      await acc.sync();
      await expectBody(acc, item, 'v2');
      dev.install.close();
    },
    TIMEOUT,
  );

  it(
    'sends an edit made after the push read the outbox',
    async () => {
      const { dev, acc, item } = await newNote('firefox2');
      await acc.editNote(item, 'v1');
      // The editor writes v2 between the push reading the outbox and sending the batch.
      const read = acc.store.outbox.bind(acc.store);
      let typed = false;
      acc.store.outbox = async (filter) => {
        const ops = await read(filter);
        if (!typed && filter?.paused === false) {
          typed = true;
          await acc.editNote(item, 'v2');
        }
        return ops;
      };
      await acc.push();
      acc.store.outbox = read;
      await acc.sync();
      await expectBody(acc, item, 'v2');
      dev.install.close();
    },
    TIMEOUT,
  );
});

// vitest:cutout_latency (WP-10.18, phase-7 integrator issue): a padding or shadow change took about
// 2.6 s to show. Most of it was waiting, not work: the push delay (0.8 s, data/sync.ts), then
// 1.5 s before the queue looked at the job the pull brought, then a fresh download of a cover it
// had just cut out. The queue now looks within a moment of the job arriving, and keeps the last
// few covers it downloaded (by sha256, checked when they came), so a second change to the same
// item does not download its cover again.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { CutoutQueue } from '@/core/cutouts/queue';
import { offlineAccount, seed } from '../test/account';
import { KICK_DELAY_MS, memoCovers, runCutouts } from './cutouts';

const USER = '0192f000-0000-7000-8000-00000000c080';
const ITEM = '0192f000-0000-7000-8000-000000000009';

const row = (fields: Record<string, unknown>) => ({
  id: ITEM,
  seq: 1,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  deleted_at: null,
  field_versions: {},
  ...fields,
});

describe('a padding or shadow change reaches the queue quickly', () => {
  it('looks for the job within a moment of the pull bringing it', async () => {
    expect(KICK_DELAY_MS).toBeLessThanOrEqual(300);
    const { account } = await offlineAccount(USER);
    await seed(account, [{ entity: 'product_details', row: row({ polish_state: 'ready' }) }]);
    let kicks = 0;
    const queue = {
      kick: () => void kicks++,
      start: () => undefined,
      stop: () => undefined,
      settled: async () => undefined,
      status: () => ({ phase: 'idle', itemId: null }),
      subscribe: () => () => undefined,
    } as unknown as CutoutQueue;
    const stop = runCutouts(
      queue,
      account,
      new EventTarget() as unknown as Window,
      new EventTarget() as unknown as Document,
    );
    await new Promise((r) => setTimeout(r, 50));
    const before = kicks;
    await seed(account, [
      { entity: 'product_details', row: row({ polish_state: 'pending', seq: 2 }) },
    ]);
    await new Promise((r) => setTimeout(r, KICK_DELAY_MS + 250));
    expect(kicks).toBeGreaterThan(before);
    stop();
  });

  it('downloads a cover once for several changes, and keeps only the last few', async () => {
    const got: string[] = [];
    const download = memoCovers(async (c: { sha256: string }) => {
      got.push(c.sha256);
      return new Blob([c.sha256]);
    }, 2);
    const a = { bucket: 'originals', path: 'u/a', sha256: 'a', bytes: 1 };
    const b = { ...a, path: 'u/b', sha256: 'b' };
    const c = { ...a, path: 'u/c', sha256: 'c' };
    expect(await (await download(a)).text()).toBe('a');
    await download(a);
    await download(b);
    await download(c);
    await download(a);
    expect(got).toEqual(['a', 'b', 'c', 'a']);
  });

  it('takes a cover the display cache already holds instead of downloading it', async () => {
    const got: string[] = [];
    const held = new Map([['a', new Blob(['held a'])]]);
    const download = memoCovers(
      async (c: { sha256: string }) => {
        got.push(c.sha256);
        return new Blob([c.sha256]);
      },
      2,
      async (sha) => held.get(sha) ?? null,
    );
    const a = { bucket: 'originals', path: 'u/a', sha256: 'a', bytes: 1 };
    const b = { ...a, path: 'u/b', sha256: 'b' };
    expect(await (await download(a)).text()).toBe('held a');
    expect(await (await download(b)).text()).toBe('b');
    expect(got).toEqual(['b']);
  });

  it('does not keep a download that failed', async () => {
    let fail = true;
    const download = memoCovers(async () => {
      if (fail) throw new Error('offline');
      return new Blob(['x']);
    }, 2);
    const a = { bucket: 'originals', path: 'u/a', sha256: 'a', bytes: 1 };
    await expect(download(a)).rejects.toThrow('offline');
    fail = false;
    expect(await (await download(a)).text()).toBe('x');
  });
});

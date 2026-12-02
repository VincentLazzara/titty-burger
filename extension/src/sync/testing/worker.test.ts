// The scenario drivers' worker (phase-9 integrator): a claim looks past a batch of stale queue
// messages. job_claim deletes the message of a job that is no longer queued (superseded,
// cancelled, done) and hands out nothing for it, so a read of ten stale messages returns no jobs
// although this scenario's job waits behind them. On the shared stack, where other test files
// leave such messages, the claim gave up there (`claimed: 0`, job_cover_changed in make test-ext).
import { describe, expect, it } from 'vitest';
import type { TestStack } from './stack';
import { Worker } from './worker';

const job = (user: string, id: string) => ({
  job_id: id,
  claim_token: `t-${id}`,
  user_id: user,
  item_id: `item-${id}`,
  kind: 'polish',
  input_key: 'k',
  inputs: { assets: [] },
});

/** A stack whose job_claim answers each read with the next batch; records the releases. */
function stack(batches: ReturnType<typeof job>[][]) {
  const released: string[] = [];
  let reads = 0;
  const fake = {
    async serviceRpc(name: string, p: Record<string, unknown>) {
      if (name === 'job_claim') return { jobs: batches[reads++] ?? [] };
      if (name === 'test_release_claim') released.push(p.job_id as string);
      return { status: 'released' };
    },
  } as unknown as TestStack;
  return { fake, released, reads: () => reads };
}

describe('the scenario worker’s claim', () => {
  it('looks past reads that only met stale messages', async () => {
    const s = stack([[], [], [job('other', 'o1')], [job('me', 'm1')]]);
    const worker = new Worker(s.fake, new Set(['me']));
    expect(await worker.claim('polish')).toBe(1);
    // The other user's job goes back to the queue.
    expect(s.released).toEqual(['o1']);
  });

  it('claims nothing when the queue stays empty, after a few reads', async () => {
    const s = stack([]);
    const worker = new Worker(s.fake, new Set(['me']));
    expect(await worker.claim('polish')).toBe(0);
    expect(s.reads()).toBeLessThanOrEqual(5);
  });
});

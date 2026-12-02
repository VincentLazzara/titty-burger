// vitest:cutout_signout (WP-10.18, phase-7 review #6): Sign Out stops this tab's cut-out queue and
// ends its worker before it forgets the account, so a job that finishes meanwhile writes nothing
// of the account; the claim in hand goes back while the session still holds; and the masks the
// in-browser model kept before ADR-0021 are deleted after the queue stopped.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackCutouts, stopCutouts } from '@/core/cutouts/active';
import { legacyMaskCache } from '@/core/cutouts/legacy';
import { forgetAccount } from './forget';
import { WebSession } from './session';

function fakeQueue(log: string[]) {
  return {
    stop: () => void log.push('stop'),
    settled: async () => void log.push('settled'),
  };
}

describe('Sign Out and the cut-out queue', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stops the queue (and waits for its hand-back) before the session lets go', async () => {
    const log: string[] = [];
    const untrack = trackCutouts('u1', fakeQueue(log));
    const account = { userId: 'u1', close: () => void log.push('close') };
    const session = Object.create(WebSession.prototype) as WebSession;
    Object.assign(session, {
      deps: {
        env: { idb: undefined },
        forget: async () => void log.push('forget'),
      },
      install: {
        active: account,
        signOut: async () => void log.push('session signOut'),
        accounts: { delete: () => undefined },
      },
    });
    await session.signOut();
    expect(log.slice(0, 3)).toEqual(['stop', 'settled', 'session signOut']);
    expect(log.indexOf('stop')).toBeLessThan(log.indexOf('forget'));
    untrack();
  });

  it('forgetting stops a queue still running, then deletes the old masks', async () => {
    const log: string[] = [];
    const untrack = trackCutouts('u2', fakeQueue(log));
    vi.stubGlobal('caches', {
      delete: async (name: string) => {
        log.push(`delete ${name}`);
        return true;
      },
    });
    await forgetAccount('u2');
    const masks = `delete ${legacyMaskCache('u2')}`;
    expect(log.indexOf('stop')).toBeLessThan(log.indexOf(masks));
    expect(log.filter((l) => l === masks)).toHaveLength(1);
    untrack();
  });

  it('stops only that account, and a queue that let go is not stopped again', async () => {
    const a: string[] = [];
    const b: string[] = [];
    const untrackA = trackCutouts('ua', fakeQueue(a));
    const untrackB = trackCutouts('ub', fakeQueue(b));
    untrackB();
    await stopCutouts('ua');
    await stopCutouts('ub');
    expect(a).toEqual(['stop', 'settled']);
    expect(b).toEqual([]);
    untrackA();
  });

  it('does not wait long for a hand-back that never answers', async () => {
    const untrack = trackCutouts('u3', {
      stop: () => undefined,
      settled: () => new Promise<void>(() => undefined),
    });
    const t0 = Date.now();
    await stopCutouts('u3', 20);
    expect(Date.now() - t0).toBeLessThan(1000);
    untrack();
  });
});

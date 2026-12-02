// vitest:forget_account (WP-10.18, phase-6 verification): Sign Out forgets everything this browser
// keeps of the account: its local database, its display cache and the cut-out masks the in-browser
// model kept from the user's photos before ADR-0021 (core/cutouts/legacy.ts), so a shared browser
// holds none of them.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cacheName } from '@/blobs/cache';
import { dropLegacyCutoutCaches, LEGACY_MODEL_CACHE, legacyMaskCache } from '@/core/cutouts/legacy';
import { forgetAccount } from './forget';

describe('forgetting an account at Sign Out', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('deletes its display cache and its kept cut-out masks', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('caches', {
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    await forgetAccount('u1');
    expect(deleted).toContain(cacheName('u1'));
    expect(deleted).toContain(legacyMaskCache('u1'));
    // Only that account's.
    expect(deleted.every((n) => n.endsWith('u1'))).toBe(true);
  });

  it('still forgets the rest in a browser without Cache Storage', async () => {
    vi.stubGlobal('caches', undefined);
    await expect(forgetAccount('u2')).resolves.toBeUndefined();
  });

  it('drops the in-browser model and its masks once the queue starts (ADR-0021 §2)', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('caches', {
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    await dropLegacyCutoutCaches('u1');
    expect(deleted).toEqual([LEGACY_MODEL_CACHE, legacyMaskCache('u1')]);
  });
});

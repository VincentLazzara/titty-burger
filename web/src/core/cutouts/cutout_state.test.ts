// The card's cut-out (WP-10.18 for WP-10.19): SaverCore's rule (SyncEngine+CardImages.swift) — the
// newest uploaded polished asset of a product or auction whose polish_state is ready and whose
// polish_params.use_original is not true; else the original, with the state the card can show.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { cardCutout, newestPolished, shownCutout } from './state';

const item = (fields: Record<string, unknown> = {}): Row => ({
  id: 'i1',
  type: 'product',
  deleted_at: null,
  ...fields,
});
const details = (fields: Record<string, unknown> = {}): Row => ({
  id: 'i1',
  polish_state: 'ready',
  polish_params: null,
  deleted_at: null,
  ...fields,
});
const polished = (id: string, created: string, fields: Record<string, unknown> = {}): Row => ({
  id,
  item_id: 'i1',
  role: 'polished',
  state: 'uploaded',
  created_at: created,
  deleted_at: null,
  ...fields,
});

describe('shownCutout', () => {
  const a = polished('a1', '2026-11-01T00:00:00Z');
  const b = polished('a2', '2026-11-02T00:00:00Z');

  it('is the newest uploaded polished asset when polish_state is ready', () => {
    expect(shownCutout(item(), details(), [a, b])?.id).toBe('a2');
    expect(shownCutout(item({ type: 'auction' }), details(), [a])?.id).toBe('a1');
  });
  it('is none for other states, use_original, other types or a purged item', () => {
    expect(shownCutout(item(), details({ polish_state: 'pending' }), [a])).toBeNull();
    expect(shownCutout(item(), details({ polish_params: { use_original: true } }), [a])).toBeNull();
    expect(shownCutout(item({ type: 'image' }), details(), [a])).toBeNull();
    expect(shownCutout(item({ purged_at: '2026-11-03T00:00:00Z' }), details(), [a])).toBeNull();
    expect(shownCutout(item(), null, [a])).toBeNull();
  });
  it('a newer cut-out still uploading hides the older one; a failed or deleted one does not', () => {
    expect(shownCutout(item(), details(), [a, { ...b, state: 'pending_upload' }])).toBeNull();
    expect(shownCutout(item(), details(), [a, { ...b, state: 'failed' }])?.id).toBe('a1');
    expect(
      shownCutout(item(), details(), [a, { ...b, deleted_at: '2026-11-03T00:00:00Z' }])?.id,
    ).toBe('a1');
  });
  it('breaks a tie of created_at by id', () => {
    const c = polished('a3', '2026-11-02T00:00:00Z');
    expect(newestPolished([c, b])?.id).toBe('a3');
  });
});

describe('cardCutout', () => {
  it('names each state', () => {
    const a = [polished('a1', '2026-11-01T00:00:00Z')];
    expect(cardCutout(item(), details(), a)).toEqual({ state: 'ready', asset: a[0] });
    expect(cardCutout(item(), details({ polish_params: { use_original: true } }), a).state).toBe(
      'original',
    );
    expect(cardCutout(item(), details({ polish_state: 'pending' }), []).state).toBe('pending');
    expect(cardCutout(item(), details({ polish_state: 'pending' }), [], 'i1').state).toBe(
      'running',
    );
    expect(cardCutout(item(), details({ polish_state: 'waiting_for_input' }), []).state).toBe(
      'waiting',
    );
    expect(cardCutout(item(), details({ polish_state: 'failed' }), a).state).toBe('failed');
    expect(cardCutout(item(), details({ polish_state: 'none' }), []).state).toBe('none');
    expect(cardCutout(item({ type: 'note' }), details(), a).state).toBe('none');
  });
});

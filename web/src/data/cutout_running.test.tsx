// @vitest-environment jsdom
// vitest:cutout_running (WP-10.18, phase-7 QA #1): the overlay (and anything that asks
// useCutoutRunning) says "Cutting out…" for the item the queue is cutting out in this tab, and
// "Queued for a cut-out" again once it is not. Nothing else ever set the running item before:
// during a 27 s cut-out the overlay said "Queued" the whole time. Stopping the queue (the tab let
// go of the lock, or Sign Out) clears it.
import 'fake-indexeddb/auto';
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CutoutQueue, CutoutStatus } from '@/core/cutouts/queue';
import { AppContext, type AppState } from '@/ui/app/context';
import { useCutoutRunning } from '@/ui/library/media';
import { CutoutPanel } from '@/ui/library/Overlay';
import { offlineAccount } from '../test/account';
import { runCutouts } from './cutouts';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => null }));
vi.mock('@/data/previews', () => ({ usePreviews: () => null, usePreviewState: () => null }));

const USER = '0192f000-0000-7000-8000-00000000c07f';
const ITEM = '0192f000-0000-7000-8000-000000000001';

class FakeQueue {
  state: CutoutStatus = {
    phase: 'idle',
    reason: null,
    engine: null,
    done: 0,
    total: 0,
    itemId: null,
  };
  readonly listeners = new Set<() => void>();
  stopped = 0;
  status = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  start = () => undefined;
  kick = () => undefined;
  settled = async () => undefined;
  stop = () => {
    this.stopped++;
    this.set({ phase: 'idle', itemId: null });
  };
  set(patch: Partial<CutoutStatus>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
}

function row(fields: Record<string, unknown>): Row {
  return {
    id: ITEM,
    seq: 1,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    deleted_at: null,
    ...fields,
  } as Row;
}

function Probe() {
  return <span data-testid="probe">{useCutoutRunning(ITEM) ? 'running' : 'not'}</span>;
}

afterEach(() => cleanup());

describe('the item the queue is cutting out', () => {
  it('follows the queue: running while it cuts the item out, not before or after, none once stopped', async () => {
    const { account } = await offlineAccount(USER);
    const queue = new FakeQueue();
    const stop = runCutouts(queue as unknown as CutoutQueue, account, window, document);
    render(<Probe />);
    const probe = () => screen.getByTestId('probe').textContent;
    expect(probe()).toBe('not');
    act(() => queue.set({ phase: 'loading', itemId: null }));
    expect(probe()).toBe('not');
    act(() => queue.set({ phase: 'running', itemId: ITEM }));
    expect(probe()).toBe('running');
    act(() => queue.set({ phase: 'running', itemId: null }));
    expect(probe()).toBe('not');
    act(() => queue.set({ phase: 'running', itemId: ITEM }));
    act(() => stop());
    expect(probe()).toBe('not');
    expect(queue.stopped).toBe(1);
  });

  it('the overlay says "Cutting out…" while the queue reports the item, then "Queued" again', async () => {
    const { account } = await offlineAccount(USER);
    const queue = new FakeQueue();
    const stop = runCutouts(queue as unknown as CutoutQueue, account, window, document);
    const original = row({
      id: 'asset-1',
      role: 'original',
      state: 'uploaded',
      mime: 'image/jpeg',
      sha256: 'a'.repeat(64),
    });
    const item = row({ type: 'product', cover_asset_id: 'asset-1' });
    const app = {
      account: { write: vi.fn(() => Promise.resolve()) },
      cache: { url: vi.fn(() => Promise.resolve('blob:x')) },
      library: {
        assets: new Map([[ITEM, [original]]]),
        products: new Map([[ITEM, row({ polish_state: 'pending' })]]),
        auctions: new Map(),
        index: { reading: new Map(), transcripts: new Map() },
      },
      notify: vi.fn(),
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <CutoutPanel item={item} />
      </AppContext.Provider>,
    );
    expect(screen.getByText('Queued for a cut-out')).toBeTruthy();
    act(() => queue.set({ phase: 'running', itemId: ITEM }));
    expect(screen.getByText('Cutting out…')).toBeTruthy();
    act(() => queue.set({ phase: 'idle', itemId: null }));
    expect(screen.getByText('Queued for a cut-out')).toBeTruthy();
    stop();
  });
});

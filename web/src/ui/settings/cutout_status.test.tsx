// @vitest-environment jsdom
// vitest:cutout_status (WP-10.18, phase-6 QA #6): the "Cutting out 3 of 80" pill sat over the item
// overlay's Details (both were z-40, the pill drawn later). It now stays out of the way: it hides
// while any dialog is open (the item overlay, a sheet, a popover) and sits below the dialog layers.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { t } from '@/messages/t';
import type { CutoutQueue, CutoutStatus } from '@/core/cutouts/queue';
import { CutoutsContext, DEFAULT_CUTOUT_SETTINGS } from '@/data/cutouts';
import { CutoutStatusLine, cutoutLine } from './CutoutStatus';

const RUNNING: CutoutStatus = {
  phase: 'running',
  reason: null,
  engine: 'remote',
  done: 2,
  total: 5,
  itemId: 'item-1',
};

function pill() {
  const queue = {
    status: () => RUNNING,
    subscribe: () => () => undefined,
  } as unknown as CutoutQueue;
  return render(
    <CutoutsContext.Provider
      value={{ queue, settings: DEFAULT_CUTOUT_SETTINGS, setSettings: () => undefined }}
    >
      <CutoutStatusLine />
    </CutoutsContext.Provider>,
  );
}

/** Lets the MutationObserver's callback run. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('the cut-out status pill', () => {
  it('says how far the queue is', () => {
    pill();
    expect(screen.getByRole('status').textContent).toBe('Cutting out 3 of 5');
  });

  it('hides while a dialog is open, and comes back when it closes', async () => {
    pill();
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    document.body.append(overlay);
    await settle();
    expect(screen.queryByRole('status')).toBeNull();
    overlay.remove();
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Cutting out 3 of 5');
  });

  it('starts hidden when a dialog is already open', () => {
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    document.body.append(sheet);
    pill();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('between two jobs it says how many are done, never one more than there are (QA #3)', () => {
    // The last job of 14 finished and nothing runs yet: 14 of 14, not 14 of 15.
    expect(cutoutLine({ ...RUNNING, done: 14, total: 14, itemId: null })).toBe(
      'Cutting out 14 of 14',
    );
    expect(cutoutLine({ ...RUNNING, done: 13, total: 14, itemId: 'item-14' })).toBe(
      'Cutting out 14 of 14',
    );
  });

  it('sits below the dialog layers (their scrim is z-40)', () => {
    pill();
    const z = /(?:^|\s)z-(\d+)(?:\s|$)/.exec(screen.getByRole('status').className);
    expect(z).not.toBeNull();
    expect(Number(z![1])).toBeLessThan(40);
  });

  it("says when today's cut-outs are used up, or the service is not available (WP-10.63)", () => {
    const paused = { ...RUNNING, phase: 'paused' as const, itemId: null };
    expect(cutoutLine({ ...paused, reason: 'limit' })).toBe(t('cutouts.status.limit'));
    expect(cutoutLine({ ...paused, reason: 'service' })).toBe(t('cutouts.status.service'));
    expect(cutoutLine({ ...paused, reason: null })).toBe('Cut-outs paused: will try again');
    expect(cutoutLine({ ...RUNNING, phase: 'loading', itemId: null })).toBe('Starting cut-outs');
  });
});

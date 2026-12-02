// @vitest-environment jsdom
// vitest:preview_queue, the overlay's side (WP-10.12, ADR-0013 §2; phase-2 review finding):
// "Refresh preview" keeps keyboard focus while its lookup runs and after it ends, and only the
// status text is a live region, so the button's label is not read out with each change.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import type { PreviewQueue, PreviewState, RefreshOutcome } from '@/core/previews';
import { PreviewsContext } from '@/data/previews';
import { AppContext, type AppState } from '@/ui/app/context';
import { PreviewLine } from './Overlay';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => [] }));

afterEach(() => cleanup());

function fakeQueue() {
  const listeners = new Set<() => void>();
  let state: PreviewState | undefined;
  let finish!: (o: RefreshOutcome) => void;
  const queue = {
    state: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    refresh: vi.fn(() => {
      state = { kind: 'running' };
      for (const l of listeners) l();
      return new Promise<RefreshOutcome>((r) => (finish = r));
    }),
  };
  return {
    queue: queue as unknown as PreviewQueue,
    refresh: queue.refresh,
    end(outcome: RefreshOutcome, next: PreviewState | undefined) {
      state = next;
      for (const l of listeners) l();
      finish(outcome);
    },
  };
}

function setup(fields: Partial<Row> = {}) {
  const item = {
    id: 'item-1',
    type: 'bookmark',
    title: 'Bleep',
    source_url: 'https://bleep.is/rooms',
    preview_checked_at: null,
    deleted_at: null,
    ...fields,
  } as Row;
  const app = {
    library: { assets: new Map() },
    notify: vi.fn(),
    online: true,
  } as unknown as AppState;
  const q = fakeQueue();
  render(
    <AppContext.Provider value={app}>
      <PreviewsContext.Provider value={q.queue}>
        <PreviewLine item={item} />
      </PreviewsContext.Provider>
    </AppContext.Provider>,
  );
  return { ...q, app };
}

describe('Refresh preview', () => {
  it('keeps focus on the button while the lookup runs and after it ends', async () => {
    const q = setup();
    const button = screen.getByRole('button', { name: 'Refresh preview' });
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(q.refresh).toHaveBeenCalledTimes(1);
    // The same button, still focused, inside no live region; the status says it is running.
    expect(screen.getByRole('button', { name: 'Refresh preview' })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.closest('[role="status"]')).toBeNull();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('status').textContent).toMatch(/Looking up the preview/);
    // A second press while it runs asks nothing more.
    await act(async () => {
      fireEvent.click(button);
    });
    expect(q.refresh).toHaveBeenCalledTimes(1);
    // The lookup ends with nothing to say: the note goes, the button stays focused.
    await act(async () => {
      q.end('unchanged', { kind: 'done', outcome: 'unchanged' });
    });
    expect(screen.getByRole('button', { name: 'Refresh preview' })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(q.app.notify).toHaveBeenCalledWith(t('preview.unchanged'), 'info');
  });

  it('keeps the same button when a note appears after the lookup', async () => {
    const q = setup();
    const button = screen.getByRole('button', { name: 'Refresh preview' });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    await act(async () => {
      q.end('failed', { kind: 'failed', permanent: false, error: 'server_503' });
    });
    expect(screen.getByRole('button', { name: 'Refresh preview' })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('status').textContent).not.toBe('');
  });
});

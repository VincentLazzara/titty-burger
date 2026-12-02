// @vitest-environment jsdom
// vitest:pinned_drag (R-28; 2026-11-29 drag audit): a collection page's pinned tile drags the
// library's card payload (application/x-saver-items, its web address beside it), so a sidebar row
// lights for it and takes it, as for a grid card; the strip still reorders from its own state.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { PinnedStrip } from '../PinnedStrip';
import { activeDrag, ITEMS_MIME } from './payload';
import { useCollectionDropTarget } from './useCollectionDropTarget';

vi.mock('@/ui/look/identity', () => ({
  useCollectionLook: (id: string | null) => (id ? { id, accent: '#c2410c' } : null),
}));

/** A DataTransfer as Firefox hands it to the handlers. */
class Transfer {
  data = new Map<string, string>();
  effectAllowed = 'uninitialized';
  dropEffect = 'none';
  get types() {
    return [...this.data.keys()];
  }
  setData(type: string, value: string) {
    this.data.set(type, value);
  }
  getData(type: string) {
    return this.data.get(type) ?? '';
  }
  setDragImage() {}
}

const pin: Row = {
  id: 'p1',
  type: 'link',
  title: 'Azulejo tiles',
  source_url: 'https://example.com/tiles',
  pin_key: 'V',
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Row({ id }: { id: string }) {
  const { props, label } = useCollectionDropTarget(id);
  return (
    <li data-testid="row" {...props}>
      {label}
    </li>
  );
}

describe('a pinned tile dragged off the strip', () => {
  it('carries the card payload, so a sidebar row lights and adds it', async () => {
    const organize = { setMembership: vi.fn(async () => undefined), movePinBeside: vi.fn() };
    const notify = vi.fn();
    const app = {
      organize,
      notify,
      library: {
        assets: new Map(),
        index: {
          pinned: () => [pin],
          inCollection: () => true,
          byId: new Map([[pin.id, pin]]),
          collectionById: new Map([['office', { id: 'office', name: 'Office' }]]),
          memberships: new Map([[pin.id, new Set(['trip'])]]),
        },
      },
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <TipProvider>
          <ul>
            <Row id="office" />
          </ul>
          <PinnedStrip onOpen={() => {}} collectionId="trip" />
        </TipProvider>
      </AppContext.Provider>,
    );
    const tile = document.querySelector<HTMLElement>('[data-pins] [draggable="true"]')!;
    const dt = new Transfer();
    fireEvent.dragStart(tile, { dataTransfer: dt });
    expect(JSON.parse(dt.getData(ITEMS_MIME))).toEqual({ ids: ['p1'] });
    expect(dt.getData('text/uri-list')).toBe('https://example.com/tiles');
    // A copy onto a row must be allowed, as for a grid card.
    expect(dt.effectAllowed).toBe('copyMove');
    expect(activeDrag()?.ids).toEqual(['p1']);
    const row = screen.getByTestId('row');
    fireEvent.dragEnter(row, { dataTransfer: dt });
    fireEvent.dragOver(row, { dataTransfer: dt });
    expect(row.getAttribute('data-drop-label')).toBe('Add to Office');
    await act(async () => {
      fireEvent.drop(row, { dataTransfer: dt });
    });
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['p1'], 'office');
    fireEvent.dragEnd(tile, { dataTransfer: dt });
    expect(activeDrag()).toBeNull();
  });
});

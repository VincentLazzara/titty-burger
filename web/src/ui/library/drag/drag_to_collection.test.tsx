// @vitest-environment jsdom
// vitest:drag_to_collection (WP-10.24, R-28): a card drags its item, or the whole selection when
// it is selected, as application/x-saver-items with text/uri-list beside it; a collection target
// highlights in the collection's accent while a drag of cards hovers it; a drop adds only the items
// that were not members and says so with Undo, and Undo takes out only those.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { ITEMS_MIME, activeDrag } from './payload';
import { useCollectionDropTarget } from './useCollectionDropTarget';
import { useItemDragSource } from './useItemDragSource';

vi.mock('@/ui/look/identity', () => ({
  useCollectionLook: (id: string | null) => (id ? { id, accent: '#c2410c' } : null),
}));

afterEach(cleanup);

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

const rows: Row[] = [
  { id: 'a', type: 'image', source_url: 'https://example.com/a' },
  { id: 'b', type: 'link', source_url: 'https://example.com/b' },
  { id: 'c', type: 'note' },
];

function app(over: Partial<AppState> = {}) {
  const organize = { setMembership: vi.fn(async () => undefined) };
  const notify = vi.fn();
  const value = {
    organize,
    notify,
    library: {
      index: {
        byId: new Map(rows.map((r) => [r.id, r])),
        collectionById: new Map([['lisbon', { id: 'lisbon', name: 'Lisbon trip' }]]),
        memberships: new Map([['b', new Set(['lisbon'])]]),
      },
    },
    ...over,
  } as unknown as AppState;
  return { value, organize, notify };
}

function Source({ item, selection }: { item: Row; selection: Set<string> }) {
  const drag = useItemDragSource(item, selection);
  return (
    <div data-testid={`card-${item.id}`} {...drag}>
      {item.id}
    </div>
  );
}

function Target() {
  const { props, over, label } = useCollectionDropTarget('lisbon');
  return (
    <div data-testid="row" data-over={over} {...props}>
      {label}
    </div>
  );
}

function wrap(value: AppState, children: ReactNode) {
  return render(<AppContext.Provider value={value}>{children}</AppContext.Provider>);
}

describe('dragging cards onto a collection', () => {
  it('carries the selection when the dragged card is in it, else the card alone', () => {
    const { value } = app();
    wrap(
      value,
      <>
        <Source item={rows[0]} selection={new Set(['a', 'b'])} />
        <Source item={rows[2]} selection={new Set(['a', 'b'])} />
      </>,
    );
    const dt = new Transfer();
    fireEvent.dragStart(screen.getByTestId('card-a'), { dataTransfer: dt });
    expect(JSON.parse(dt.getData(ITEMS_MIME))).toEqual({ ids: ['a', 'b'] });
    expect(dt.getData('text/uri-list')).toBe('https://example.com/a\r\nhttps://example.com/b');
    expect(activeDrag()?.ids).toEqual(['a', 'b']);
    fireEvent.dragEnd(screen.getByTestId('card-a'), { dataTransfer: dt });
    expect(activeDrag()).toBeNull();

    const other = new Transfer();
    fireEvent.dragStart(screen.getByTestId('card-c'), { dataTransfer: other });
    expect(JSON.parse(other.getData(ITEMS_MIME))).toEqual({ ids: ['c'] });
    expect(other.types).not.toContain('text/uri-list');
    fireEvent.dragEnd(screen.getByTestId('card-c'), { dataTransfer: other });
  });

  it('highlights in the collection accent while cards hover, and names the collection', () => {
    const { value } = app();
    wrap(value, <Target />);
    const row = screen.getByTestId('row');
    expect(row.style.getPropertyValue('--drop-accent')).toBe('#c2410c');
    expect(row.dataset.over).toBe('false');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: ['a'] }));
    fireEvent.dragEnter(row, { dataTransfer: dt });
    fireEvent.dragOver(row, { dataTransfer: dt });
    expect(row.dataset.over).toBe('true');
    expect(row.getAttribute('data-drop-over')).toBe('');
    expect(row.textContent).toBe('Add to Lisbon trip');
    fireEvent.dragLeave(row, { dataTransfer: dt });
    expect(row.dataset.over).toBe('false');
    // A drag of something else (a file) does not light it.
    const file = new Transfer();
    file.setData('Files', '');
    fireEvent.dragEnter(row, { dataTransfer: file });
    expect(row.dataset.over).toBe('false');
  });

  it('adds only the items that were not members, and Undo takes out only those', async () => {
    const { value, organize, notify } = app();
    wrap(value, <Target />);
    const row = screen.getByTestId('row');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: ['a', 'b', 'c'] }));
    fireEvent.dragEnter(row, { dataTransfer: dt });
    await act(async () => {
      fireEvent.drop(row, { dataTransfer: dt });
    });
    expect(organize.setMembership).toHaveBeenCalledWith(true, ['a', 'c'], 'lisbon');
    expect(row.dataset.over).toBe('false');
    const [message, opts] = notify.mock.calls[0];
    expect(message).toBe('Added 2 items to Lisbon trip');
    expect(opts.action.label).toBe('Undo');
    await act(async () => opts.action.run());
    expect(organize.setMembership).toHaveBeenLastCalledWith(false, ['a', 'c'], 'lisbon');
  });

  it('says so when every item is a member already', async () => {
    const { value, organize, notify } = app();
    wrap(value, <Target />);
    const row = screen.getByTestId('row');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: ['b'] }));
    await act(async () => {
      fireEvent.drop(row, { dataTransfer: dt });
    });
    expect(organize.setMembership).not.toHaveBeenCalled();
    expect(notify.mock.calls[0][0]).toBe('Already in Lisbon trip');
  });
});

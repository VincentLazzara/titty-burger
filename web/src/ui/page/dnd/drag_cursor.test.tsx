// @vitest-environment jsdom
// vitest:drag_cursor (round 2 review, 2026-12-01): dnd-kit's drag layer lets the pointer through
// since round 2 (styles.css .drag-layer, so a rail tile hears it and opens its flyout). The cursor
// came from what the layer drew (.page-lifted, .page-insert-chip), so it now comes from the page
// root for every page drag, not only a card's: html[data-card-drag] keeps it a grab, whatever the
// pointer passes over (text would show an I-beam). A block's handle, a tab and an Insert preset
// set it while they move, and the drop or Escape takes it off.
import { useDraggable } from '@dnd-kit/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StackIndex } from '@/core/stacks';
import { AppContext, type AppState } from '@/ui/app/context';
import { PageContext, type PageContextValue } from '../context';
import { PageDnd } from './PageDnd';

vi.mock('./LiftedCard', () => ({ LiftedCard: () => <div data-lifted="" /> }));
vi.mock('../inspector/inserts', () => ({ insertPreset: () => null }));

const value = {
  organize: { setMembership: vi.fn() },
  notify: vi.fn(),
  library: {
    index: {
      byId: new Map(),
      collectionById: new Map(),
      memberships: new Map(),
      hierarchy: { isAncestor: () => false },
    },
    stacks: new StackIndex([], []),
  },
} as unknown as AppState;

const page = {
  collectionId: 'apt',
  page: { blocks: [], tabs: [], byId: new Map(), rest: [] },
  tabs: [],
  containers: [],
  blocks: [],
  activeTabId: null,
  run: vi.fn(),
  insert: vi.fn(),
} as unknown as PageContextValue;

/** A dnd-kit draggable of the page's: a block's handle, a tab or an Insert preset. */
function Source({ id, data }: { id: string; data: Record<string, unknown> }) {
  const { setNodeRef, listeners } = useDraggable({ id, data });
  return <div ref={setNodeRef} data-testid={id} {...listeners} />;
}

const mouse = { isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1 };
const dragging = () => document.documentElement.hasAttribute('data-card-drag');

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  document.elementsFromPoint = (() => [document.body]) as typeof document.elementsFromPoint;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-card-drag');
});

describe('the cursor during a page drag', () => {
  it.each([
    ['block', { type: 'block', blockId: 'b1' }],
    ['tab', { type: 'tab', tabId: 't1' }],
    ['insert', { type: 'insert', presetId: 'text' }],
  ])('a %s drag keeps the grab cursor on the page root until it ends', async (id, data) => {
    render(
      <AppContext.Provider value={value}>
        <PageContext.Provider value={page}>
          <PageDnd selection={new Set()}>
            <article data-page="apt">
              <Source id={id} data={data} />
            </article>
          </PageDnd>
        </PageContext.Provider>
      </AppContext.Provider>,
    );
    fireEvent.pointerDown(screen.getByTestId(id), { ...mouse, clientX: 100, clientY: 100 });
    for (let s = 1; s <= 6; s++) {
      fireEvent.pointerMove(document, { ...mouse, clientX: 100 + s * 4, clientY: 100 + s * 3 });
    }
    expect(dragging()).toBe(true);
    await act(async () => {
      fireEvent.pointerUp(document, { ...mouse, clientX: 124, clientY: 118 });
    });
    expect(dragging()).toBe(false);
  });
});

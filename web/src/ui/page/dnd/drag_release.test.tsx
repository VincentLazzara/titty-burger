// @vitest-environment jsdom
// vitest:drag_release (d2-drag, 2026-12-01; the user: "Go through the code its buggy"). After any
// drag the page is back to normal: no grab cursor on the root (data-card-drag), every card's hover
// bar back, the page's height let go, nothing left lifted.
//
// The bug: dnd-kit calls onDragStart from the move that starts the drag, at once, but calls
// onDragEnd and onDragCancel only once it has drawn that start (core.esm.js createHandler reads
// its rendered `active`). A release in the same task as that move (Chrome hands a held, idle
// page's queued move over together with the release: a hold, then a quick slide and let go) ended
// dnd-kit's drag with neither, so the page stayed in its drag state until a reload. Here the move
// and the release go in one act(), so nothing is drawn between them, as in that task.
import { useDraggable } from '@dnd-kit/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StackIndex } from '@/core/stacks';
import { AppContext, type AppState } from '@/ui/app/context';
import { REST } from '../controller';
import { PageContext, type PageContextValue } from '../context';
import { PageDnd } from './PageDnd';
import { useDragState } from './state';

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

const ITEM = { id: 'i1', type: 'note', title: 'Oak stool' };

function pageValue(): PageContextValue {
  return {
    collectionId: 'apt',
    page: { blocks: [], tabs: [], byId: new Map(), rest: [ITEM] },
    tabs: [],
    containers: [{ id: REST, items: [ITEM] }],
    blocks: [],
    activeTabId: null,
    run: vi.fn(),
    insert: vi.fn(),
  } as unknown as PageContextValue;
}

/** A dnd-kit draggable of the page's: a card or a block's handle. */
function Source({ id, data }: { id: string; data: Record<string, unknown> }) {
  const { setNodeRef, listeners } = useDraggable({ id, data });
  return <div ref={setNodeRef} data-testid={id} {...listeners} />;
}

/** What the page's cards read: is a drag on, and which items wait as placeholders. */
function Probe() {
  const drag = useDragState();
  return <output data-testid="probe" data-active={drag.active?.type ?? ''} />;
}

const mouse = { isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1 };
const dragging = () => document.documentElement.hasAttribute('data-card-drag');
const active = () => screen.getByTestId('probe').getAttribute('data-active');

const SOURCES = [
  ['card', 'item:i1', { type: 'item', itemId: 'i1', container: REST, width: 160, height: 120 }],
  ['block', 'b1', { type: 'block', blockId: 'b1' }],
] as const;

function mount(id: string, data: Record<string, unknown>) {
  const page = pageValue();
  render(
    <AppContext.Provider value={value}>
      <PageContext.Provider value={page}>
        <PageDnd selection={new Set()}>
          <div className="page-root" data-testid="root">
            <article data-page="apt">
              <Source id={id} data={data} />
              <Probe />
            </article>
          </div>
        </PageDnd>
      </PageContext.Provider>
    </AppContext.Provider>,
  );
  return page;
}

/** Press, and move far enough (6 px) that dnd-kit starts the drag, one move at a time. */
function lift(id: string) {
  fireEvent.pointerDown(screen.getByTestId(id), { ...mouse, clientX: 100, clientY: 100 });
  for (let s = 1; s <= 4; s++) {
    fireEvent.pointerMove(document, { ...mouse, clientX: 100 + s * 4, clientY: 100 + s * 2 });
  }
}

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
  vi.useRealTimers();
  document.documentElement.removeAttribute('data-card-drag');
});

describe('a release in the same task as the move that starts the drag', () => {
  it.each(SOURCES)('leaves no %s drag behind, and writes nothing', (_, id, data) => {
    const page = mount(id, data);
    fireEvent.pointerDown(screen.getByTestId(id), { ...mouse, clientX: 100, clientY: 100 });
    act(() => {
      fireEvent.pointerMove(document, { ...mouse, clientX: 109, clientY: 103 });
      fireEvent.pointerUp(document, { ...mouse, clientX: 109, clientY: 103 });
    });
    expect(dragging()).toBe(false);
    expect(active()).toBe('');
    expect(screen.getByTestId('root').style.minHeight).toBe('');
    expect(page.run).not.toHaveBeenCalled();
  });

  it('lets the next drag start and end as usual', async () => {
    mount(...(SOURCES[0].slice(1) as [string, Record<string, unknown>]));
    fireEvent.pointerDown(screen.getByTestId('item:i1'), { ...mouse, clientX: 100, clientY: 100 });
    act(() => {
      fireEvent.pointerMove(document, { ...mouse, clientX: 109, clientY: 103 });
      fireEvent.pointerUp(document, { ...mouse, clientX: 109, clientY: 103 });
    });
    lift('item:i1');
    expect(dragging()).toBe(true);
    expect(active()).toBe('item');
    await act(async () => {
      fireEvent.pointerUp(document, { ...mouse, clientX: 116, clientY: 108 });
    });
    expect(dragging()).toBe(false);
    expect(active()).toBe('');
  });
});

describe('the backstop', () => {
  it('gives the cursor back on a release no one reported, whatever was dragged', async () => {
    // A draggable the page has no drag state for: only the release itself can end it.
    mount('x1', { type: 'other' });
    fireEvent.pointerDown(screen.getByTestId('x1'), { ...mouse, clientX: 100, clientY: 100 });
    act(() => {
      fireEvent.pointerMove(document, { ...mouse, clientX: 109, clientY: 103 });
      fireEvent.pointerUp(document, { ...mouse, clientX: 109, clientY: 103 });
    });
    await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(dragging()).toBe(false);
    expect(screen.getByTestId('root').style.minHeight).toBe('');
  });

  it.each(SOURCES)('a %s drag ends when the window loses focus', (_, id, data) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = mount(id, data);
    lift(id);
    expect(dragging()).toBe(true);
    act(() => {
      fireEvent.blur(window);
      vi.runAllTimers();
    });
    expect(dragging()).toBe(false);
    expect(active()).toBe('');
    expect(screen.getByTestId('root').style.minHeight).toBe('');
    // The release that follows, wherever it is, writes nothing.
    act(() => {
      fireEvent.pointerUp(document, { ...mouse, clientX: 300, clientY: 200 });
    });
    expect(page.run).not.toHaveBeenCalled();
    expect(dragging()).toBe(false);
  });

  it('Escape mid-drag ends it, and the release after writes nothing', () => {
    const page = mount(...(SOURCES[0].slice(1) as [string, Record<string, unknown>]));
    lift('item:i1');
    expect(dragging()).toBe(true);
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    });
    expect(dragging()).toBe(false);
    expect(active()).toBe('');
    act(() => {
      fireEvent.pointerUp(document, { ...mouse, clientX: 300, clientY: 200 });
    });
    expect(page.run).not.toHaveBeenCalled();
  });
});

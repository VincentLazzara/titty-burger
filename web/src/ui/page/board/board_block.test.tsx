// @vitest-environment jsdom
// vitest:board, the board block's frame (WP-10.16, ADR-0013 §3; 14-verify finding 1; the user,
// 2026-11-29: "Get rid of organization bar"). The board is all canvas: no title bar, its title a
// small label inside it, and its controls on its one dock. Keys pressed anywhere on a board (its
// title, the height handle, the canvas) stay on the board, so the library's shortcuts on window
// (Delete to trash, F, E, P, the arrows that move the card selection) and the page's ⌘Z never act
// on what is behind it. The height handle still takes its arrows, and it keeps the height in the
// block's props.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Tooltip } from 'radix-ui';
import { createElement, useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Block, Page } from '@/core/page/model';
import type { PageEditor } from '@/core/page/editor';
import { BoardBlock } from '../blocks/BoardBlock';
import BoardStage, { type StageProps } from './BoardStage';
import { chromeVars } from './scene';

const run = vi.fn(async () => undefined);

// What BoardStage reaches for: the app's toast line, and Excalidraw's own API (a stand-in, so the
// test can tell its toast from the app's).
const { app, excalidraw, seen } = vi.hoisted(() => {
  const state = {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    width: 800,
    height: 480,
    offsetLeft: 0,
    offsetTop: 0,
    activeTool: { type: 'selection', locked: false, customType: null },
    selectedElementIds: {},
    selectedGroupIds: {},
    editingTextElement: null,
  };
  return {
    app: {
      notify: vi.fn(),
      account: { userId: 'u1', store: { rows: async () => [], row: async () => undefined } },
      library: {
        ready: false,
        index: { byId: new Map() },
        assets: new Map(),
        products: new Map(),
      },
      cache: {},
      local: {},
      organize: {},
      sync: { sync: async () => undefined },
    },
    excalidraw: {
      setToast: vi.fn(),
      getAppState: () => state,
      getSceneElements: () => [],
      getSceneElementsIncludingDeleted: () => [],
      updateScene: () => undefined,
      getFiles: () => ({}),
      addFiles: () => undefined,
      setActiveTool: () => undefined,
      refresh: () => undefined,
    },
    /** The props BoardStage last gave Excalidraw. */
    seen: { props: {} as Record<string, unknown> },
  };
});

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { IMMEDIATELY: 'IMMEDIATELY', NEVER: 'NEVER', EVENTUALLY: 'EVENTUALLY' },
  convertToExcalidrawElements: (x: unknown) => x,
  newElementWith: (e: object, p: object) => ({ ...e, ...p }),
  restoreElements: (x: unknown) => x,
  Excalidraw: (props: { excalidrawAPI: (api: unknown) => void; children?: ReactNode }) => {
    const { excalidrawAPI, children } = props;
    seen.props = props;
    useEffect(() => excalidrawAPI(excalidraw), [excalidrawAPI]);
    return createElement('div', { className: 'excalidraw', tabIndex: 0 }, children);
  },
}));
vi.mock('@/data/drafts', () => ({
  QuickNoteDraft: class {
    load = async () => null;
    rescue = () => undefined;
    keep = async () => undefined;
  },
}));

vi.mock('@dnd-kit/core', async (orig) => ({
  ...(await orig<typeof import('@dnd-kit/core')>()),
  useDndMonitor: () => undefined,
}));
vi.mock('@/ui/page/context', () => ({
  usePage: () => ({
    run,
    page: { boards: new Map() },
    style: {},
    fresh: null,
    clearFresh: () => undefined,
    whenPage: async () => true,
  }),
}));
vi.mock('@/ui/page/look', () => ({ pageLook: () => ({}) }));
vi.mock('@/ui/app/context', () => ({ useApp: () => app }));
vi.mock('@/ui/library/ui-state', () => ({ useUi: () => ({ openItem: () => undefined }) }));
vi.mock('@/ui/page/items/handlers', () => ({
  useItemHandlers: () => ({ selection: new Set() }),
}));
vi.mock('@/ui/page/dnd/state', () => ({ useDragState: () => ({ active: null }) }));
vi.mock('@/ui/page/board/ItemPicker', () => ({
  ItemPicker: ({ children }: { children: unknown }) => children,
}));

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  run.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const block = { id: '01920000-0000-7000-8000-0000000000b1', kind: 'board', props: {} } as Block;

function board() {
  return render(
    <Tooltip.Provider>
      <BoardBlock
        block={block}
        page={{} as Page}
        editor={{} as PageEditor}
        index={0}
        parent={null}
      />
    </Tooltip.Provider>,
  );
}

describe('keys on a board', () => {
  it('never reach the library or the page from its title or its height handle', () => {
    const onWindow = vi.fn();
    window.addEventListener('keydown', onWindow);
    try {
      board();
      const edge = screen.getByRole('separator', { name: 'Board height' });
      fireEvent.keyDown(edge, { key: 'ArrowDown' });
      // The handle took it: the board grows, and the height goes in the block's props.
      expect(run).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(edge, { key: 'ArrowLeft' });
      const title = screen.getByRole('textbox', { name: 'Whiteboard title' });
      for (const target of [edge, title]) {
        for (const key of ['Delete', 'Backspace', 'f', 'e', 'p', 'ArrowDown']) {
          fireEvent.keyDown(target, { key });
        }
        fireEvent.keyDown(target, { key: 'z', metaKey: true });
      }
      expect(onWindow).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindow);
    }
  });
});

describe('the frame', () => {
  it('has no title bar: the title is a label on the canvas, the controls are on the dock', () => {
    const { container } = board();
    expect(container.querySelector('.board-bar, header')).toBeNull();
    const label = container.querySelector('.board-stage > .board-title');
    expect(label?.querySelector('[aria-label="Whiteboard title"]')).not.toBeNull();
    // Nothing of the old bar is left in the frame: no Add, no Zoom to fit, no Full screen.
    for (const name of ['Add from collection', 'Zoom to fit', 'Open full screen']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('keeps a handle under its bottom edge that says what it does, in a few words', async () => {
    board();
    const edge = screen.getByRole('separator', { name: 'Board height' });
    expect(edge.getAttribute('aria-valuenow')).toBe('480');
    // Its tip, not the browser's title; the double-click is told to a screen reader.
    expect(edge.hasAttribute('title')).toBe(false);
    expect(edge.getAttribute('aria-description')).toBe('Double-click for the usual height');
    fireEvent.focus(edge);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Drag to resize');
  });
});

// Round 3 (2026-12-01, H2): the height pill was always under the board. It shows on hover of the
// board's bottom edge, and the keyboard still reaches it (Tab, then the arrows).
describe('the height handle on intent', () => {
  const css = readFileSync(join(import.meta.dirname, 'board.css'), 'utf8');
  /** The declarations of every rule whose selector list holds `selector`, in order. */
  const rules = (selector: string) => {
    const out: string[] = [];
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|\\n)\\s*${esc}\\s*[,{]`, 'g');
    for (let m = re.exec(css); m; m = re.exec(css)) {
      const open = css.indexOf('{', m.index);
      out.push(css.slice(open + 1, css.indexOf('}', open)));
    }
    return out;
  };

  it('shows on hover of the bottom edge, along all of it, and not on the board alone', () => {
    expect(rules('.board-resize-grip')[0]).toMatch(/opacity: 0;/);
    for (const shows of [
      '.board-resize:hover .board-resize-grip',
      '.board-resize:focus-visible .board-resize-grip',
      '.board-resize-live .board-resize-grip',
    ])
      expect(rules(shows).join(), shows).toMatch(/opacity: 1;/);
    // The edge is the board's width, under the frame, clear of the canvas.
    const edge = rules('.board-resize')[0];
    expect(edge).toMatch(/left: 0;/);
    expect(edge).toMatch(/right: 0;/);
    expect(edge).toMatch(/bottom: -17px;/);
    // The pointer over the board shows the dock, not the handle.
    expect(rules('.board:hover .board-resize-grip')).toEqual([]);
  });

  it('is in reach of the keyboard: one Tab stop that takes the arrows', () => {
    board();
    const edge = screen.getByRole('separator', { name: 'Board height' });
    expect(edge.tabIndex).toBe(0);
    fireEvent.keyDown(edge, { key: 'ArrowDown' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(edge.getAttribute('aria-valuenow')).toBe('520');
  });
});

// Round 3 (H2): on a phone the dock stood beside "Tap to edit the board". Until the board is tapped
// into, nothing of its chrome shows; after the tap, the dock does (a phone has no hover).
describe('a board on a touch screen', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  });

  it('shows its tools only after Tap to edit', () => {
    const { container } = board();
    const root = container.querySelector<HTMLElement>('.board')!;
    expect(root.hasAttribute('data-locked')).toBe(true);
    expect(root.hasAttribute('data-tools')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Tap to edit the board' }));
    expect(root.hasAttribute('data-locked')).toBe(false);
    expect(root.hasAttribute('data-tools')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Tap to edit the board' })).toBeNull();
  });
});

describe('a board loading', () => {
  it('draws no dock while it loads: the board shows no chrome at rest', () => {
    const { container } = board();
    expect(container.querySelector('.board-skeleton')).not.toBeNull();
    expect(container.querySelectorAll('.board-skeleton-tools, .board-skeleton span')).toHaveLength(
      0,
    );
  });

  // Round 2 (2026-11-29): the board's canvas starts to load within 1200 px of the library's main
  // scroller, not of the window. With the window as the root, the scroller's clip came first and
  // the margin never applied: a board loaded only once it was on screen (as media.tsx's pictures
  // did, vitest:picture_near).
  const observed = () => {
    const seen: { root: unknown; rootMargin?: string }[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(_cb: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
          seen.push({ root: options.root, rootMargin: options.rootMargin });
        }
        observe() {}
        disconnect() {}
      },
    );
    return seen;
  };

  it('starts to load within its margin of the main scroller that holds it', () => {
    const seen = observed();
    const scroller = document.body.appendChild(document.createElement('div'));
    scroller.className = 'main-scroll';
    try {
      render(
        <Tooltip.Provider>
          <BoardBlock
            block={block}
            page={{} as Page}
            editor={{} as PageEditor}
            index={0}
            parent={null}
          />
        </Tooltip.Provider>,
        { container: scroller.appendChild(document.createElement('div')) },
      );
      expect(seen).toEqual([{ root: scroller, rootMargin: '1200px' }]);
    } finally {
      cleanup();
      scroller.remove();
    }
  });

  it('counts the margin from the window outside the main scroller', () => {
    const seen = observed();
    board();
    expect(seen).toHaveLength(1);
    expect(seen[0].root ?? null).toBeNull();
    expect(seen[0].rootMargin).toBe('1200px');
  });
});

describe('what a board says', () => {
  const css = readFileSync(join(import.meta.dirname, 'board.css'), 'utf8');
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    if (at < 0) return '';
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  };

  it('sits above its bottom toolbars, not in the middle of the board over what it holds', () => {
    for (const selector of ['.board-chip-hint', '.board-toasts > [aria-live]']) {
      const r = rule(selector);
      expect(r, selector).toMatch(/bottom: var\(--board-chrome-bottom/);
      expect(r, selector).not.toMatch(/top: 50%/);
    }
    // Excalidraw's own toast never shows: its notices go to the app's (below).
    expect(rule('.board-canvas .excalidraw .Toast')).toMatch(/display: none/);
    // The room the toolbars take is measured (BoardStage) and handed to the stage.
    expect(chromeVars({ top: 84, right: 16, bottom: 64, left: 16 })).toEqual({
      '--board-chrome-top': '84px',
      '--board-chrome-bottom': '64px',
    });
  });
});

// Round 3 (2026-12-01, X1b): the board said what it refused in Excalidraw's own toast, a second
// style beside the app's. Its notices go through the app's toast line now (useApp().notify), in a
// few words. In full screen the board is in the top layer, over the app's toast line: there it
// shows the same toast inside itself.
describe("a board's notices", () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    app.notify.mockClear();
    excalidraw.setToast.mockClear();
  });

  const stageProps = (over: Partial<StageProps> = {}): StageProps => ({
    boardId: block.id,
    nodes: [],
    theme: 'light',
    view: null,
    full: false,
    active: true,
    write: async () => undefined,
    saveView: () => undefined,
    openItem: () => undefined,
    name: 'Sketches',
    pickerOpen: false,
    onPick: () => undefined,
    onToggleFull: () => undefined,
    onPassWheel: () => undefined,
    onReady: () => undefined,
    ...over,
  });

  /** A picture from the desktop, dropped on the board: what the web library never uploads. */
  const dropPicture = (on: Element) =>
    fireEvent.drop(on, {
      dataTransfer: {
        files: [new File(['x'], 'photo.png', { type: 'image/png' })],
        items: [{ kind: 'file' }],
        types: ['Files'],
        getData: () => '',
      },
    });

  it('a picture dropped from outside the library says so in the app’s toast, not Excalidraw’s', async () => {
    const { container } = render(
      <Tooltip.Provider>
        <BoardStage {...stageProps()} />
      </Tooltip.Provider>,
    );
    await act(async () => undefined);
    dropPicture(container.querySelector('.board-canvas')!);
    expect(app.notify).toHaveBeenCalledTimes(1);
    expect(app.notify.mock.calls[0][0]).toBe('Save the picture to Saver first');
    expect(excalidraw.setToast).not.toHaveBeenCalled();
  });

  it('in full screen, shows the same toast inside the board, which is over the app’s line', async () => {
    const { container } = render(
      <Tooltip.Provider>
        <BoardStage {...stageProps({ full: true })} />
      </Tooltip.Provider>,
    );
    await act(async () => undefined);
    dropPicture(container.querySelector('.board-canvas')!);
    expect(app.notify).not.toHaveBeenCalled();
    expect(excalidraw.setToast).not.toHaveBeenCalled();
    const toast = container.querySelector('.board-toasts [role="status"]');
    expect(toast?.textContent).toBe('Save the picture to Saver first');
  });

  it('lets go of what was selected when a press elsewhere on the page puts the board down', async () => {
    const updateScene = vi.spyOn(excalidraw, 'updateScene');
    const state = excalidraw.getAppState() as { selectedElementIds: Record<string, boolean> };
    const { rerender, container } = render(
      <Tooltip.Provider>
        <BoardStage {...stageProps({ active: true })} />
      </Tooltip.Provider>,
    );
    await act(async () => undefined);
    state.selectedElementIds = { a: true };
    const onChange = seen.props.onChange as (els: unknown[], s: unknown) => void;
    act(() => onChange([], { ...excalidraw.getAppState() }));
    // In use, with a selection: the canvas holds the dock open.
    expect(container.querySelector('.board-canvas')!.hasAttribute('data-tools')).toBe(true);
    updateScene.mockClear();
    rerender(
      <Tooltip.Provider>
        <BoardStage {...stageProps({ active: false })} />
      </Tooltip.Provider>,
    );
    expect(updateScene).toHaveBeenCalledWith(
      expect.objectContaining({
        appState: expect.objectContaining({ selectedElementIds: {}, selectedGroupIds: {} }),
      }),
    );
    // Put down, it holds nothing open, even before Excalidraw reports the selection gone.
    expect(container.querySelector('.board-canvas')!.hasAttribute('data-tools')).toBe(false);
    state.selectedElementIds = {};
    updateScene.mockRestore();
  });

  // Round 3 (found while testing the height handle): text pasted on a board was also taken by the
  // library's paste-to-capture (useCaptureDrop, on window), which put the text in the capture
  // field and moved the focus there. What is pasted on the board is the board's.
  it('keeps what is pasted on the board from the library’s paste-to-capture', async () => {
    const seenByWindow: boolean[] = [];
    const onWindow = (e: Event) => seenByWindow.push(e.defaultPrevented);
    window.addEventListener('paste', onWindow);
    try {
      const { container } = render(
        <Tooltip.Provider>
          <BoardStage {...stageProps()} />
        </Tooltip.Provider>,
      );
      await act(async () => undefined);
      const canvas = container.querySelector<HTMLElement>('.excalidraw')!;
      act(() => canvas.focus());
      const paste = (on: Element) =>
        fireEvent.paste(on, {
          clipboardData: { files: [], items: [], types: ['text/plain'], getData: () => 'Beach' },
        });
      paste(canvas);
      expect(seenByWindow).toEqual([true]);
      expect(app.notify).not.toHaveBeenCalled();
      // Typing in a text on the board keeps the field's own paste.
      const field = canvas.appendChild(document.createElement('textarea'));
      act(() => field.focus());
      paste(field);
      expect(seenByWindow).toEqual([true, false]);
    } finally {
      window.removeEventListener('paste', onWindow);
    }
  });

  it('hands a toast Excalidraw raises itself (a copy of styles, say) to the app’s line', async () => {
    const updateScene = vi.spyOn(excalidraw, 'updateScene');
    render(
      <Tooltip.Provider>
        <BoardStage {...stageProps()} />
      </Tooltip.Provider>,
    );
    await act(async () => undefined);
    const onChange = seen.props.onChange as (els: unknown[], s: unknown) => void;
    act(() => onChange([], { ...excalidraw.getAppState(), toast: { message: 'Copied styles.' } }));
    expect(app.notify).toHaveBeenCalledTimes(1);
    expect(app.notify.mock.calls[0][0]).toBe('Copied styles.');
    // Its own toast is cleared, so it never shows.
    expect(updateScene).toHaveBeenCalledWith(
      expect.objectContaining({ appState: expect.objectContaining({ toast: null }) }),
    );
    updateScene.mockRestore();
  });
});

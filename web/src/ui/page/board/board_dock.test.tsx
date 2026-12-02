// @vitest-environment jsdom
// vitest:board_dock, a whiteboard's one toolbar (the user, 2026-11-29: "Why do we have 2 toolbars
// and the main one is right in my fucking face … Make the icons pinned bottom / bottom right. Do we
// really need that many icons?? How many fucking add image buttons do we need"). The dock holds
// Select, Hand, Note, Column, Text, one Shape tile, Arrow, Draw and Eraser, then the one "Add from
// collection", the zoom (pressing it fits the board) and full screen; no lock, no "More tools".
// Each tile is named by its tool and carries its key, which its tip shows. A tile sets
// Excalidraw's tool (Note and Column as the board's own custom tools) and, clicked with the
// pointer, gives the canvas the focus back; the pressed tile follows the active tool whoever chose
// it, and renders only when it changes. The Shape tile holds the rectangle, ellipse, diamond and
// line and wears the one in use. A narrow board keeps five tiles and puts the rest in one menu.
// Excalidraw's own chrome (its menu, toolbar, panels, zoom and undo bars, library and hints) is
// hidden, and the dock sits at the board's bottom right, at the bottom middle on a narrow board.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TipProvider } from '@/ui/kit/popover';
import { boardChrome } from '../blocks/BoardBlock';
import {
  BoardDock,
  dockIntent,
  selectedOf,
  setTool,
  toolOf,
  useDockTool,
  type DockApi,
  type DockToolState,
} from './BoardDock';

afterEach(cleanup);

type Tool = { type: string; customType?: string | null; locked: boolean };

function fakeApi(start: Tool = { type: 'selection', locked: false }) {
  let tool = start;
  const setActiveTool = vi.fn((next: { type: string; customType?: string; locked?: boolean }) => {
    tool = { type: next.type, customType: next.customType ?? null, locked: next.locked ?? false };
  });
  const api = { setActiveTool, getAppState: () => ({ activeTool: tool }) } as unknown as DockApi;
  return { api, setActiveTool };
}

type Props = Partial<Parameters<typeof BoardDock>[0]> & { tool?: DockToolState };

function dock(props: Props = {}) {
  const onFocusCanvas = props.onFocusCanvas ?? vi.fn();
  const onPick = props.onPick ?? vi.fn();
  const onFit = props.onFit ?? vi.fn();
  const onToggleFull = 'onToggleFull' in props ? props.onToggleFull : vi.fn();
  const view = render(
    <TipProvider>
      <BoardDock
        api={props.api === undefined ? fakeApi().api : props.api}
        tool={props.tool ?? { type: 'selection', locked: false }}
        name={props.name}
        pickerOpen={props.pickerOpen}
        compact={props.compact}
        zoom={'zoom' in props ? props.zoom : 64}
        full={props.full}
        onFocusCanvas={onFocusCanvas}
        onPick={onPick}
        onFit={onFit}
        onToggleFull={onToggleFull}
        tipContainer={null}
      />
    </TipProvider>,
  );
  return { ...view, onFocusCanvas, onPick, onFit, onToggleFull };
}

const names = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));

describe('the board dock', () => {
  it('is one toolbar of the essentials: the tools, one Add from collection, the zoom, full screen', () => {
    dock({ name: 'Sketches' });
    const bar = screen.getByRole('toolbar', { name: 'Tools for Sketches' });
    expect(bar.classList.contains('board-dock')).toBe(true);
    expect(names()).toEqual([
      'Select',
      'Hand',
      'Note',
      'Column',
      'Text',
      'Shape',
      'Arrow',
      'Draw',
      'Eraser',
      'Add from collection',
      'Zoom 64%, zoom to fit',
      'Open full screen',
    ]);
    // Each tool's key, as its tip shows it.
    const keys = screen.getAllByRole('button').map((b) => b.getAttribute('aria-keyshortcuts'));
    expect(keys).toEqual(['V', 'H', 'N', 'C', 'T', null, 'A', 'P', 'E', null, 'Shift+1', null]);
    // No lock, no "More tools", no undo: the keys do those.
    expect(names()).not.toContain('Keep the tool after drawing');
    expect(screen.getAllByRole('button', { name: 'Add from collection' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /zoom to fit/ }).textContent).toBe('64%');
  });

  it('shows a tile’s name and its key in its tip', async () => {
    dock();
    const note = screen.getByRole('button', { name: 'Note' });
    act(() => {
      fireEvent.focus(note);
    });
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toBe('NoteN');
  });

  it('sets the tool a tile names (Note and Column as the board’s own), focusing the canvas after a pointer click', () => {
    const { api, setActiveTool } = fakeApi();
    const { onFocusCanvas } = dock({ api });
    fireEvent.click(screen.getByRole('button', { name: 'Note' }), { detail: 1 });
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'custom', customType: 'note' });
    fireEvent.click(screen.getByRole('button', { name: 'Column' }), { detail: 1 });
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'custom', customType: 'column' });
    fireEvent.click(screen.getByRole('button', { name: 'Hand' }), { detail: 1 });
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'hand' });
    expect(onFocusCanvas).toHaveBeenCalledTimes(3);
    // From the keyboard (no pointer: detail 0) the focus stays on the dock.
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }), { detail: 0 });
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'freedraw' });
    expect(onFocusCanvas).toHaveBeenCalledTimes(3);
  });

  it('presses the active tool, the board’s own ones too', () => {
    dock({ tool: { type: 'note', locked: false } });
    const pressed = screen
      .getAllByRole('button')
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.getAttribute('aria-label'));
    expect(pressed).toEqual(['Note']);
  });

  it('holds the shapes in one tile, which wears the shape in use', async () => {
    const { api, setActiveTool } = fakeApi();
    const { rerender } = dock({ api });
    const shape = screen.getByRole('button', { name: 'Shape' });
    expect(shape.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.keyDown(shape, { key: 'Enter' });
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual([
      'RectangleR',
      'EllipseO',
      'DiamondD',
      'LineL',
    ]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Ellipse/ }));
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'ellipse' });
    rerender(
      <TipProvider>
        <BoardDock
          api={api}
          tool={{ type: 'ellipse', locked: false }}
          onFocusCanvas={() => undefined}
          onPick={() => undefined}
          tipContainer={null}
        />
      </TipProvider>,
    );
    const on = screen.getByRole('button', { name: 'Shape' });
    expect(on.hasAttribute('data-active')).toBe(true);
    expect(on.querySelector('svg')?.getAttribute('class')).toMatch(/lucide-circle/);
  });

  it('opens the picker over its rose tile, and says whether it is open', () => {
    const { onPick } = dock({ pickerOpen: true });
    const add = screen.getByRole('button', { name: 'Add from collection' });
    expect(add.getAttribute('data-tone')).toBe('more');
    expect(add.getAttribute('aria-haspopup')).toBe('dialog');
    expect(add.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(add, { detail: 1 });
    expect(onPick).toHaveBeenCalledWith(add);
  });

  it('fits the board from the zoom, and goes full screen and back', () => {
    const { onFit, onToggleFull, rerender } = dock();
    fireEvent.click(screen.getByRole('button', { name: /zoom to fit/ }), { detail: 1 });
    expect(onFit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open full screen' }), { detail: 1 });
    expect(onToggleFull).toHaveBeenCalledTimes(1);
    rerender(
      <TipProvider>
        <BoardDock
          api={fakeApi().api}
          tool={{ type: 'selection', locked: false }}
          full
          onFocusCanvas={() => undefined}
          onPick={() => undefined}
          onToggleFull={onToggleFull}
          tipContainer={null}
        />
      </TipProvider>,
    );
    const exit = screen.getByRole('button', { name: 'Exit full screen' });
    expect(exit.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps Enter and Space on the dock, and lets the tool keys through to Excalidraw', () => {
    const onKey = vi.fn();
    render(
      <TipProvider>
        <div onKeyDown={(e) => onKey(e.key)}>
          <BoardDock
            api={fakeApi().api}
            tool={{ type: 'selection', locked: false }}
            onFocusCanvas={() => undefined}
            onPick={() => undefined}
            tipContainer={null}
          />
        </div>
      </TipProvider>,
    );
    const tile = screen.getByRole('button', { name: 'Select' });
    for (const key of ['Enter', ' ', 'r']) fireEvent.keyDown(tile, { key });
    expect(onKey.mock.calls).toEqual([['r']]);
  });

  it('waits for Excalidraw: no API, no tool to set', () => {
    dock({ api: null, onToggleFull: undefined });
    expect(screen.getAllByRole('button').every((b) => (b as HTMLButtonElement).disabled)).toBe(
      true,
    );
  });
});

describe('the board dock on a narrow board', () => {
  it('keeps five tiles and one menu with the rest', async () => {
    const { api, setActiveTool } = fakeApi();
    dock({ api, compact: true, zoom: undefined });
    expect(names()).toEqual([
      'Select',
      'Hand',
      'Note',
      'Text',
      'Draw',
      'More tools',
      'Add from collection',
      'Open full screen',
    ]);
    fireEvent.keyDown(screen.getByRole('button', { name: 'More tools' }), { key: 'Enter' });
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual([
      'ColumnC',
      'RectangleR',
      'EllipseO',
      'DiamondD',
      'LineL',
      'ArrowA',
      'EraserE',
    ]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Column/ }));
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'custom', customType: 'column' });
  });
});

describe('the active tool', () => {
  it('follows the app state Excalidraw reports, rendering only on a change', () => {
    let renders = 0;
    let see: ((s: { activeTool: unknown }) => void) | null = null;
    function Probe() {
      const [tool, seeTool] = useDockTool();
      renders += 1;
      see = seeTool as never;
      return <span data-testid="tool">{tool.type}</span>;
    }
    render(<Probe />);
    const at = (t: Partial<Tool>) => ({ activeTool: { locked: false, customType: null, ...t } });
    act(() => see!(at({ type: 'selection' })));
    expect(renders).toBe(1);
    act(() => see!(at({ type: 'custom', customType: 'note' })));
    expect(screen.getByTestId('tool').textContent).toBe('note');
    act(() => see!(at({ type: 'custom', customType: 'note' })));
    expect(renders).toBe(2);
  });

  it('reads a custom tool by its own name', () => {
    const at = (activeTool: Tool) => toolOf({ activeTool } as never);
    expect(at({ type: 'custom', customType: 'column', locked: false })).toEqual({
      type: 'column',
      locked: false,
    });
    expect(at({ type: 'text', customType: null, locked: true })).toEqual({
      type: 'text',
      locked: true,
    });
  });

  it('sets the board’s own tools as custom tools and Excalidraw’s by type', () => {
    const { api, setActiveTool } = fakeApi();
    setTool(api, 'column');
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'custom', customType: 'column' });
    setTool(api, 'diamond');
    expect(setActiveTool).toHaveBeenLastCalledWith({ type: 'diamond' });
  });
});

describe("Excalidraw's own chrome", () => {
  const css = readFileSync(join(import.meta.dirname, 'board.css'), 'utf8');
  /** The declarations of the rule whose selector list includes `selector`. */
  const rule = (selector: string) => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const at = css.search(new RegExp(`(^|\\n)${esc}\\s*[,{]`));
    if (at < 0) return '';
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  };

  it('is hidden: its menu, toolbar, panels, zoom and undo bars, library and hints', () => {
    for (const selector of [
      '.board-canvas .excalidraw .layer-ui__wrapper',
      '.board-canvas .excalidraw .App-top-bar',
      '.board-canvas .excalidraw .App-bottom-bar',
      '.board-canvas .excalidraw .mobile-misc-tools-container',
      '.board-canvas .excalidraw .default-sidebar-trigger',
      '.board-canvas .excalidraw .sidebar',
      '.board-canvas .excalidraw .HintViewer',
    ]) {
      expect(rule(selector), selector).toMatch(/display: none/);
    }
  });

  it('gives way to the dock at the bottom right, and the bottom middle on a narrow board', () => {
    const d = rule('.board-canvas .board-dock');
    expect(d).toMatch(/right: 12px/);
    expect(d).toMatch(/bottom: 12px/);
    expect(css).toMatch(
      /@container board \(max-width: 639px\) \{\s*\.board-canvas \.board-dock \{[^}]*left: 50%/,
    );
  });
});

// Round 3 (2026-12-01, H2): the dock that replaced the three toolbars was itself on whenever the
// board was on screen, and on a phone beside "Tap to edit the board". The user, of the toolbar on
// 2026-11-29: "right in my face"; of quick buttons on 2026-12-01: "Not on by default". At rest the
// board shows its drawing only; the dock comes when the user reaches for the board.
describe('the dock on intent', () => {
  const css = readFileSync(join(import.meta.dirname, 'board.css'), 'utf8');
  /** Every rule whose selector list holds `selector`, in the file's order (the cascade's). */
  const rules = (selector: string) => {
    const out: { at: number; body: string }[] = [];
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|\\n)\\s*${esc}\\s*[,{]`, 'g');
    for (let m = re.exec(css); m; m = re.exec(css)) {
      const open = css.indexOf('{', m.index);
      out.push({ at: m.index, body: css.slice(open + 1, css.indexOf('}', open)) });
    }
    return out;
  };
  const opacity = (selector: string) =>
    rules(selector)
      .map((r) => /opacity:\s*([\d.]+)/.exec(r.body)?.[1])
      .filter(Boolean);

  it('is hidden at rest, yet keeps its keys and its place: faded, not removed', () => {
    const rest = rules('.board-canvas .board-dock')[0].body;
    expect(rest).toMatch(/opacity: 0;/);
    // Still in the Tab order and still where the board leaves room for it (fitView measures it).
    expect(rest).not.toMatch(/visibility: hidden|display: none|pointer-events: none/);
  });

  it('shows while the pointer is over the board or the focus is in it', () => {
    expect(opacity('.board-shell:hover .board-dock')).toEqual(['1']);
    expect(opacity('.board-shell:focus-within .board-dock')).toEqual(['1']);
  });

  it('shows while a tool other than Select is on, or something is selected', () => {
    const at = (type: string, selected = false) =>
      dockIntent({ tool: { type, locked: false }, selected });
    expect(at('selection')).toBe(false);
    expect(at('selection', true)).toBe(true);
    for (const type of ['note', 'column', 'freedraw', 'rectangle', 'text', 'hand', 'eraser'])
      expect(at(type), type).toBe(true);
    // What Excalidraw reports: a selection, or a text being typed.
    const seen = (s: Partial<Parameters<typeof selectedOf>[0]>) =>
      selectedOf({ selectedElementIds: {}, editingTextElement: null, ...s } as never);
    expect(seen({})).toBe(false);
    expect(seen({ selectedElementIds: { a: true } as never })).toBe(true);
    expect(seen({ selectedElementIds: { a: false } as never })).toBe(false);
    expect(seen({ editingTextElement: { id: 't' } as never })).toBe(true);
    // BoardStage and BoardBlock mark the board with data-tools; the dock shows.
    expect(opacity('.board-canvas[data-tools] .board-dock')).toEqual(['1']);
    expect(opacity('.board[data-tools] .board-dock')).toEqual(['1']);
  });

  it('on a touch screen, shows only once the board is tapped into, whatever else holds', () => {
    // Before "Tap to edit": nothing of the board's chrome, even with a selection left on it.
    expect(boardChrome({ coarse: true, active: false, full: false, picker: false })).toEqual({
      tools: false,
      locked: true,
    });
    // After it: the dock, though no pointer hovers.
    expect(boardChrome({ coarse: true, active: true, full: false, picker: false })).toEqual({
      tools: true,
      locked: false,
    });
    // A mouse: hover and focus do it (CSS); the picker and full screen hold it open.
    expect(boardChrome({ coarse: false, active: true, full: false, picker: false })).toEqual({
      tools: false,
      locked: false,
    });
    expect(boardChrome({ coarse: false, active: false, full: false, picker: true }).tools).toBe(
      true,
    );
    expect(boardChrome({ coarse: true, active: false, full: true, picker: false })).toEqual({
      tools: true,
      locked: false,
    });
    // The locked rule hides it and comes after every rule that shows it.
    const locked = rules('.board[data-locked] .board-dock');
    expect(locked.map((r) => /opacity:\s*0;/.test(r.body))).toEqual([true]);
    for (const shows of [
      '.board-shell:hover .board-dock',
      '.board-shell:focus-within .board-dock',
      '.board-canvas[data-tools] .board-dock',
      '.board[data-tools] .board-dock',
    ])
      expect(rules(shows)[0].at, shows).toBeLessThan(locked[0].at);
  });
});

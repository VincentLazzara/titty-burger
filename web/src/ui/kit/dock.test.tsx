// @vitest-environment jsdom
// vitest:dock: the docks every editor and the library share. A tool dock is a labelled toolbar
// (never a nav landmark) of buttons named by their labels, pressed state only on tools that
// toggle, the overflow tile in its own tone, and arrows along it that walk its enabled tiles;
// separators turn with the dock; the app dock's tiles carry their label as their name and show it
// in the same Tip as the tool dock (no label pill of their own); a toolbar app dock is a <div>
// (ARIA allows no toolbar on a <nav>) with the same arrows; a toolbar dock is one Tab stop with a
// roving tab index that remembers the last tile focused and moves on when that tile goes; both
// docks share one calm hover (no lift, no growth); a dock asked for its height keeps it in a CSS
// variable while it is up; disabled tiles do nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Pencil, Plus, Shapes, Trash2, Type } from 'lucide-react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDock, AppDockCount, AppDockItem, DockSeparator, DockTool, ToolDock } from './dock';
import { TipProvider } from './popover';

afterEach(cleanup);

describe('ToolDock', () => {
  it('is a labelled toolbar of named buttons, pressed only when the tool toggles', () => {
    render(
      <TipProvider>
        <ToolDock label="Page tools">
          <DockTool icon={Pencil} label="Draw" active onClick={() => undefined} />
          <DockTool icon={Type} label="Text" active={false} onClick={() => undefined} />
          <DockSeparator />
          <DockTool icon={Plus} label="Add" onClick={() => undefined} />
          <DockTool icon={Shapes} label="All tools" tone="more" onClick={() => undefined} />
        </ToolDock>
      </TipProvider>,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    const bar = screen.getByRole('toolbar', { name: 'Page tools' });
    expect(bar.tagName).toBe('DIV');
    expect(bar.getAttribute('data-orientation')).toBe('vertical');
    expect(bar.getAttribute('aria-orientation')).toBe('vertical');
    expect(screen.getByRole('button', { name: 'Draw' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Text' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Add' }).hasAttribute('aria-pressed')).toBe(false);
    expect(screen.getByRole('button', { name: 'All tools' }).getAttribute('data-tone')).toBe(
      'more',
    );
    expect(screen.getAllByRole('button').every((b) => b.getAttribute('type') === 'button')).toBe(
      true,
    );
    expect(screen.getAllByRole('button').some((b) => b.hasAttribute('title'))).toBe(false);
  });

  it('turns its separators across the dock', () => {
    render(
      <TipProvider>
        <ToolDock label="Vertical">
          <DockSeparator />
        </ToolDock>
        <ToolDock label="Horizontal" orientation="horizontal" tipSide="bottom">
          <DockSeparator />
        </ToolDock>
      </TipProvider>,
    );
    expect(screen.getAllByRole('separator').map((s) => s.getAttribute('aria-orientation'))).toEqual(
      ['horizontal', 'vertical'],
    );
    expect(
      screen.getByRole('toolbar', { name: 'Horizontal' }).getAttribute('data-orientation'),
    ).toBe('horizontal');
  });

  it('runs a tool on click, passes its data attributes and ref, and does nothing when disabled', () => {
    const onDraw = vi.fn();
    const onErase = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      <TipProvider>
        <ToolDock label="Tools">
          <DockTool ref={ref} icon={Pencil} label="Draw" data-tool="draw" onClick={onDraw} />
          <DockTool icon={Trash2} label="Erase" disabled onClick={onErase} />
        </ToolDock>
      </TipProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Erase' }));
    expect(onDraw).toHaveBeenCalledTimes(1);
    expect(onErase).not.toHaveBeenCalled();
    expect(ref.current?.getAttribute('data-tool')).toBe('draw');
    expect((screen.getByRole('button', { name: 'Erase' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('walks its enabled tiles with the arrows along it, and keeps those keys', () => {
    const onKey = vi.fn();
    render(
      <TipProvider>
        <div onKeyDown={(e) => onKey(e.key)}>
          <ToolDock label="Tools">
            <DockTool icon={Pencil} label="Draw" />
            <DockTool icon={Trash2} label="Erase" disabled />
            <DockSeparator />
            <DockTool icon={Type} label="Text" />
            <DockTool icon={Plus} label="Add" />
          </ToolDock>
        </div>
      </TipProvider>,
    );
    const tile = (name: string) => screen.getByRole('button', { name });
    tile('Draw').focus();
    // Vertical: down and up, past the disabled tile, wrapping at the ends.
    fireEvent.keyDown(tile('Draw'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tile('Text'));
    fireEvent.keyDown(tile('Text'), { key: 'End' });
    expect(document.activeElement).toBe(tile('Add'));
    fireEvent.keyDown(tile('Add'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tile('Draw'));
    fireEvent.keyDown(tile('Draw'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(tile('Add'));
    fireEvent.keyDown(tile('Add'), { key: 'Home' });
    expect(document.activeElement).toBe(tile('Draw'));
    expect(onKey).not.toHaveBeenCalled();
    // Across a vertical dock, and with a modifier, the keys are not the dock's.
    fireEvent.keyDown(tile('Draw'), { key: 'ArrowRight' });
    fireEvent.keyDown(tile('Draw'), { key: 'ArrowDown', altKey: true });
    expect(document.activeElement).toBe(tile('Draw'));
    expect(onKey.mock.calls).toEqual([['ArrowRight'], ['ArrowDown']]);
  });
});

describe('AppDock', () => {
  it('names each tile by its label, with the badge hidden from the name and no pill', () => {
    const onAdd = vi.fn();
    const onDelete = vi.fn();
    render(
      <AppDock label="Library actions">
        <AppDockCount>12 selected</AppDockCount>
        <AppDockItem icon={Plus} label="New" tone="accent" badge={3} onClick={onAdd} />
        <AppDockItem icon={Pencil} label="Edit" active={false} onClick={() => undefined} />
        <AppDockItem icon={Trash2} label="Delete" tone="danger" disabled onClick={onDelete} />
      </AppDock>,
    );
    // Without a role, a nav.
    expect(screen.getByRole('navigation', { name: 'Library actions' }).tagName).toBe('NAV');
    expect(screen.getByText('12 selected').className).toContain('dock-count');
    const add = screen.getByRole('button', { name: 'New' });
    expect(add.getAttribute('data-tone')).toBe('accent');
    expect(add.hasAttribute('aria-pressed')).toBe(false);
    expect(add.querySelector('.dock-badge')?.textContent).toBe('3');
    expect(screen.getByRole('button', { name: 'Edit' }).getAttribute('aria-pressed')).toBe('false');
    // The name shows in the app's Tip, as on the tool dock: no label pill of its own.
    expect(document.querySelector('.dock-app-label')).toBeNull();
    expect(screen.queryByText('New')).toBeNull();
    fireEvent.click(add);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('as a nav, keeps every enabled tile a tab stop', () => {
    render(
      <AppDock label="Actions">
        <AppDockItem icon={Plus} label="New" onClick={() => undefined} />
        <AppDockItem icon={Trash2} label="Delete" disabled onClick={() => undefined} />
      </AppDock>,
    );
    const add = screen.getByRole('button', { name: 'New' });
    add.focus();
    expect(document.activeElement).toBe(add);
    expect(add.tabIndex).toBe(0);
    expect(add.tagName).toBe('BUTTON');
  });

  it('is a <div> toolbar when asked, with the arrows across it', () => {
    const onKey = vi.fn();
    render(
      <div onKeyDown={(e) => onKey(e.key)}>
        <AppDock role="toolbar" label="Selection">
          <AppDockCount>2 selected</AppDockCount>
          <AppDockItem icon={Plus} label="New" />
          <AppDockItem icon={Pencil} label="Edit" />
        </AppDock>
      </div>,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    expect(bar.tagName).toBe('DIV');
    expect(bar.getAttribute('aria-orientation')).toBe('horizontal');
    const add = screen.getByRole('button', { name: 'New' });
    add.focus();
    fireEvent.keyDown(add, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(add);
    expect(onKey).not.toHaveBeenCalled();
  });

  it('keeps its height in the CSS variable it is given while it is up', () => {
    const root = document.documentElement;
    const { unmount } = render(
      <AppDock role="toolbar" label="Selection" heightVar="--test-dock-h">
        <AppDockItem icon={Plus} label="New" />
      </AppDock>,
    );
    // jsdom lays nothing out: the height is 0, but it is there.
    expect(root.style.getPropertyValue('--test-dock-h')).toBe('0px');
    unmount();
    expect(root.style.getPropertyValue('--test-dock-h')).toBe('');
  });

  it('draws a tile as on, without a pressed state, for an action named by its state', () => {
    render(
      <AppDock role="toolbar" label="Actions">
        <AppDockItem icon={Plus} label="Mark as unread" on />
        <AppDockItem icon={Pencil} label="Mark as read" on={false} />
      </AppDock>,
    );
    const unread = screen.getByRole('button', { name: 'Mark as unread' });
    expect(unread.hasAttribute('data-active')).toBe(true);
    expect(unread.hasAttribute('aria-pressed')).toBe(false);
    expect(screen.getByRole('button', { name: 'Mark as read' }).hasAttribute('data-active')).toBe(
      false,
    );
  });
});

describe('the docks’ one tab stop', () => {
  it('gives the tool dock one tab stop, remembered, past disabled tiles', () => {
    render(
      <TipProvider>
        <ToolDock label="Tools">
          <DockTool icon={Trash2} label="Erase" disabled />
          <DockTool icon={Pencil} label="Draw" />
          <DockTool icon={Type} label="Text" />
          <DockTool icon={Plus} label="Add" />
        </ToolDock>
      </TipProvider>,
    );
    const tile = (name: string) => screen.getByRole('button', { name });
    const stops = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.tabIndex === 0)
        .map((b) => b.getAttribute('aria-label'));
    // The first enabled tile holds the stop.
    expect(stops()).toEqual(['Draw']);
    tile('Draw').focus();
    fireEvent.keyDown(tile('Draw'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tile('Text'));
    expect(stops()).toEqual(['Text']);
    // Tabbing away and back lands where the user left it: the stop stays on Text.
    tile('Text').blur();
    expect(stops()).toEqual(['Text']);
  });

  it('moves the stop on when its tile goes or is disabled', async () => {
    function Dock({ text, addOff }: { text: boolean; addOff?: boolean }) {
      return (
        <AppDock role="toolbar" label="Selection">
          <AppDockCount>2 of 3 selected</AppDockCount>
          <AppDockItem icon={Pencil} label="Draw" />
          {text && <AppDockItem icon={Type} label="Text" />}
          <AppDockItem icon={Plus} label="Add" disabled={addOff} />
        </AppDock>
      );
    }
    const { rerender } = render(<Dock text />);
    const stops = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.tabIndex === 0)
        .map((b) => b.getAttribute('aria-label'));
    screen.getByRole('button', { name: 'Text' }).focus();
    expect(stops()).toEqual(['Text']);
    rerender(<Dock text={false} />);
    expect(stops()).toEqual(['Draw']);
    screen.getByRole('button', { name: 'Add' }).focus();
    expect(stops()).toEqual(['Add']);
    rerender(<Dock text={false} addOff />);
    await act(async () => undefined);
    expect(stops()).toEqual(['Draw']);
  });
});

describe('the docks’ one look', () => {
  const css = readFileSync(join(import.meta.dirname, '../../styles/dock.css'), 'utf8');

  it('has one calm hover for both docks: no lift, no growth, no label pill', () => {
    expect(css).not.toMatch(/translateY\(-8px\)/);
    expect(css).not.toMatch(/scale\(1\.(1|25)\)/);
    expect(css).not.toContain('.dock-app-label');
    expect(css).toMatch(
      /\.dock-tile:not\(:disabled\):hover \{\s*background: var\(--dock-tile-hover\);/,
    );
  });

  it('draws Trash as a red icon on a neutral tile', () => {
    const danger = css.match(/\.dock-tile\[data-tone='danger'\] \{([^}]*)\}/)?.[1] ?? '';
    expect(danger).toContain('color: var(--danger)');
    expect(danger).not.toContain('background');
  });
});

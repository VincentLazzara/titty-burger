// @vitest-environment jsdom
// vitest:page_dock: the block dock is a place where nothing drops only while it shows. Hidden
// under the open inspector it takes nothing, so its empty column in a wide window's gutter drops
// at the nearest gap like the rest of the gutter. The drag and drop itself is stubbed; PageDnd's
// own tests cover where things land. Where it stands (design review, 2026-11-13): in the gutter
// where there is room, in room the document gives up from 880 px of page (so a 1440 or 1512 px
// laptop with the sidebar open has it), else nowhere; it sticks in the middle of the window and
// fits in it; it takes the page's own colors.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TipProvider } from '@/ui/kit/popover';
import { PageContext, type PageContextValue } from './context';
import { lookTheme, pageLook } from './look';
import { dockRoom, PageDock } from './PageDock';
import type { PageStyle } from '@/core/page/style';

const droppable = vi.hoisted(() => vi.fn<(args: { id: string; disabled?: boolean }) => void>());
vi.mock('@dnd-kit/core', () => ({
  useDroppable: (args: { id: string; disabled?: boolean }) => {
    droppable(args);
    return { setNodeRef: () => undefined };
  },
}));

afterEach(() => {
  cleanup();
  droppable.mockClear();
});

function view(open: boolean) {
  const page = {
    insert: vi.fn(),
    inspector: { open, show: vi.fn() },
  } as unknown as PageContextValue;
  return (
    <PageContext.Provider value={page}>
      <TipProvider>
        <PageDock />
      </TipProvider>
    </PageContext.Provider>
  );
}

describe('the block dock as a drop zone', () => {
  it('takes nothing while it shows, and is no drop zone while it is hidden', () => {
    const { rerender, container } = render(view(false));
    expect(droppable).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'page-dock', disabled: false }),
    );
    rerender(view(true));
    expect(container.querySelector('[data-page-dock]')?.hasAttribute('data-hidden')).toBe(true);
    expect(droppable).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'page-dock', disabled: true }),
    );
  });
});

describe('where the block dock stands', () => {
  it('stands in the gutter where there is room, in room the page makes from 880 px, else nowhere', () => {
    // The page lane on a 1920 window with the sidebar open, and on 1512 and 1440 laptops.
    expect(dockRoom(1560, false)).toBe('gutter');
    expect(dockRoom(1264, false)).toBe('gutter');
    expect(dockRoom(1168, false)).toBe('reserve');
    expect(dockRoom(1100, false)).toBe('reserve');
    // A wide page needs a wider gutter; a tablet has no dock.
    expect(dockRoom(1560, true)).toBe('reserve');
    expect(dockRoom(1664, true)).toBe('gutter');
    expect(dockRoom(879, false)).toBe('none');
  });

  it('marks the page root with it, and the document gives up the dock’s width there', () => {
    const { container, unmount } = render(<div className="page-root">{view(false)}</div>);
    const root = container.querySelector<HTMLElement>('.page-root')!;
    // jsdom lays nothing out: a lane 0 px wide has no room.
    expect(root.dataset.dock).toBe('none');
    unmount();
    expect(root.dataset.dock).toBeUndefined();
    const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
    expect(css).toMatch(
      /\.page-root\[data-dock='reserve'\]:not\(\[data-inspector\]\) > \.page-doc \{\s*max-width: min\(var\(--page-dock-doc\), calc\(100% - var\(--page-dock-room\)\)\);/,
    );
    // Against the window: in its middle, never closer than 16 px to its top, never taller than it.
    const stick = css.match(/\n\.page-dock-stick \{([^}]*)\}/)?.[1] ?? '';
    expect(stick).toMatch(/position: sticky;/);
    expect(stick).toMatch(/top: max\(16px, calc\(50dvh - var\(--page-dock-h\) \/ 2\)\);/);
    expect(stick).toMatch(/max-height: calc\(100dvh - 32px\);/);
    expect(css).not.toMatch(/@container page-dock \(min-width: 1296px\)/);
  });

  it('takes the page’s own colors, and the library’s on a page that keeps them', () => {
    const light = lookTheme(
      pageLook({
        docColor: '#fbf8f1',
        dark: false,
        font: 'default',
        spacing: 'regular',
        texture: 'none',
        backdrop: { kind: 'none' },
      } as unknown as PageStyle),
    );
    const page = {
      insert: vi.fn(),
      inspector: { open: false, show: vi.fn() },
    } as unknown as PageContextValue;
    const { container } = render(
      <PageContext.Provider value={page}>
        <TipProvider>
          <PageDock theme={light} />
        </TipProvider>
      </PageContext.Provider>,
    );
    const lane = container.querySelector<HTMLElement>('.page-dock-lane')!;
    expect(lane.hasAttribute('data-page-theme')).toBe(true);
    expect(lane.getAttribute('data-colors')).toBe('light');
    expect(lane.style.getPropertyValue('--page-doc')).toBe('#fbf8f1');
    expect(
      lookTheme(
        pageLook({
          font: 'default',
          spacing: 'regular',
          texture: 'none',
          backdrop: { kind: 'none' },
        } as unknown as PageStyle),
      ),
    ).toBeNull();
  });
});

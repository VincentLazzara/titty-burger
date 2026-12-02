// @vitest-environment jsdom
// vitest:popover (WP-10.79, x1-kit; the user, 2026-12-01: "Utilize less text, more tooltips on
// hover, with 1 sentence max. Ideally a few words."). Tip is a small pill with one arrow and a
// few words on one line: it never wraps, a long label is cut at 240 px, and in dev a label over
// four words warns. Hovering from one tip to the next skips the wait. PopoverContent is a compact
// panel whose PopoverTitle and PopoverDescription name and describe it for a screen reader.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  Tip,
  TipProvider,
} from './popover';

beforeEach(() => {
  // Radix sizes the arrow with a ResizeObserver, which jsdom lacks.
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The tip's visible pill (Radix also renders a hidden copy with role=tooltip for readers). */
const pill = () =>
  document.querySelector<HTMLElement>('[data-radix-popper-content-wrapper] > [data-tip]');

async function openByFocus(name: string) {
  await act(async () => {
    fireEvent.focus(screen.getByRole('button', { name }));
  });
}

describe('Tip', () => {
  it('draws one arrow, in the pill colour', async () => {
    render(
      <TipProvider>
        <Tip label="Add to library">
          <button type="button">Add</button>
        </Tip>
      </TipProvider>,
    );
    await openByFocus('Add');
    expect(screen.getByRole('tooltip').textContent).toBe('Add to library');
    const arrows = document.querySelectorAll('[data-radix-popper-content-wrapper] svg');
    expect(arrows).toHaveLength(1);
    expect(arrows[0].getAttribute('class')).toContain('fill-(--tip-bg)');
  });

  it('is a pill on one line, cut at 240 px, in the tip tokens', async () => {
    render(
      <TipProvider>
        <Tip label="Fold the sidebar" shortcut="⌘\">
          <button type="button">Fold</button>
        </Tip>
      </TipProvider>,
    );
    await openByFocus('Fold');
    const el = pill();
    expect(el).not.toBeNull();
    const cls = el!.className;
    for (const c of [
      'rounded-full',
      'px-2.5',
      'py-[3px]',
      'text-[11.5px]',
      'whitespace-nowrap',
      'max-w-[240px]',
      'bg-(--tip-bg)',
      'text-(--tip-ink)',
    ])
      expect(cls, c).toContain(c);
    expect(cls).not.toMatch(/max-w-\[280px\]|rounded-lg/);
    // The label truncates; the key hint stays whole after it.
    const label = el!.querySelector('[data-tip-label]');
    expect(label?.className).toContain('truncate');
    expect(label?.textContent).toBe('Fold the sidebar');
    expect(el!.querySelector('kbd')?.className).toContain('shrink-0');
  });

  it('warns in dev for a label over four words, once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <TipProvider>
        <Tip label="Moves the item to Trash">
          <button type="button">A</button>
        </Tip>
        <Tip label="Move to Trash">
          <button type="button">B</button>
        </Tip>
        <Tip label="Moves the item to Trash">
          <button type="button">C</button>
        </Tip>
      </TipProvider>,
    );
    const said = warn.mock.calls.map((c) => String(c[0]));
    expect(said.filter((s) => s.includes('Moves the item to Trash'))).toHaveLength(1);
    expect(said.some((s) => s.includes('Move to Trash'))).toBe(false);
  });

  it('opens after 400 ms; the next opens at once within 200 ms of a close, not after', async () => {
    vi.useFakeTimers();
    render(
      <TipProvider>
        {['1', '2', '3'].map((n) => (
          <Tip key={n} label={`Tip ${n}`}>
            <button type="button">{n}</button>
          </Tip>
        ))}
      </TipProvider>,
    );
    const hover = (name: string) =>
      fireEvent.pointerMove(screen.getByRole('button', { name }), { pointerType: 'mouse' });
    const wait = (ms: number) =>
      act(async () => {
        vi.advanceTimersByTime(ms);
      });
    // Close with Escape: jsdom has no pointer geometry for the hover grace area.
    const close = () =>
      act(async () => {
        fireEvent.keyDown(document.body, { key: 'Escape' });
      });
    const shown = () => screen.queryByRole('tooltip')?.textContent ?? null;

    hover('1');
    await wait(399);
    expect(shown()).toBeNull();
    await wait(1);
    expect(shown()).toBe('Tip 1');
    await close();
    await wait(150);
    hover('2');
    await wait(0);
    expect(shown()).toBe('Tip 2');
    await close();
    await wait(250);
    hover('3');
    await wait(0);
    expect(shown()).toBeNull();
    await wait(400);
    expect(shown()).toBe('Tip 3');
  });
});

describe('PopoverContent', () => {
  it('is compact, and its title and description name and describe it', () => {
    render(
      <Popover open>
        <PopoverTrigger>Filters</PopoverTrigger>
        <PopoverContent>
          <PopoverTitle>Filters</PopoverTitle>
          <PopoverDescription>Narrow what shows</PopoverDescription>
          <label>
            Site <input />
          </label>
        </PopoverContent>
      </Popover>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Filters' });
    const title = document.getElementById(dialog.getAttribute('aria-labelledby') ?? '');
    const desc = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
    expect(title?.textContent).toBe('Filters');
    expect(desc?.textContent).toBe('Narrow what shows');
    for (const c of ['rounded-xl', 'p-3', 'w-64', 'text-[13px]'])
      expect(dialog.className).toContain(c);
  });

  it('names nothing it does not have, and a caller label wins', () => {
    render(
      <Popover open>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Cover" className="w-[300px] p-0">
          <p>Body</p>
        </PopoverContent>
      </Popover>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Cover' });
    expect(dialog.hasAttribute('aria-labelledby')).toBe(false);
    expect(dialog.hasAttribute('aria-describedby')).toBe(false);
    // A caller's width and padding replace the compact defaults.
    expect(dialog.className).toContain('w-[300px]');
    expect(dialog.className).not.toMatch(/\bw-64\b|\bp-3\b/);
  });
});

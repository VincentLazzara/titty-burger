// @vitest-environment jsdom
// vitest:page_text (WP-10.15, ADR-0013 §3 `text.doc` colors): a stored tone is drawn from the
// --tone-* variables, so the toolbar's color button follows dark pages; another hex is itself.
// The swatches ring the color in use and pick a tone's stored hex.
import { cleanup, fireEvent, render as mount, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HIGHLIGHT_TONES, TEXT_TONES, toneColor } from './extensions';
import { TipProvider } from '@/ui/kit/popover';
import { TextSwatches, WashSwatches } from './Swatches';

// The swatches name themselves with the app's tooltip (R-57), which needs its provider.
const render = (ui: ReactElement) => {
  const view = mount(<TipProvider>{ui}</TipProvider>);
  return {
    ...view,
    rerender: (next: ReactElement) => view.rerender(<TipProvider>{next}</TipProvider>),
  };
};

afterEach(cleanup);

const blue = TEXT_TONES.find((x) => x.id === 'blue')!;

describe('toneColor', () => {
  it('draws a stored tone through its variable and any other hex as it is', () => {
    expect(toneColor(blue.hex)).toBe('var(--tone-blue)');
    expect(toneColor(blue.hex.toUpperCase())).toBe('var(--tone-blue)');
    expect(toneColor('#123456')).toBe('#123456');
    expect(toneColor('red; background: url(x)')).toBeNull();
    expect(toneColor(null)).toBeNull();
  });
});

describe('swatches', () => {
  it('marks the text color in use and picks a tone or the default', () => {
    const onPick = vi.fn();
    render(<TextSwatches value={blue.hex} onPick={onPick} />);
    const pressed = screen.getAllByRole('button').filter((b) => b.ariaPressed === 'true');
    expect(pressed.map((b) => b.dataset.tone)).toEqual(['blue']);
    fireEvent.click(screen.getByRole('button', { name: 'Red text' }));
    expect(onPick).toHaveBeenLastCalledWith(TEXT_TONES.find((x) => x.id === 'red')!.hex);
    fireEvent.click(screen.getByRole('button', { name: 'Default text' }));
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it('marks no highlight when the text has none, and the yellow marker for a plain one', () => {
    const { rerender } = render(<WashSwatches value={null} active={false} onPick={() => {}} />);
    const pressed = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.ariaPressed === 'true')
        .map((b) => b.dataset.wash);
    expect(pressed()).toEqual(['none']);
    rerender(<WashSwatches value={null} active onPick={() => {}} />);
    expect(pressed()).toEqual(['yellow']);
    rerender(<WashSwatches value={HIGHLIGHT_TONES[5].hex} active onPick={() => {}} />);
    expect(pressed()).toEqual([HIGHLIGHT_TONES[5].id]);
  });
});

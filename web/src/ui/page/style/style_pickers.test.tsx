// @vitest-environment jsdom
// vitest:page_style_pickers (WP-10.15, ADR-0013 §3): the Style panel's small pickers on their own.
// A radio group (font, separator, card style) checks the choice the arrow keys move to, as the
// ARIA radio pattern does, while a grid of buttons (swatches) only moves focus. A custom color
// that is still settling is written when its field goes away, and the write goes to the newest
// handler. A color field given the ground it sits on warns when the color does not read on it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contrastRatio, readableOn } from '@/core/page/style';
import { t } from '@/messages/t';
import { TipProvider } from '@/ui/kit/popover';
import { CardStylePicker, SeparatorPicker } from './ChoicePickers';
import { ColorField, CustomColor, SwatchGrid } from './ColorField';
import { FontPicker } from './FontPicker';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const press = (el: HTMLElement, key: string) => {
  el.focus();
  fireEvent.keyDown(el, { key });
};

describe('radio groups', () => {
  it('a font is checked as the arrow keys reach it', () => {
    const onChange = vi.fn();
    render(<FontPicker value="default" onChange={onChange} />);
    press(screen.getByRole('radio', { checked: true }), 'ArrowRight');
    expect(onChange).toHaveBeenCalledWith('serif');
    expect(document.activeElement?.getAttribute('data-font-choice')).toBe('serif');
  });

  it('the separator and card style follow the arrow keys too', () => {
    const onSeparator = vi.fn();
    const onCards = vi.fn();
    render(
      <>
        <SeparatorPicker value="dots" onChange={onSeparator} />
        <CardStylePicker value={null} onChange={onCards} />
      </>,
    );
    press(screen.getByRole('radio', { name: t('page.separator.dots') }), 'ArrowLeft');
    press(screen.getByRole('radio', { name: t('page.style.cards.library') }), 'End');
    expect(onSeparator).toHaveBeenCalledWith('line');
    expect(onCards).toHaveBeenCalledWith('polaroid');
  });

  it('a grid of swatches only moves focus', () => {
    const onPick = vi.fn();
    render(
      <SwatchGrid colors={['#111111', '#222222']} value={null} onPick={onPick} label="Colors" />,
    );
    press(
      screen.getByRole('button', { name: t('page.style.swatch', { color: '#111111' }) }),
      'ArrowRight',
    );
    expect(onPick).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      t('page.style.swatch', { color: '#222222' }),
    );
  });
});

describe('a custom color', () => {
  const picker = () => screen.getByLabelText('Custom', { selector: 'input[type=color]' });

  it('writes a color still settling when its field goes away', () => {
    vi.useFakeTimers();
    const onPick = vi.fn();
    const { unmount } = render(<CustomColor value={null} onPick={onPick} label="Custom" />, {
      wrapper: TipProvider,
    });
    fireEvent.change(picker(), { target: { value: '#ff8800' } });
    expect(onPick).not.toHaveBeenCalled();
    unmount();
    expect(onPick).toHaveBeenCalledExactlyOnceWith('#ff8800');
    vi.advanceTimersByTime(1000);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('writes once it settles, through the newest handler', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<CustomColor value={null} onPick={first} label="Custom" />, {
      wrapper: TipProvider,
    });
    fireEvent.change(picker(), { target: { value: '#ff8800' } });
    rerender(<CustomColor value={null} onPick={second} label="Custom" />);
    act(() => void vi.advanceTimersByTime(300));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith('#ff8800');
  });
});

describe('a color field on its ground', () => {
  const field = (shown: string, onChange = vi.fn()) => {
    render(
      <ColorField
        label="Accent color"
        value={shown}
        shown={shown}
        ground="#ffffff"
        swatches={[]}
        onChange={onChange}
      />,
    );
    return onChange;
  };

  it('warns when the color does not read, and fixes it keeping its hue', () => {
    const onChange = field('#ffd84d');
    const warning = screen.getByRole('status');
    expect(warning.textContent).toContain(
      t('page.style.lowContrast', { ratio: contrastRatio('#ffd84d', '#ffffff').toFixed(1) }),
    );
    fireEvent.click(screen.getByRole('button', { name: t('page.style.useSuggested') }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(readableOn('#ffd84d', '#ffffff'));
  });

  it('says nothing when the color reads', () => {
    field('#2f5bd3');
    expect(screen.queryByRole('status')).toBeNull();
  });
});

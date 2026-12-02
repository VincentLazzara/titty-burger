// @vitest-environment jsdom
// vitest:salty_spitoon (WP-10.41): the signed-out landing is the Salty Spitoon's door. The bouncer
// types his line RPG style, glaring and talking by turns; the visitor answers in the dialog box and
// presses Enter. "balls" (trimmed, any case) gets the impressed panel for a beat, then Google sign-in;
// anything else leaves for the video. The word is a joke: the signup hook (0034) is the lock.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { isTough, NOT_TOUGH_URL, SaltySpitoonGate } from './SaltySpitoon';

const LINE = 'Welcome to the Salty Spitoon. How tough are you?';

function reduceMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

const scene = () => document.querySelector<HTMLElement>('[data-panel]')!;
const answer = (text: string) => {
  const input = screen.getByRole('textbox', { name: t('gate.answer') });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest('form')!);
};

beforeEach(() => {
  vi.useFakeTimers();
  reduceMotion(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('isTough', () => {
  it('takes "balls", trimmed and in any case, and nothing else', () => {
    expect(isTough('balls')).toBe(true);
    expect(isTough('  BaLLs \n')).toBe(true);
    expect(isTough('balls!')).toBe(false);
    expect(isTough('very tough')).toBe(false);
    expect(isTough('')).toBe(false);
  });
});

describe('the Salty Spitoon gate', () => {
  it('types the line while the bouncer glares and talks by turns, then glares', () => {
    render(<SaltySpitoonGate onPass={vi.fn()} leave={vi.fn()} />);
    expect(screen.getByRole('img', { name: t('gate.picture') })).toBeTruthy();
    const typed = () => document.querySelector('[data-line]')!.textContent;
    expect(typed()!.length).toBeLessThan(LINE.length);
    const panels = new Set<string>();
    for (let i = 0; i < 200 && typed() !== LINE; i++) {
      act(() => void vi.advanceTimersByTime(40));
      panels.add(scene().dataset.panel!);
    }
    expect(typed()).toBe(LINE);
    expect(panels).toEqual(new Set(['glare', 'talk']));
    expect(scene().dataset.panel).toBe('glare');
    // The whole line is there for screen readers from the start.
    expect(screen.getByText(LINE, { selector: '.sr-only' })).toBeTruthy();
  });

  it('shows the whole line at once when motion is reduced', () => {
    reduceMotion(true);
    render(<SaltySpitoonGate onPass={vi.fn()} leave={vi.fn()} />);
    expect(document.querySelector('[data-line]')!.textContent).toBe(LINE);
    expect(scene().dataset.panel).toBe('glare');
  });

  it('lets the tough in: the impressed panel for a beat, then Google sign-in', () => {
    const onPass = vi.fn(async () => undefined);
    const leave = vi.fn();
    render(<SaltySpitoonGate onPass={onPass} leave={leave} />);
    answer('  Balls ');
    expect(scene().dataset.panel).toBe('impressed');
    expect(onPass).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1500));
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });

  it('sends everyone else to the video', () => {
    const onPass = vi.fn();
    const leave = vi.fn();
    render(<SaltySpitoonGate onPass={onPass} leave={leave} />);
    answer('pretty tough');
    expect(leave).toHaveBeenCalledWith(NOT_TOUGH_URL);
    expect(NOT_TOUGH_URL).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    act(() => void vi.advanceTimersByTime(2000));
    expect(onPass).not.toHaveBeenCalled();
  });

  it('waits for an answer: Enter on an empty box does nothing', () => {
    const onPass = vi.fn();
    const leave = vi.fn();
    render(<SaltySpitoonGate onPass={onPass} leave={leave} />);
    answer('   ');
    act(() => void vi.advanceTimersByTime(2000));
    expect(leave).not.toHaveBeenCalled();
    expect(onPass).not.toHaveBeenCalled();
  });

  it('offers the local test account only when asked to', () => {
    const onLocal = vi.fn();
    const { rerender } = render(<SaltySpitoonGate onPass={vi.fn()} leave={vi.fn()} />);
    expect(screen.queryByRole('button', { name: t('gate.local') })).toBeNull();
    rerender(<SaltySpitoonGate onPass={vi.fn()} leave={vi.fn()} onLocal={onLocal} />);
    fireEvent.click(screen.getByRole('button', { name: t('gate.local') }));
    expect(onLocal).toHaveBeenCalledTimes(1);
  });

  it('fills the screen', () => {
    render(<SaltySpitoonGate onPass={vi.fn()} leave={vi.fn()} />);
    expect(screen.getByRole('main').className).toMatch(/\bfixed\b/);
    expect(screen.getByRole('main').className).toMatch(/\binset-0\b/);
  });
});

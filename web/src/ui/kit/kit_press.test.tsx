// @vitest-environment jsdom
// vitest:kit_press (WP-10.29, R-56, C3): every control presses. `pressable` scales and darkens a
// hand-rolled button while held, on the motion tokens, and keeps still under reduced motion; the
// keycap (`tactile`) sinks while held by pointer or keyboard and comes back up on release; the
// icon swap announces its change.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Button, buttonVariants } from './button';
import { pressable } from './pressable';
import { IconSwap } from './swap';

afterEach(cleanup);

describe('pressable', () => {
  it('scales and darkens while held, on the fast token', () => {
    expect(pressable).toContain('active:scale-[0.97]');
    expect(pressable).toContain('active:bg-ink/8');
    expect(pressable).toContain('duration-(--dur-fast)');
    expect(pressable).not.toMatch(/duration-\d/);
  });

  it('does not scale under reduced motion', () => {
    expect(pressable).toContain('motion-reduce:active:scale-100');
  });

  it('is on every Button variant', () => {
    for (const variant of ['primary', 'secondary', 'ghost', 'soft', 'tactile'] as const) {
      const cls = buttonVariants({ variant });
      expect(cls, variant).toMatch(/active:(scale|translate)/);
      expect(cls, variant).toContain('duration-(--dur-fast)');
    }
  });
});

describe('the keycap button', () => {
  it('uses the key tokens at rest and when pressed', () => {
    const cls = buttonVariants({ variant: 'tactile' });
    expect(cls).toContain('bg-(--key-bg)');
    expect(cls).toContain('shadow-(--key-shadow)');
    expect(cls).toContain('data-[pressed]:shadow-(--key-shadow-pressed)');
    expect(cls).toContain('data-[pressed]:translate-y-px');
    expect(cls).toContain('motion-reduce:data-[pressed]:translate-y-0');
  });

  it('presses with the pointer and releases', () => {
    render(<Button variant="tactile">Copy link</Button>);
    const button = screen.getByRole('button', { name: 'Copy link' });
    expect(button.hasAttribute('data-pressed')).toBe(false);
    fireEvent.pointerDown(button, { button: 0 });
    expect(button.hasAttribute('data-pressed')).toBe(true);
    fireEvent.pointerUp(button);
    expect(button.hasAttribute('data-pressed')).toBe(false);
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.pointerLeave(button);
    expect(button.hasAttribute('data-pressed')).toBe(false);
  });

  it('presses with Space and Enter and releases on key up or blur', () => {
    render(<Button variant="tactile">Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    fireEvent.keyDown(button, { key: ' ' });
    expect(button.hasAttribute('data-pressed')).toBe(true);
    fireEvent.keyUp(button, { key: ' ' });
    expect(button.hasAttribute('data-pressed')).toBe(false);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.blur(button);
    expect(button.hasAttribute('data-pressed')).toBe(false);
  });

  it('keeps the caller’s handlers and leaves other variants alone', () => {
    let downs = 0;
    render(
      <Button variant="ghost" onPointerDown={() => downs++}>
        Plain
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Plain' });
    fireEvent.pointerDown(button, { button: 0 });
    expect(downs).toBe(1);
    expect(button.hasAttribute('data-pressed')).toBe(false);
  });
});

describe('IconSwap', () => {
  it('shows one face at a time and announces the swap', () => {
    const { rerender } = render(
      <IconSwap swapped={false} from={<i>copy</i>} to={<i>check</i>} announce="Link copied" />,
    );
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe('');
    const from = document.querySelector('[data-face="from"]');
    expect(from?.className).toContain('opacity-100');
    rerender(<IconSwap swapped from={<i>copy</i>} to={<i>check</i>} announce="Link copied" />);
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Link copied');
    expect(document.querySelector('[data-face="to"]')?.className).toContain('opacity-100');
    expect(document.querySelector('[data-face="from"]')?.className).toContain('opacity-0');
    expect(document.querySelector('[data-face="to"]')?.className).toContain('duration-(--dur)');
    expect(document.querySelector('[data-face="to"]')?.className).toContain(
      'motion-reduce:scale-100',
    );
  });
});

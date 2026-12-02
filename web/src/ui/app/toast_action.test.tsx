// @vitest-environment jsdom
// vitest:toast_action (WP-10.29, C5): a toast may carry one action. It renders as a button, runs
// once (a double click does not run it twice) and closes its toast; a keyed toast replaces the
// earlier one with its key, and at most three show. WP-10.79: a toast is one line with a tone
// icon, and its action is never cut.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { pushToast, Toasts, type Toast } from './toasts';

afterEach(cleanup);

describe('toast actions', () => {
  it('renders the action and runs it once, then closes the toast', () => {
    let runs = 0;
    const closed: number[] = [];
    const toast: Toast = {
      id: 1,
      message: 'Moved to Trash',
      tone: 'info',
      action: { label: 'Undo', run: () => runs++ },
    };
    render(<Toasts toasts={[toast]} onDismiss={(id) => closed.push(id)} />);
    expect(screen.getByRole('status').textContent).toContain('Moved to Trash');
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(runs).toBe(1);
    expect(closed).toEqual([1]);
  });

  it('shows no button without an action, and errors as alerts', () => {
    render(<Toasts toasts={[{ id: 2, message: 'Not saved', tone: 'error' }]} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Not saved');
  });

  // The user's reference: "A succinct message that is displayed temporarily". One line with a
  // small tone icon; a long message is cut, never the Undo.
  it('is one line with a 14 px tone icon, and its Undo stays whole and reachable', () => {
    const message = 'Moved 12 items from Lisbon trip to the Porto weekend collection';
    render(
      <Toasts
        toasts={[
          { id: 3, message, tone: 'info', action: { label: 'Undo', run: () => {} } },
          { id: 4, message: 'Not saved', tone: 'error' },
        ]}
      />,
    );
    const toast = screen.getByRole('status');
    for (const c of ['whitespace-nowrap', 'max-w-[min(440px,100%)]', 'text-[12.5px]'])
      expect(toast.className, c).toContain(c);
    expect(toast.className).not.toContain('520px');
    const text = toast.querySelector('[data-toast-message]');
    expect(text?.textContent).toBe(message);
    expect(text?.className).toContain('truncate');
    const icon = toast.querySelector('svg[data-toast-icon]');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.getAttribute('width')).toBe('14');
    expect(icon?.getAttribute('data-toast-icon')).toBe('info');
    expect(toast.firstElementChild).toBe(icon);
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(text?.contains(undo)).toBe(false);
    expect(undo.className).toContain('shrink-0');
    expect(undo.tabIndex).toBe(0);
    const alert = screen.getByRole('alert');
    expect(alert.querySelector('svg[data-toast-icon]')?.getAttribute('data-toast-icon')).toBe(
      'error',
    );
  });
});

describe('pushToast', () => {
  const t = (id: number, key?: string): Toast => ({ id, message: `m${id}`, tone: 'info', key });

  it('replaces the toast with the same key', () => {
    const list = pushToast(pushToast([t(1, 'sync'), t(2)], t(3, 'sync')), t(4));
    expect(list.map((x) => x.id)).toEqual([2, 3, 4]);
  });

  it('keeps unkeyed toasts and shows at most three', () => {
    const list = [t(1), t(2), t(3)].reduce<Toast[]>((l, x) => pushToast(l, x), []);
    expect(pushToast(list, t(4)).map((x) => x.id)).toEqual([2, 3, 4]);
  });
});

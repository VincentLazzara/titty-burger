// @vitest-environment jsdom
// vitest:inspector_escape (WP-10.29, audit #28): Escape closes the inspector from anywhere on the
// page, not while a popover (or menu, or dialog) is open; the focus moves into the panel when it
// opens and back to the header button that opened it when it closes.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionConfig } from 'motion/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageContext, type InspectorTab, type PageContextValue } from '../context';
import { Inspector } from './Inspector';

vi.mock('@dnd-kit/core', () => ({ useDroppable: () => ({ setNodeRef: () => undefined }) }));
vi.mock('./InsertPanel', () => ({ InsertPanel: () => <p>insert panel</p> }));
vi.mock('./FormatPanel', () => ({ FormatPanel: () => <p>format panel</p> }));
vi.mock('./StylePanel', () => ({ StylePanel: () => <p>style panel</p> }));
vi.mock('./InfoPanel', () => ({ InfoPanel: () => <p>info panel</p> }));

function Page() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<InspectorTab>('insert');
  const value = {
    inspector: {
      open,
      tab,
      setOpen,
      setTab,
      show: (next: InspectorTab) => {
        setTab(next);
        setOpen(true);
      },
    },
  } as unknown as PageContextValue;
  return (
    <PageContext.Provider value={value}>
      <MotionConfig reducedMotion="always">
        {/* As PageHeader's: pressed while its tab shows, and marked as an opener. */}
        <button
          type="button"
          aria-pressed={open && tab === 'style'}
          data-inspector-opener=""
          onClick={() => value.inspector.show('style')}
        >
          Customize
        </button>
        <input aria-label="Row title" />
        <Inspector />
      </MotionConfig>
    </PageContext.Provider>
  );
}

afterEach(cleanup);

function openFromHeader() {
  const trigger = screen.getByRole('button', { name: 'Customize' });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  return trigger;
}

const panel = () => screen.queryByRole('complementary');

describe('the inspector and Escape', () => {
  it('moves the focus into the panel when it opens', () => {
    render(<Page />);
    openFromHeader();
    expect(panel()).not.toBeNull();
    expect(panel()?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute('aria-checked')).toBe('true');
  });

  it('closes on Escape from the page and gives the focus back to its trigger', async () => {
    render(<Page />);
    const trigger = openFromHeader();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('gives the focus to the button that opened it when a click left the focus on the page', async () => {
    // Firefox and Safari on a Mac do not focus a button that is clicked.
    render(<Page />);
    const trigger = screen.getByRole('button', { name: 'Customize' });
    fireEvent.click(trigger);
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await vi.waitFor(() => expect(panel()).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Escape from inside the panel', async () => {
    render(<Page />);
    openFromHeader();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    await vi.waitFor(() => expect(panel()).toBeNull());
  });

  it('closes on Escape from a field elsewhere on the page', async () => {
    render(<Page />);
    openFromHeader();
    const field = screen.getByRole('textbox', { name: 'Row title' });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Escape' });
    await vi.waitFor(() => expect(panel()).toBeNull());
    // The focus had moved on: it stays where the user put it.
    expect(document.activeElement).toBe(field);
  });

  it('stays open while a popover or menu is open, or when the key was used', () => {
    render(<Page />);
    openFromHeader();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(panel()).not.toBeNull();
    menu.remove();
    const popper = document.createElement('div');
    popper.setAttribute('data-radix-popper-content-wrapper', '');
    popper.innerHTML = '<div data-state="open" role="dialog"></div>';
    document.body.append(popper);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(panel()).not.toBeNull();
    popper.remove();
    const used = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    used.preventDefault();
    document.body.dispatchEvent(used);
    expect(panel()).not.toBeNull();
  });

  it('ignores Escape with a modifier and other keys', () => {
    render(<Page />);
    openFromHeader();
    fireEvent.keyDown(document.body, { key: 'Escape', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(panel()).not.toBeNull();
  });

  it('lets a closed inspector leave Escape alone', () => {
    render(<Page />);
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    window.removeEventListener('keydown', seen);
    expect(seen).toHaveBeenCalledOnce();
  });
});

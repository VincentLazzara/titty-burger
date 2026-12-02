// @vitest-environment jsdom
// vitest:segmented (WP-10.29, R-58, C2): one segmented control for the app. It is a radio group
// (one tab stop, the checked option), arrow keys move and choose, Home and End jump to the ends,
// and the checked option sits on a pill that slides between options unless motion is reduced.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionConfig } from 'motion/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { TipProvider } from './popover';
import { Segmented, segmentedTarget } from './segmented';

type Choice = 'unsorted' | 'all' | 'favorites';
const OPTIONS = [
  { value: 'unsorted' as const, label: 'Unsorted', count: 12 },
  { value: 'all' as const, label: 'Everything' },
  { value: 'favorites' as const, label: 'Favorites' },
];

function Harness({
  start = 'unsorted' as Choice,
  onPick = (() => undefined) as (v: Choice) => unknown,
}) {
  const [value, setValue] = useState<Choice>(start);
  return (
    <Segmented
      label="Show"
      value={value}
      options={OPTIONS}
      onChange={(v) => {
        onPick(v);
        setValue(v);
      }}
    />
  );
}

afterEach(cleanup);

describe('Segmented', () => {
  it('is a labelled radio group with one tab stop', () => {
    render(<Harness />);
    const group = screen.getByRole('radiogroup', { name: 'Show' });
    const radios = screen.getAllByRole('radio');
    expect(group).toBeTruthy();
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(radios[0].textContent).toContain('12');
  });

  it('moves and chooses with the arrow keys, wrapping at the ends', () => {
    const picked: Choice[] = [];
    render(<Harness onPick={(v) => picked.push(v)} />);
    const group = screen.getByRole('radiogroup');
    act(() => screen.getAllByRole('radio')[0].focus());
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(screen.getAllByRole('radio')[1].getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[1]);
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    expect(picked).toEqual(['all', 'unsorted', 'favorites']);
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[2]);
  });

  it('jumps with Home and End and ignores other keys', () => {
    const picked: Choice[] = [];
    render(<Harness start="all" onPick={(v) => picked.push(v)} />);
    const group = screen.getByRole('radiogroup');
    fireEvent.keyDown(group, { key: 'End' });
    fireEvent.keyDown(group, { key: 'Home' });
    fireEvent.keyDown(group, { key: 'a' });
    expect(picked).toEqual(['favorites', 'unsorted']);
    expect(segmentedTarget('Tab', 0, 3)).toBeNull();
    expect(segmentedTarget('ArrowDown', 2, 3)).toBe(0);
    expect(segmentedTarget('ArrowUp', 0, 3)).toBe(2);
  });

  it('chooses on click and does not call back for the checked option', () => {
    const picked: Choice[] = [];
    render(<Harness onPick={(v) => picked.push(v)} />);
    fireEvent.click(screen.getByRole('radio', { name: /Unsorted/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Favorites' }));
    expect(picked).toEqual(['favorites']);
  });

  it('draws one sliding pill under the checked option', () => {
    render(<Harness />);
    const pills = document.querySelectorAll('[data-seg-pill]');
    expect(pills).toHaveLength(1);
    expect(pills[0].getAttribute('data-seg-pill')).toBe('slide');
    expect(screen.getAllByRole('radio')[0].contains(pills[0])).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Everything' }));
    const moved = document.querySelectorAll('[data-seg-pill]');
    expect(moved).toHaveLength(1);
    expect(screen.getAllByRole('radio')[1].contains(moved[0])).toBe(true);
  });

  it('keeps the pill still under reduced motion', () => {
    render(
      <MotionConfig reducedMotion="always">
        <Harness />
      </MotionConfig>,
    );
    expect(document.querySelector('[data-seg-pill]')?.getAttribute('data-seg-pill')).toBe('still');
  });

  it('presses in, without scaling under reduced motion', () => {
    render(<Harness />);
    const cls = screen.getAllByRole('radio')[0].className;
    expect(cls).toContain('active:scale-[0.97]');
    expect(cls).toContain('motion-reduce:active:scale-100');
    expect(cls).toContain('duration-(--dur-fast)');
  });
});

describe('Segmented with icons', () => {
  it('names an icon option by its label', () => {
    render(
      <TipProvider>
        <Segmented
          label="Layout"
          value="grid"
          onChange={() => undefined}
          options={[
            { value: 'grid', label: 'Grid', icon: <svg aria-hidden /> },
            { value: 'list', label: 'List', icon: <svg aria-hidden /> },
          ]}
        />
      </TipProvider>,
    );
    expect(screen.getByRole('radio', { name: 'Grid' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'List' })).toBeTruthy();
  });
});

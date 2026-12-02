// @vitest-environment jsdom
// vitest:stack_ui (WP-10.24, R-25), the library's press handler: a stack tile's ⌘-click or
// Shift-click presses every member in one event, and every member ends up selected (each call
// builds on the calls before it, not on the selection the render saw).
import type { Row } from '@saver/extension/sync/merge';
import { act, renderHook } from '@testing-library/react';
import type React from 'react';
import { useMemo, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { usePointerPress } from './pointer_press';

const row = (id: string) => ({ id }) as Row;
const items = ['x', 'a', 'b', 'c', 'y'].map(row);

function useLibrary(initial: string[] = [], anchorAt: string | null = null) {
  const [selection, setSelection] = useState(new Set(initial));
  const [anchor, setAnchor] = useState<string | null>(anchorAt);
  const position = useMemo(() => new Map(items.map((i, n) => [i.id, n])), []);
  const onPointer = usePointerPress({ items, position, anchor, setAnchor, setSelection });
  return { selection, anchor, onPointer };
}

const press = (keys: Partial<React.MouseEvent>) =>
  ({ button: 0, nativeEvent: new MouseEvent('mousedown'), ...keys }) as React.MouseEvent;

describe('a press on several cards in one event', () => {
  it('⌘-click on a stack selects every member', () => {
    const { result } = renderHook(() => useLibrary());
    const e = press({ metaKey: true });
    act(() => {
      for (const id of ['a', 'b', 'c']) result.current.onPointer(e, row(id));
    });
    expect([...result.current.selection].sort()).toEqual(['a', 'b', 'c']);
  });

  it('Shift-click on a stack selects from the anchor through every member', () => {
    const { result } = renderHook(() => useLibrary(['x'], 'x'));
    const e = press({ shiftKey: true });
    act(() => {
      for (const id of ['c', 'a', 'b']) result.current.onPointer(e, row(id));
    });
    expect([...result.current.selection].sort()).toEqual(['a', 'b', 'c', 'x']);
    expect(result.current.anchor).toBe('x');
  });

  it('a later event starts from what the earlier one left', () => {
    const { result } = renderHook(() => useLibrary(['a', 'b'], 'a'));
    act(() => result.current.onPointer(press({ metaKey: true }), row('a')));
    expect([...result.current.selection]).toEqual(['b']);
    act(() => result.current.onPointer(press({ shiftKey: true }), row('c')));
    expect([...result.current.selection]).toEqual(['a', 'b', 'c']);
  });
});

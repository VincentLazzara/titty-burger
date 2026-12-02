// vitest:board_keys, what a key pressed on a whiteboard does before Excalidraw sees it (review,
// 2026-11-29): ⌘G and ⇧⌘G are always the board's glass grouping; N and C its note and column
// tools; and the keys that would open a part of Excalidraw the board hides (its search ⌘F, stats
// ⌥/, command palette ⌘/ and ⇧⌘P, eyedropper I ⇧S ⇧G, clear-canvas ⌘⌫) do nothing, so nothing
// unseen takes the focus. Everything else goes on to Excalidraw.
import { describe, expect, it } from 'vitest';
import { boardKey } from './keys';

const key = (
  k: string,
  mods: Partial<Record<'meta' | 'ctrl' | 'alt' | 'shift', boolean>> = {},
  code = '',
) =>
  boardKey({
    key: k,
    code,
    metaKey: Boolean(mods.meta),
    ctrlKey: Boolean(mods.ctrl),
    altKey: Boolean(mods.alt),
    shiftKey: Boolean(mods.shift),
  });

describe('a board’s keys', () => {
  it('groups and ungroups with ⌘G and ⇧⌘G (Ctrl too)', () => {
    expect(key('g', { meta: true })).toBe('group');
    expect(key('G', { meta: true, shift: true })).toBe('ungroup');
    expect(key('g', { ctrl: true })).toBe('group');
  });

  it('takes the note and column tools with N and C', () => {
    expect(key('n')).toBe('note');
    expect(key('c')).toBe('column');
    expect(key('c', { meta: true })).toBeNull();
  });

  it('keeps the keys of the parts the board hides from opening them', () => {
    expect(key('f', { meta: true })).toBe('swallow');
    expect(key('/', { alt: true }, 'Slash')).toBe('swallow');
    expect(key('/', { meta: true }, 'Slash')).toBe('swallow');
    expect(key('p', { meta: true, shift: true })).toBe('swallow');
    expect(key('i')).toBe('swallow');
    expect(key('S', { shift: true })).toBe('swallow');
    expect(key('G', { shift: true })).toBe('swallow');
    expect(key('Backspace', { meta: true })).toBe('swallow');
  });

  it('leaves Excalidraw its own keys', () => {
    for (const k of ['v', 'r', 't', 'p', 'e', 'Delete', 'Escape', 'Enter', '1'])
      expect(key(k)).toBeNull();
    expect(key('z', { meta: true })).toBeNull();
    expect(key('Z', { meta: true, shift: true })).toBeNull();
    expect(key('d', { meta: true })).toBeNull();
    expect(key('?', { shift: true })).toBeNull();
  });
});

// @vitest-environment jsdom
// vitest:theme_memory (WP-10.29, audit #57): the screens before the library follow the look the
// user last had in this browser, or the system's shade when nothing is remembered.
import { describe, expect, it } from 'vitest';
import { readLook, rememberLook, restoreLook, watchLook } from './theme_memory';

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('theme memory', () => {
  it('remembers the theme and palette on <html>', () => {
    const s = memory();
    const root = document.createElement('html');
    rememberLook(root, s);
    expect(readLook(s)).toBeNull();
    root.dataset.theme = 'dark';
    root.dataset.preset = 'darkroom';
    rememberLook(root, s);
    expect(readLook(s)).toEqual({ theme: 'dark', preset: 'darkroom' });
  });

  it('puts the remembered look back on a fresh page, and leaves a set one alone', () => {
    const s = memory();
    s.setItem('saver:look', JSON.stringify({ theme: 'dark' }));
    const fresh = document.createElement('html');
    restoreLook(fresh, false, s);
    expect(fresh.dataset.theme).toBe('dark');
    const set = document.createElement('html');
    set.dataset.theme = 'light';
    restoreLook(set, true, s);
    expect(set.dataset.theme).toBe('light');
  });

  it('follows the system with nothing (or nonsense) remembered', () => {
    const s = memory();
    s.setItem('saver:look', '{"theme":"purple"}');
    const root = document.createElement('html');
    restoreLook(root, true, s);
    expect(root.dataset.theme).toBe('dark');
    const none = document.createElement('html');
    restoreLook(none, false, null);
    expect(none.dataset.theme).toBe('light');
  });

  it('remembers each look the app applies', async () => {
    const s = memory();
    const root = document.createElement('html');
    const stop = watchLook(root, s);
    root.dataset.theme = 'dark';
    await Promise.resolve();
    expect(readLook(s)?.theme).toBe('dark');
    stop();
  });
});

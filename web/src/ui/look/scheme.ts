// The library's light or dark theme and the system's motion preference, live (WP-10.27). The
// theme is `data-theme` on <html> (prefs/theme.ts); a look's accent and wash follow it.
import { useMemo, useSyncExternalStore } from 'react';
import { luminance } from '@/core/page/style';

export type Scheme = 'light' | 'dark';

const currentScheme = (): Scheme =>
  typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
    ? 'dark'
    : 'light';

function subscribeScheme(listener: () => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  const mo = new MutationObserver(listener);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => mo.disconnect();
}

export function useScheme(): Scheme {
  return useSyncExternalStore(subscribeScheme, currentScheme, () => 'light');
}

const REDUCE = '(prefers-reduced-motion: reduce)';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.(REDUCE).matches ?? false);
}

function subscribeMotion(listener: () => void): () => void {
  const mq = typeof window !== 'undefined' ? window.matchMedia?.(REDUCE) : undefined;
  if (!mq) return () => undefined;
  mq.addEventListener?.('change', listener);
  return () => mq.removeEventListener?.('change', listener);
}

/** Whether the system asks for less motion; live shaders then draw one still frame. */
export function useReducedMotionPref(): boolean {
  return useSyncExternalStore(subscribeMotion, prefersReducedMotion, () => false);
}

// The library's own document ground (its --surface) and theme, live: a page that keeps the
// library's colors makes its own text, heading and accent read on it (ui/page/look.ts).
const HEX = /^#[0-9a-f]{6}$/i;

const currentGround = (): string => {
  if (typeof document === 'undefined') return '#ffffff|light';
  const v = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
  return `${HEX.test(v) ? v.toLowerCase() : '#ffffff'}|${currentScheme()}`;
};

function subscribeGround(listener: () => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  const mo = new MutationObserver(listener);
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-preset', 'style', 'class'],
  });
  return () => mo.disconnect();
}

export function useLibraryGround(): { color: string; dark: boolean } {
  const key = useSyncExternalStore(subscribeGround, currentGround, () => '#ffffff|light');
  const [color, scheme] = key.split('|');
  return useMemo(() => ({ color, dark: scheme === 'dark' }), [color, scheme]);
}

// What an icon tile sits on at worst (2026-11-21): the sidebar's --bg or a panel's --surface,
// whichever is nearer the glyph's own side (the darker in a light theme, the lighter in a dark
// one). Read once per change of theme or preset and shared by every tile (one observer).
const TILE_FALLBACK = { light: ['#f0f1f3', '#ffffff'], dark: ['#141517', '#1d1f22'] } as const;
let tileGround: string | null = null;
const tileListeners = new Set<() => void>();
let tileObserver: MutationObserver | null = null;

function readTileGround(): string {
  const scheme = currentScheme();
  const css = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const grounds = (['--bg', '--surface'] as const).map((v, i) => {
    const c = css?.getPropertyValue(v).trim().toLowerCase() ?? '';
    return HEX.test(c) ? c : TILE_FALLBACK[scheme][i];
  });
  const [a, b] = grounds;
  const lighter = luminance(a) >= luminance(b) ? a : b;
  return scheme === 'dark' ? lighter : lighter === a ? b : a;
}

function subscribeTileGround(listener: () => void): () => void {
  tileListeners.add(listener);
  if (!tileObserver && typeof MutationObserver !== 'undefined') {
    tileObserver = new MutationObserver(() => {
      const next = readTileGround();
      if (next === tileGround) return;
      tileGround = next;
      for (const l of tileListeners) l();
    });
    tileObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-preset', 'style', 'class'],
    });
  }
  return () => {
    tileListeners.delete(listener);
    if (!tileListeners.size) {
      tileObserver?.disconnect();
      tileObserver = null;
      tileGround = null;
    }
  };
}

/** The library ground an icon tile is drawn on at worst, live (`#rrggbb`). */
export function useTileGround(): string {
  return useSyncExternalStore(
    subscribeTileGround,
    () => (tileGround ??= readTileGround()),
    () => TILE_FALLBACK.light[0],
  );
}

// vitest:collection_look (WP-10.27, R-48, R-49, contract C10): a collection's identity, its accent
// and its wash, for each kind of backdrop, the legacy local accent and no style at all, in the
// library's light and dark themes.
import { describe, expect, it } from 'vitest';
import { BACKDROPS, contrastRatio, normalizePageStyle } from '@/core/page/style';
import { inkFor } from '@/lib/hue';
import { SURFACES, collectionLook, dominantStop, washLayers } from './identity';

const ID = '01920000-0000-7000-8000-0000000000c1';
const IMG = '01920000-0000-7000-8000-0000000000a1';
const look = (
  props: Record<string, unknown> | null,
  scheme: 'light' | 'dark' = 'light',
  legacyAccent: string | null = null,
) =>
  collectionLook(
    {
      id: ID,
      name: 'Lisbon trip',
      style: props === null ? null : normalizePageStyle(props),
      legacyAccent,
    },
    scheme,
  );

const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');

describe('the accent (R-48)', () => {
  it('is the page’s accent first', () => {
    expect(look({ accent: '#2f5bd3' }).accent).toBe('#2f5bd3');
    // A preset's accent is the page's.
    expect(look({ preset: 'sunrise' }).accent).toBe('#b4432a');
  });

  it('else the backdrop’s dominant stop: gradient, pattern, color', () => {
    const sunrise = look({ backdrop: { kind: 'gradient', value: 'sunrise' } });
    expect(dominantStop(sunrise.style.backdrop)).toBe('#ffd0ad');
    // A pale stop is deepened until it shows on the sidebar (3:1).
    expect(contrastRatio(sunrise.accent, SURFACES.light)).toBeGreaterThanOrEqual(3);
    const blueprint = look({ backdrop: { kind: 'pattern', value: 'blueprint' } });
    expect(dominantStop(blueprint.style.backdrop)).toBe('#1b4580');
    expect(blueprint.accent).toBe('#1b4580');
    expect(look({ backdrop: { kind: 'color', value: '#0f766e' } }).accent).toBe('#0f766e');
    expect(
      dominantStop(
        normalizePageStyle({ backdrop: { kind: 'gradient', value: 'linear:90:#f4f4f4:#e0408a' } })
          .backdrop,
      ),
    ).toBe('#e0408a');
  });

  it('else the browser’s old local accent, else a hue from the name', () => {
    expect(look({}, 'light', '#be185d').accent).toBe('#be185d');
    expect(look(null, 'light', '#be185d').accent).toBe('#be185d');
    expect(look(null).accent).toBe(inkFor('Lisbon trip'));
    expect(look({ backdrop: { kind: 'image', value: IMG } }).accent).toBe(inkFor('Lisbon trip'));
  });

  it('reads on the dark sidebar too', () => {
    for (const props of [
      { accent: '#1d2a5a' },
      { backdrop: { kind: 'pattern', value: 'blueprint' } },
      { backdrop: { kind: 'color', value: '#101010' } },
    ]) {
      const dark = look(props, 'dark');
      expect(
        contrastRatio(dark.accent, SURFACES.dark),
        JSON.stringify(props),
      ).toBeGreaterThanOrEqual(3);
    }
    // An accent that already reads stays as it is.
    expect(look({ accent: '#6ee7c8' }, 'dark').accent).toBe('#6ee7c8');
  });
});

describe('the wash (R-48, R-49)', () => {
  it('a live gradient: its preset, and its CSS until the still frame is drawn', () => {
    const l = look({ backdrop: { kind: 'gradient', value: 'aurora', live: true } });
    expect(l.live).toBe('aurora');
    expect(l.dark).toBe(true);
    expect(l.washCss).toContain('linear-gradient(180deg, #0a1d26 0%, #050d12 100%)');
    expect(l.washCss.trim().endsWith(BACKDROPS.aurora.color)).toBe(true);
  });

  it('a gradient that is not live has no preset', () => {
    const l = look({ backdrop: { kind: 'gradient', value: 'sunset' } });
    expect(l.live).toBeNull();
    expect(l.dark).toBe(false);
    expect(l.washCss).toContain('linear-gradient(180deg, #f7739a 0%, #8e5bd9 100%)');
  });

  it('a pattern keeps its tile sizes in the shorthand', () => {
    const l = look({ backdrop: { kind: 'pattern', value: 'grid' } });
    expect(l.washCss).toContain('/ 24px 24px');
    expect(washLayers(l.washCss)).toHaveLength(3);
  });

  it('a color is the color', () => {
    expect(look({ backdrop: { kind: 'color', value: '#336699' } }).washCss).toBe('#336699');
    expect(look({ backdrop: { kind: 'color', value: '#101820' } }).dark).toBe(true);
  });

  it('a cover or picture with no backdrop: the picture (drawn by ThemeSurface), else the accent', () => {
    const covered = look({ cover: IMG, accent: '#2f5bd3' });
    expect(covered.cover).toBe(IMG);
    expect(covered.washCss).toContain(`rgba(${rgbOf('#2f5bd3')}`);
    expect(look({ backdrop: { kind: 'image', value: IMG } }).cover).toBeNull();
  });

  it('no style at all: a soft radial of the accent, stronger in the dark theme', () => {
    const light = look(null);
    const dark = look(null, 'dark');
    expect(light.washCss).toMatch(/^radial-gradient\(/);
    expect(light.washCss).toContain(`rgba(${rgbOf(light.accent)}`);
    const alpha = (css: string) => Number(/rgba\([^)]*, ([\d.]+)\)/.exec(css)![1]);
    expect(alpha(dark.washCss)).toBeGreaterThan(alpha(light.washCss));
    expect(light.dark).toBe(false);
    expect(light.live).toBeNull();
    expect(light.style).toEqual(normalizePageStyle(null));
  });

  it('is the same object for the same inputs', () => {
    const style = normalizePageStyle({ preset: 'dusk' });
    const a = collectionLook({ id: ID, name: 'A', style, legacyAccent: null }, 'light');
    const b = collectionLook({ id: ID, name: 'A', style, legacyAccent: null }, 'light');
    expect(b).toEqual(a);
  });
});

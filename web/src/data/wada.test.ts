// vitest:wada (collection icons and title styles, 2026-11-21): the Wada dataset loads once; icon
// pairs read on each other at 3:1, lighter tile in light, darker in dark, once each; title combos
// read on their ground at 3:1 with two or three stops; the seasonal combinations of a month; the
// committed dataset's shape.
import { describe, expect, it, vi } from 'vitest';
import { contrastRatio, luminance } from '@/core/page/style';
import {
  colorName,
  combos,
  iconPairs,
  loadWada,
  readsOn,
  seasonal,
  titleCombos,
  type WadaData,
} from './wada';

const DATA: WadaData = {
  source: 'test',
  generated: '2026-09-25',
  colors: [
    ['#ffffff', 'White'],
    ['#111111', 'Ink'],
    ['#f0f0f0', 'Mist'],
    ['#204080', 'Blue'],
    ['#e0c060', 'Gold'],
  ],
  palettes: [
    { id: 'v1-001', colors: [0, 1] },
    { id: 'v1-002', colors: [0, 2] }, // too close: no pair
    { id: 'v1-003', colors: [1, 0, 3] }, // white|ink again, plus blue's pairs
    { id: 'v2-s-01', colors: [3, 4, 1], month: 3 },
    { id: 'v2-s-02', colors: [2, 4], month: 4 },
  ],
};

describe('wada', () => {
  it('pairs colors that read on each other, light tile in light and dark tile in dark', () => {
    const light = iconPairs(DATA, 'light');
    expect(light[0]).toEqual({ bg: '#ffffff', fg: '#111111', palette: 'v1-001' });
    for (const p of light) {
      expect(contrastRatio(p.bg, p.fg)).toBeGreaterThanOrEqual(3);
      expect(luminance(p.bg)).toBeGreaterThanOrEqual(luminance(p.fg));
    }
    // Once each: white|ink from v1-003 is not repeated; mist|white never pairs.
    const keys = light.map((p) => `${p.bg}|${p.fg}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('#ffffff|#f0f0f0');
    const dark = iconPairs(DATA, 'dark');
    expect(dark[0]).toEqual({ bg: '#111111', fg: '#ffffff', palette: 'v1-001' });
    for (const p of dark) expect(luminance(p.bg)).toBeLessThanOrEqual(luminance(p.fg));
  });

  it('offers title combos of two or three stops that each read on the ground', () => {
    for (const ground of ['#ffffff', '#1d1f22']) {
      const list = titleCombos(DATA, ground);
      expect(list.length).toBeGreaterThan(0);
      for (const { id, colors: stops } of list) {
        expect(id).toMatch(/^v/);
        expect(stops.length).toBeGreaterThanOrEqual(2);
        expect(stops.length).toBeLessThanOrEqual(3);
        expect(readsOn(stops, ground)).toBe(true);
      }
      expect(new Set(list.map((s) => s.colors.join())).size).toBe(list.length);
    }
    // On white, v1-003 gives ink and blue (white itself does not read).
    expect(titleCombos(DATA, '#ffffff')).toContainEqual({
      id: 'v1-003',
      colors: ['#111111', '#204080'],
    });
    expect(titleCombos(DATA, '#ffffff', 2).every((s) => s.colors.length === 2)).toBe(true);
    expect(readsOn(['#f0f0f0'], '#ffffff')).toBe(false);
    expect(readsOn([], '#ffffff')).toBe(false);
  });

  it('lists a month’s seasonal combinations and resolves colors and names', () => {
    expect(seasonal(DATA, 3)).toEqual([
      { id: 'v2-s-01', colors: ['#204080', '#e0c060', '#111111'], month: 3 },
    ]);
    expect(seasonal(DATA, 12)).toEqual([]);
    expect(combos(DATA)[0]).toEqual({ id: 'v1-001', colors: ['#ffffff', '#111111'] });
    expect(colorName(DATA, '#E0C060')).toBe('Gold');
    expect(colorName(DATA, '#123456')).toBeNull();
  });

  it('loads the committed dataset once, with every palette and month', async () => {
    const a = loadWada();
    expect(loadWada()).toBe(a);
    const data = await a;
    expect(data.colors).toHaveLength(171);
    expect(data.palettes.filter((p) => !p.month)).toHaveLength(348);
    for (let m = 1; m <= 12; m++) expect(seasonal(data, m)).toHaveLength(6);
    expect(iconPairs(data).length).toBeGreaterThan(100);
    expect(titleCombos(data, '#ffffff').length).toBeGreaterThan(20);
    expect(titleCombos(data, '#1d1f22').length).toBeGreaterThan(20);
  });

  it('imports the dataset again after a failed load', async () => {
    vi.resetModules();
    let fail = true;
    vi.doMock('./wada.json', async (importOriginal) => {
      const real = await importOriginal<{ default: unknown }>();
      return {
        get default() {
          if (fail) {
            fail = false;
            throw new Error('chunk failed to load');
          }
          return real.default;
        },
      };
    });
    try {
      const fresh = await import('./wada');
      await expect(fresh.loadWada()).rejects.toThrow('chunk failed to load');
      const data = await fresh.loadWada();
      expect(data.colors).toHaveLength(171);
    } finally {
      vi.doUnmock('./wada.json');
      vi.resetModules();
    }
  });
});

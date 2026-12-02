// vitest:folders (WP-10.62): the folder stack's color schemes. Auto takes each child's cover or
// pictures' dominant colors and softens them into pastels of similar luminance; a child with no
// color (or only greys) takes a stable pastel from its id; the hues spread across the whole stack
// (28° apart when there is room, each moved the least it takes); dark fills are deep and saturated,
// never olive or mustard (dark golds gather into amber and terracotta, 26°–38°); pastel, earth and mono are fixed sets; every fill, light and dark, carries ink at
// WCAG AA (4.5:1).
import { describe, expect, it } from 'vitest';
import {
  EARTH_SET,
  PASTEL_SET,
  autoColor,
  blendColors,
  folderColors,
  darkHue,
  hashHue,
  hueGap as gapOf,
  inkOn,
  MIN_HUE_GAP,
  paletteSwatches,
  soften,
  spreadHues,
} from './folders';
import { CHILDREN_PALETTES, contrastRatio, fromHsl, hslOf, luminance } from './style';

const ids = Array.from({ length: 9 }, (_, i) => `0192f0c3-0000-7000-8000-00000000000${i}`);
const ACCENT = '#ec5b2a';
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 1 - Math.abs(a - b));

describe('autoColor', () => {
  it('takes the cover’s color first', () => {
    expect(autoColor('#1f4f9a', ['#c49a3a', '#e2b23c'])).toBe(blendColors(['#1f4f9a']));
  });

  it('blends the pictures’ colors when there is no cover, weighting saturated ones', () => {
    // Two warm yellows and a grey: the grey says nothing; the hue stays yellow.
    const c = autoColor(null, ['#c49a3a', '#e2b23c', '#808080'])!;
    const [h] = hslOf(c);
    expect(h * 360).toBeGreaterThan(35);
    expect(h * 360).toBeLessThan(50);
  });

  it('crosses red the short way round', () => {
    const [h] = hslOf(blendColors(['#ff0010', '#ff1000'])!);
    expect(hueGap(h, 0)).toBeLessThan(0.02);
  });

  it('is null for no colors or only greys', () => {
    expect(autoColor(null, [])).toBeNull();
    expect(autoColor('#777777', ['#eeeeee', null, 'nope'])).toBeNull();
  });
});

describe('folderColors (auto)', () => {
  it('derives each folder from its child’s color, as a pastel of similar luminance', () => {
    const sources = [
      { id: ids[0], color: '#1f4f9a' },
      { id: ids[1], color: '#c0392b' },
      { id: ids[2], color: '#2e7d32' },
    ];
    const light = folderColors(sources, 'auto', { dark: false, accent: ACCENT });
    for (const [i, f] of light.entries()) {
      expect(hueGap(hslOf(f.fill)[0], hslOf(sources[i].color)[0])).toBeLessThan(0.02);
      expect(luminance(f.fill)).toBeGreaterThanOrEqual(0.44);
      expect(luminance(f.fill)).toBeLessThanOrEqual(0.7);
    }
    const dark = folderColors(sources, 'auto', { dark: true, accent: ACCENT });
    for (const f of dark) {
      expect(luminance(f.fill)).toBeGreaterThanOrEqual(0.07);
      expect(luminance(f.fill)).toBeLessThanOrEqual(0.145);
      expect(luminance(f.ink)).toBeGreaterThan(0.6);
    }
  });

  it('gives a child with no color a stable pastel from its id', () => {
    const a = folderColors([{ id: ids[3], color: null }], 'auto', { dark: false, accent: ACCENT });
    const b = folderColors([{ id: ids[3], color: '#888888' }], 'auto', {
      dark: false,
      accent: ACCENT,
    });
    expect(a).toEqual(b);
    expect(hueGap(hslOf(a[0].fill)[0], hashHue(ids[3]))).toBeLessThan(0.02);
    expect(hashHue(ids[3])).toBe(hashHue(ids[3]));
    expect(hashHue(ids[3])).not.toBe(hashHue(ids[4]));
  });

  it('pulls apart two neighbours of one hue', () => {
    const f = folderColors(
      [
        { id: ids[0], color: '#1f4f9a' },
        { id: ids[1], color: '#1f4f9a' },
      ],
      'auto',
      { dark: false, accent: ACCENT },
    );
    expect(f[0].fill).not.toBe(f[1].fill);
  });

  /** The smallest hue gap between any two fills, in degrees. */
  const minGap = (fills: string[]) => {
    let m = 360;
    for (let i = 0; i < fills.length; i++)
      for (let j = i + 1; j < fills.length; j++)
        m = Math.min(m, hueGap(hslOf(fills[i])[0], hslOf(fills[j])[0]) * 360);
    return m;
  };

  it('keeps every two folders of the stack apart, not just neighbours', () => {
    // Warm colors that sit close: rust, terracotta, amber, gold, then rust again two folders on.
    const warm = ['#b5562f', '#c0603a', '#c9a227', '#d18f2a', '#b85a33', '#b8325c', '#4f8a2b'];
    for (const dark of [false, true]) {
      const sources = warm.map((color, i) => ({ id: ids[i], color }));
      const fills = folderColors(sources, 'auto', { dark, accent: ACCENT }).map((c) => c.fill);
      // 28° apart, less a degree for rounding to #rrggbb.
      expect(minGap(fills), `${dark} ${fills}`).toBeGreaterThanOrEqual(27);
      // The first folder keeps its own hue.
      const first = dark ? darkHue(hslOf(warm[0])[0]) : hslOf(warm[0])[0];
      expect(hueGap(hslOf(fills[0])[0], first)).toBeLessThan(0.01);
    }
    // Seven folders of one blue still come out 28° apart.
    const same = ids.slice(0, 7).map((id) => ({ id, color: '#2f6db8' }));
    const fills = folderColors(same, 'auto', { dark: false, accent: ACCENT }).map((c) => c.fill);
    expect(minGap(fills)).toBeGreaterThanOrEqual(27);
  });

  it('moves a folder the least it takes, and only when it must', () => {
    const deg = (d: number) => d / 360;
    // Far apart already: nothing moves.
    expect(spreadHues([deg(10), deg(120), deg(240)])).toEqual([deg(10), deg(120), deg(240)]);
    // 18° and 46° are 28° apart; 30° clears neither and moves to the nearest hue that clears both.
    const [a, b, c] = spreadHues([deg(18), deg(46), deg(30)]).map((h) => Math.round(h * 360));
    expect([a, b]).toEqual([18, 46]);
    expect(Math.min(gapOf(deg(c), deg(18)), gapOf(deg(c), deg(46)))).toBeGreaterThanOrEqual(
      MIN_HUE_GAP - 1e-9,
    );
    expect(c).toBe(350);
    // Too many to fit: each still takes the hue farthest from the others, never a duplicate.
    const crowd = spreadHues(Array.from({ length: 16 }, () => deg(200)));
    expect(new Set(crowd.map((h) => Math.round(h * 360))).size).toBe(16);
  });

  it('fills the dark side with deep, saturated colors, never olive', () => {
    const colors = ['#c9a227', '#e0d040', '#9aa62a', '#7fae3a', '#b5562f', '#2f6db8', '#8a4fc0'];
    const sources = colors.map((color, i) => ({ id: ids[i], color }));
    for (const f of folderColors(sources, 'auto', { dark: true, accent: ACCENT })) {
      const [h, s] = hslOf(f.fill);
      expect(s, f.fill).toBeGreaterThanOrEqual(0.42);
      // No dark yellow: golds become amber, yellow-greens green.
      expect(h * 360 < 39 || h * 360 > 99, f.fill).toBe(true);
      expect(luminance(f.fill)).toBeGreaterThanOrEqual(0.07);
      expect(luminance(f.fill)).toBeLessThanOrEqual(0.145);
    }
    // Ids alone (hashed hues) never land on olive either.
    for (const f of folderColors(
      ids.map((id) => ({ id, color: null })),
      'auto',
      { dark: true, accent: ACCENT },
    )) {
      const h = hslOf(f.fill)[0] * 360;
      expect(h < 39 || h > 99, f.fill).toBe(true);
    }
  });

  it('turns dark golds amber or terracotta, never mustard, with ink that reads', () => {
    // The band is 26°–38°: every gold and yellow lands in it, the reds and oranges below it stay.
    for (let d = 26; d < 70; d += 2) {
      const h = darkHue(d / 360) * 360;
      expect(h, `${d}`).toBeGreaterThan(25.99);
      expect(h, `${d}`).toBeLessThan(38.01);
    }
    expect(darkHue(18 / 360) * 360).toBeCloseTo(18);
    // Studio's mustard (#7f6430, 40°), a gold, an ochre, a yellow and a pastel yellow: each one's
    // dark fill is amber or terracotta (red well over green, 26°–38°), saturated, AA with its ink.
    for (const color of ['#7f6430', '#c9a227', '#d4b77f', '#e0d040', PASTEL_SET[1]]) {
      const [f] = folderColors([{ id: ids[0], color }], 'auto', { dark: true, accent: ACCENT });
      const [h, s] = hslOf(f.fill);
      expect(h * 360, `${color} ${f.fill}`).toBeGreaterThanOrEqual(25.5);
      expect(h * 360, `${color} ${f.fill}`).toBeLessThan(38.5);
      expect(s, `${color} ${f.fill}`).toBeGreaterThanOrEqual(0.57);
      const [r, g] = [1, 3].map((i) => parseInt(f.fill.slice(i, i + 2), 16));
      expect(r - g, `${color} ${f.fill}`).toBeGreaterThanOrEqual(40);
      expect(contrastRatio(f.ink, f.fill), f.fill).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(f.soft, f.fill), f.fill).toBeGreaterThanOrEqual(4.5);
      expect(luminance(f.fill)).toBeLessThanOrEqual(0.145);
    }
    // The fixed schemes' golds turn too: pastel's yellow and earth's ochre and sand.
    for (const set of [PASTEL_SET, EARTH_SET] as const)
      for (const f of folderColors(
        set.map((_, i) => ({ id: ids[i], color: null })),
        set === PASTEL_SET ? 'pastel' : 'earth',
        { dark: true, accent: ACCENT },
      )) {
        const h = hslOf(f.fill)[0] * 360;
        expect(h < 39 || h > 99, f.fill).toBe(true);
        expect(contrastRatio(f.ink, f.fill), f.fill).toBeGreaterThanOrEqual(4.5);
      }
  });
});

describe('the fixed schemes', () => {
  it('pastel is the reference set on light pages, deeper on dark ones', () => {
    const sources = ids.slice(0, 7).map((id) => ({ id, color: null }));
    const light = folderColors(sources, 'pastel', { dark: false, accent: ACCENT });
    expect(light.map((c) => c.fill)).toEqual([...PASTEL_SET, PASTEL_SET[0]]);
    const dark = folderColors(sources, 'pastel', { dark: true, accent: ACCENT });
    expect(luminance(dark[0].fill)).toBeLessThan(0.145);
    expect(hueGap(hslOf(dark[3].fill)[0], hslOf(PASTEL_SET[3])[0])).toBeLessThan(0.02);
  });

  it('earth is its muted set', () => {
    const sources = ids.slice(0, 6).map((id) => ({ id, color: '#ff0000' }));
    const light = folderColors(sources, 'earth', { dark: false, accent: ACCENT });
    expect(light.map((c) => c.fill)).toEqual(EARTH_SET);
  });

  it('mono tints the accent', () => {
    const f = folderColors(
      ids.slice(0, 4).map((id) => ({ id, color: null })),
      'mono',
      { dark: false, accent: '#2f5bd3' },
    );
    for (const c of f) expect(hueGap(hslOf(c.fill)[0], hslOf('#2f5bd3')[0])).toBeLessThan(0.01);
    expect(new Set(f.map((c) => c.fill)).size).toBe(4);
  });
});

describe('ink', () => {
  it('meets AA on every fill of every scheme, light and dark', () => {
    const colors = [null, '#1f4f9a', '#ffe066', '#c0392b', '#2e7d32', '#7c3aed', '#00bcd4'];
    const sources = ids.map((id, i) => ({ id, color: colors[i % colors.length] }));
    // Spread fills too: every hue round the wheel, a stack of one color, a crowd past the room.
    const sweep = Array.from({ length: 36 }, (_, i) => ({
      id: `sweep-${i}`,
      color: `hsl-${i}`,
    })).map((s, i) => ({ ...s, color: fromHsl(i / 36, 0.7, 0.5) }));
    for (const stack of [sweep, sweep.map((s) => ({ ...s, color: '#c9a227' })), sweep.slice(0, 9)])
      for (const dark of [false, true])
        for (const c of folderColors(stack, 'auto', { dark, accent: ACCENT })) {
          expect(contrastRatio(c.ink, c.fill), `${dark} ${c.fill}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(c.soft, c.fill)).toBeGreaterThanOrEqual(4.5);
        }
    for (const palette of CHILDREN_PALETTES)
      for (const dark of [false, true])
        for (const accent of [ACCENT, '#ffe066', '#111111', '#2f5bd3'])
          for (const c of folderColors(sources, palette, { dark, accent })) {
            expect(
              contrastRatio(c.ink, c.fill),
              `${palette} ${dark} ${c.fill}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(c.soft, c.fill)).toBeGreaterThanOrEqual(4.5);
          }
  });

  it('is dark on a light fill and light on a dark one', () => {
    expect(luminance(inkOn('#ffadb5').ink)).toBeLessThan(0.05);
    expect(luminance(inkOn(soften(0.6, 0.5, true)).ink)).toBeGreaterThan(0.6);
  });
});

describe('paletteSwatches', () => {
  it('shows three fills of a scheme', () => {
    expect(paletteSwatches('pastel', { dark: false, accent: ACCENT })).toEqual(
      PASTEL_SET.slice(0, 3),
    );
    expect(paletteSwatches('auto', { dark: false, accent: ACCENT })).toHaveLength(3);
  });
});

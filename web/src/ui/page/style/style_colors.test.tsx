// vitest:page_style_picks (WP-10.15, ADR-0013 §3): what the Style panel's pickers write and show.
// A custom gradient (start, end, direction) is a valid backdrop and paints from CSS only; the new
// patterns validate; the suggested text color reads on any document color; a preset is "the
// current style" only while the page still looks like it.
import { describe, expect, it } from 'vitest';
import {
  BACKDROPS,
  BACKDROP_KINDS,
  FONTS,
  PAGE_CARD_STYLES,
  PRESETS,
  backdropCss,
  contrastRatio,
  customGradient,
  normalizePageStyle,
  parseGradient,
  presetPatch,
  readPageProps,
  readableOn,
  styleMatchesPreset,
  textColorFor,
} from '@/core/page/style';
import { hasMessage } from '@/messages/t';

describe('custom gradients', () => {
  it('round-trips start, end and direction through the stored value', () => {
    const value = customGradient({ from: '#FFAA00', to: '#3355ff', angle: 135 });
    expect(value).toBe('linear:135:#ffaa00:#3355ff');
    expect(parseGradient(value)).toEqual({ from: '#ffaa00', to: '#3355ff', angle: 135 });
    expect(parseGradient('sunrise')).toBeNull();
    expect(parseGradient('linear:400:#ffaa00:#3355ff')).toBeNull();
    expect(parseGradient('linear:90:#ffaa00:red')).toBeNull();
  });

  it('is a valid gradient backdrop; junk is not', () => {
    const backdrop = { kind: 'gradient', value: 'linear:90:#ffaa00:#3355ff' };
    expect(readPageProps({ backdrop }).backdrop).toEqual({
      ...backdrop,
      mode: 'immersive',
      blur: 0,
    });
    for (const value of ['linear:90:#ffaa00', 'linear:90:#ffaa00:#3355ff;x', 'radial:1:#000000']) {
      expect(readPageProps({ backdrop: { kind: 'gradient', value } })).toEqual({});
    }
    expect(
      readPageProps({ backdrop: { kind: 'pattern', value: 'linear:90:#ffaa00:#3355ff' } }),
    ).toEqual({});
  });

  it('paints from its colors, faded under the wash', () => {
    const style = normalizePageStyle({
      backdrop: { kind: 'gradient', value: 'linear:45:#112233:#445566' },
    });
    const css = backdropCss(style);
    expect(css.backgroundColor).toBe('#112233');
    expect(css.backgroundImage).toContain('linear-gradient(45deg, #112233 0%, #445566 100%)');
    expect(css.backgroundImage).not.toMatch(/url\(|https?:|[;{}]/);
    const faded = backdropCss({ ...style, backdrop: { ...style.backdrop, mode: 'faded' } });
    expect(faded.backgroundImage!.startsWith('linear-gradient(color-mix(')).toBe(true);
  });
});

describe('patterns', () => {
  it.each(['grid', 'dots', 'lines', 'noise', 'paper'])('offers %s as a pattern', (id) => {
    expect(BACKDROPS[id]?.kind).toBe('pattern');
    expect(readPageProps({ backdrop: { kind: 'pattern', value: id } }).backdrop?.value).toBe(id);
  });
});

describe('textColorFor', () => {
  it.each([
    '#ffffff',
    '#000000',
    '#777777',
    '#808080',
    '#fbf8f1',
    '#11141b',
    '#ff0000',
    '#00ff00',
    '#2f55c4',
    '#ffd27a',
    '#1b1930',
  ])('suggests a text color that reads on %s', (ground) => {
    const text = textColorFor(ground);
    expect(text).toMatch(/^#[0-9a-f]{6}$/);
    expect(contrastRatio(text, ground)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a hint of the ground hue', () => {
    const text = textColorFor('#f2f8f3');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16));
    expect(g).toBeGreaterThanOrEqual(r);
    expect(g).toBeGreaterThanOrEqual(b);
  });
});

describe('readableOn', () => {
  const hue = (c: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    return [r, g, b].indexOf(Math.max(r, g, b));
  };

  it.each([
    ['#ffd84d', '#ffffff'],
    ['#7ab8ff', '#fbf8f1'],
    ['#1f4f9a', '#11141b'],
    ['#be185d', '#1b1930'],
    ['#777777', '#808080'],
    ['#00ff00', '#ffffff'],
  ])('turns %s into an accent that reads on %s, keeping its hue', (accent, ground) => {
    const fixed = readableOn(accent, ground);
    expect(fixed).toMatch(/^#[0-9a-f]{6}$/);
    expect(contrastRatio(fixed, ground)).toBeGreaterThanOrEqual(4.5);
    if (accent !== '#777777') expect(hue(fixed)).toBe(hue(accent));
  });

  it('leaves a color that already reads alone', () => {
    expect(readableOn('#2f5bd3', '#ffffff')).toBe('#2f5bd3');
  });
});

describe('styleMatchesPreset', () => {
  it('marks the preset the page shows, and no longer once the page changes its look', () => {
    const paper = normalizePageStyle(presetPatch('paper'));
    expect(styleMatchesPreset(paper, 'paper')).toBe(true);
    expect(styleMatchesPreset(paper, 'original')).toBe(false);
    expect(styleMatchesPreset(normalizePageStyle({}), 'original')).toBe(true);
    const changed = normalizePageStyle({ preset: 'paper', font: 'mono' });
    expect(styleMatchesPreset(changed, 'paper')).toBe(false);
    const wide = normalizePageStyle({ preset: 'paper', wide: true, cover_height: 300 });
    expect(styleMatchesPreset(wide, 'paper')).toBe(true);
  });

  it('every preset matches itself only', () => {
    for (const p of PRESETS) {
      const style = normalizePageStyle({ preset: p.id });
      expect(PRESETS.filter((q) => styleMatchesPreset(style, q.id)).map((q) => q.id)).toEqual([
        p.id,
      ]);
    }
  });
});

describe('the catalog', () => {
  it('names every backdrop, backdrop kind, font and card style the pickers build', () => {
    const keys = [
      ...Object.keys(BACKDROPS).map((id) => `page.backdrop.${id}`),
      ...BACKDROP_KINDS.map((k) => `page.style.kind.${k}`),
      ...FONTS.flatMap((f) => [`page.style.font.${f}`, `page.style.fontFace.${f}`]),
      ...['library', ...PAGE_CARD_STYLES].map((c) => `page.style.cards.${c}`),
    ];
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
  });
});

// Palettes, colors that adapt to their ground, and textures that blend (2026-11-12).
import { describe, expect, it } from 'vitest';
import { PALETTES, currentPalette, palettePatch } from './palettes';
import {
  adaptColor,
  backdropDark,
  contrastRatio,
  isDarkColor,
  normalizePageStyle,
  shownColors,
  textureLayers,
  TEXTURES,
} from './style';

describe('palettes', () => {
  it.each(PALETTES.map((p) => [p.id, p] as const))(
    '%s reads: text 7:1, heading and accent 4.5:1',
    (_, p) => {
      expect(contrastRatio(p.text, p.doc)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(p.heading, p.doc)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.accent, p.doc)).toBeGreaterThanOrEqual(4.5);
      expect(isDarkColor(p.doc)).toBe(p.dark);
      expect(isDarkColor(p.ground)).toBe(p.dark);
    },
  );

  it('a pick writes the document colors and the backdrop of a page with none', () => {
    const patch = palettePatch('midnight', normalizePageStyle({}));
    expect(patch).toMatchObject({
      doc_color: '#121a2b',
      text_color: '#d9e1f0',
      heading_color: '#f5f8fe',
      accent: '#80a8ff',
      backdrop: { kind: 'color', value: '#090f1d' },
    });
    const style = normalizePageStyle(patch);
    expect(currentPalette(style)).toBe('midnight');
    expect(style.headingColor).toBe('#f5f8fe');
  });

  it('replaces a backdrop of the other tone, keeps one of its own tone and a picture', () => {
    // The paper preset's backdrop is a pale pattern.
    expect(palettePatch('ink', normalizePageStyle({ preset: 'paper' })).backdrop).toMatchObject({
      kind: 'color',
    });
    expect(palettePatch('paper', normalizePageStyle({ preset: 'paper' })).backdrop).toBeUndefined();
    const picture = normalizePageStyle({
      backdrop: { kind: 'image', value: '0190d5a8-0000-7000-8000-000000000001', mode: 'immersive' },
    });
    expect(palettePatch('ink', picture).backdrop).toBeUndefined();
  });

  it('an unknown palette writes nothing', () => {
    expect(palettePatch('nope', normalizePageStyle({}))).toEqual({});
  });
});

describe('colors that adapt to their ground', () => {
  it('a color that reads stays as it is', () => {
    expect(adaptColor('#1d2a5a', '#ffffff')).toBe('#1d2a5a');
  });

  it('dark text on a dark ground turns light in its own hue', () => {
    const shown = adaptColor('#1d2a5a', '#16181c');
    expect(contrastRatio(shown, '#16181c')).toBeGreaterThanOrEqual(4.5);
    expect(isDarkColor(shown)).toBe(false);
    expect(adaptColor(shown, '#ffffff')).not.toBe(shown);
  });

  it('light text on a light ground turns dark', () => {
    const shown = adaptColor('#fff4d6', '#fbf8f1');
    expect(contrastRatio(shown, '#fbf8f1')).toBeGreaterThanOrEqual(4.5);
    expect(isDarkColor(shown)).toBe(true);
  });

  it('shownColors: text at 4.5:1, heading and accent at 3:1; no ground, as set', () => {
    const style = normalizePageStyle({
      text_color: '#17191c',
      heading_color: '#2a2620',
      accent: '#2f55c4',
    });
    const dark = shownColors(style, '#1d1f22');
    expect(contrastRatio(dark.text!, '#1d1f22')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.heading!, '#1d1f22')).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(dark.accent!, '#1d1f22')).toBeGreaterThanOrEqual(3);
    expect(shownColors(style, '#ffffff')).toEqual({
      text: '#17191c',
      heading: '#2a2620',
      accent: '#2f55c4',
    });
    expect(shownColors(style, null).text).toBe('#17191c');
  });

  it('backdropDark: a color, a preset pattern, a custom gradient; none and a picture are unknown', () => {
    const at = (backdrop: unknown) => backdropDark(normalizePageStyle({ backdrop }));
    expect(at({ kind: 'color', value: '#0d0d0f', mode: 'immersive' })).toBe(true);
    expect(at({ kind: 'color', value: '#f4efe6', mode: 'immersive' })).toBe(false);
    expect(backdropDark(normalizePageStyle({ preset: 'paper' }))).toBe(false);
    expect(at({ kind: 'gradient', value: 'linear:180:#0d0d0f:#1b2a49', mode: 'immersive' })).toBe(
      true,
    );
    expect(backdropDark(normalizePageStyle({}))).toBeNull();
    expect(
      at({ kind: 'image', value: '0190d5a8-0000-7000-8000-000000000001', mode: 'immersive' }),
    ).toBeNull();
  });
});

describe('patterns', () => {
  it.each(TEXTURES.filter((x) => x !== 'none'))('%s: CSS gradients in the ground ink', (x) => {
    for (const dark of [false, true]) {
      const t = textureLayers(x, dark)!;
      expect(t.base.backgroundImage).toMatch(/gradient\(/);
      expect(t.base.backgroundImage).not.toMatch(/url\(/);
    }
  });

  it('only the grain lies on the document sheet', () => {
    expect(TEXTURES.filter((x) => textureLayers(x, false)?.onSheet)).toEqual(['grain']);
  });

  it('none draws nothing; paper and film are gone and read as none', () => {
    expect(textureLayers('none', false)).toBeNull();
    expect(normalizePageStyle({ texture: 'paper' }).texture).toBe('none');
    expect(normalizePageStyle({ texture: 'film' }).texture).toBe('none');
  });
});

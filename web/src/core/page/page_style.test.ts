// vitest:page_style (WP-10.14, ADR-0013 §3): the page block's style props are validated on read,
// the style gallery's presets are readable (text on the document color at least 4.5:1) and built
// from CSS only, and "From this collection" derives readable colors from an image.
import { describe, expect, it } from 'vitest';
import { hasMessage } from '@/messages/t';
import {
  BACKDROPS,
  DEFAULT_STYLE,
  PRESETS,
  backdropCss,
  contrastRatio,
  docColorsFromImage,
  imageBackdropPatch,
  normalizePageStyle,
  presetPatch,
  readPageProps,
  styleValue,
} from './style';

const ITEM = '01920000-0000-7000-8000-0000000000a1';

describe('readPageProps', () => {
  it('keeps every valid key, lower-cases colors and clamps numbers', () => {
    expect(
      readPageProps({
        backdrop: { kind: 'color', value: '#AABBCC', mode: 'faded', blur: 12 },
        doc_color: '#FFFFFF',
        text_color: '#111111',
        accent: '#2F5BD3',
        cover: ITEM,
        cover_height: 9000,
        font: 'serif',
        separator: 'wave',
        wide: true,
        card_style: 'polaroid',
        preset: 'paper',
        rest_layout: 'bento',
        rest_size: 7,
        rest_title: '  Loose ends  ',
      }),
    ).toEqual({
      backdrop: { kind: 'color', value: '#aabbcc', mode: 'faded', blur: 12 },
      doc_color: '#ffffff',
      text_color: '#111111',
      accent: '#2f5bd3',
      cover: ITEM,
      cover_height: 560,
      font: 'serif',
      separator: 'wave',
      wide: true,
      card_style: 'polaroid',
      preset: 'paper',
      rest_layout: 'bento',
      rest_size: 4,
      rest_title: 'Loose ends',
    });
  });

  it.each([
    ['backdrop', { kind: 'laser' }],
    ['backdrop', { kind: 'color', value: 'red' }],
    ['backdrop', { kind: 'gradient', value: 'no-such-gradient' }],
    ['backdrop', { kind: 'gradient', value: 'paper' }],
    ['backdrop', { kind: 'image', value: 'https://example.com/a.jpg' }],
    ['backdrop', 'sunrise'],
    ['doc_color', 'white'],
    ['text_color', '#12345'],
    ['accent', 42],
    ['cover', 'not an id'],
    ['cover_height', 'tall'],
    ['font', 'comic'],
    ['separator', 'zigzag'],
    ['wide', 'yes'],
    ['card_style', 'glass'],
    ['preset', 'no-such-preset'],
    ['rest_layout', 'carousel'],
    ['rest_size', 1.5],
    ['rest_title', '   '],
    ['children_look', 'carousel'],
    ['children_palette', 'neon'],
    ['children_hover', true],
  ])('drops an invalid %s (%j)', (key, value) => {
    expect(readPageProps({ [key]: value })).toEqual({});
  });

  it('keeps unknown keys out and survives junk', () => {
    expect(readPageProps({ sparkle: true })).toEqual({});
    expect(readPageProps(null)).toEqual({});
    expect(readPageProps('{"font":"mono"}')).toEqual({ font: 'mono' });
    expect(readPageProps('{broken')).toEqual({});
    expect(readPageProps([1, 2])).toEqual({});
  });

  it('fills backdrop mode and blur, and clamps blur', () => {
    expect(readPageProps({ backdrop: { kind: 'gradient', value: 'sunrise' } }).backdrop).toEqual({
      kind: 'gradient',
      value: 'sunrise',
      mode: 'immersive',
      blur: 0,
    });
    expect(
      readPageProps({ backdrop: { kind: 'image', value: ITEM, mode: 'odd', blur: 300 } }).backdrop,
    ).toEqual({ kind: 'image', value: ITEM, mode: 'immersive', blur: 40 });
    expect(readPageProps({ backdrop: { kind: 'none', value: 'x' } }).backdrop).toEqual({
      kind: 'none',
      value: null,
      mode: 'immersive',
      blur: 0,
    });
  });
});

describe('normalizePageStyle', () => {
  it('gives the defaults for an empty page', () => {
    expect(normalizePageStyle(null)).toEqual(DEFAULT_STYLE);
    expect(DEFAULT_STYLE).toMatchObject({
      preset: 'original',
      backdrop: { kind: 'none', value: null },
      docColor: null,
      textColor: null,
      accent: null,
      font: 'default',
      separator: 'line',
      wide: false,
      cardStyle: null,
      restLayout: 'masonry',
      restSize: 2,
      restTitle: null,
      dark: null,
    });
  });

  it('takes the preset values, and the page own values over them', () => {
    const paper = PRESETS.find((p) => p.id === 'paper')!;
    const style = normalizePageStyle({ preset: 'paper', text_color: '#000000', wide: true });
    expect(style.preset).toBe('paper');
    expect(style.backdrop).toEqual(paper.backdrop);
    expect(style.docColor).toBe(paper.doc_color);
    expect(style.textColor).toBe('#000000');
    expect(style.font).toBe(paper.font);
    expect(style.separator).toBe(paper.separator);
    expect(style.wide).toBe(true);
  });

  it('tells dark from light by the document color', () => {
    expect(normalizePageStyle({ preset: 'ink' }).dark).toBe(true);
    expect(normalizePageStyle({ preset: 'paper' }).dark).toBe(false);
    expect(normalizePageStyle({ doc_color: '#101010' }).dark).toBe(true);
    expect(normalizePageStyle({ doc_color: '#fafafa' }).dark).toBe(false);
  });
});

describe('the subcollections look (WP-10.62)', () => {
  it('reads the look, the scheme and the hover; absent means cards, auto and lift', () => {
    expect(
      readPageProps({
        children_look: 'folders',
        children_palette: 'earth',
        children_hover: 'tilt',
      }),
    ).toEqual({ children_look: 'folders', children_palette: 'earth', children_hover: 'tilt' });
    expect(normalizePageStyle(null)).toMatchObject({
      childrenLook: 'cards',
      childrenPalette: 'auto',
      childrenHover: 'lift',
    });
    expect(
      normalizePageStyle({ children_look: 'folders', children_palette: 'mono' }),
    ).toMatchObject({ childrenLook: 'folders', childrenPalette: 'mono', childrenHover: 'lift' });
  });

  it('validates each key for a write', () => {
    expect(styleValue('children_look', 'folders')).toBe('folders');
    expect(styleValue('children_look', 'piles')).toBeUndefined();
    expect(styleValue('children_palette', 'pastel')).toBe('pastel');
    expect(styleValue('children_hover', null)).toBeNull();
  });
});

describe('styleValue', () => {
  it('validates one key for a write; null clears it', () => {
    expect(styleValue('font', 'mono')).toBe('mono');
    expect(styleValue('font', 'comic')).toBeUndefined();
    expect(styleValue('font', null)).toBeNull();
    expect(styleValue('doc_color', '#ABCDEF')).toBe('#abcdef');
    expect(styleValue('rest_size', 9)).toBe(4);
    expect(styleValue('sparkle', true)).toBeUndefined();
  });
});

describe('the style gallery', () => {
  it('has original first and at least twelve distinct, named presets', () => {
    expect(PRESETS[0].id).toBe('original');
    expect(PRESETS[0].backdrop.kind).toBe('none');
    expect(PRESETS[0].doc_color).toBeNull();
    expect(PRESETS.length).toBeGreaterThanOrEqual(13);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const id of ['sunrise', 'golden_hour', 'sunset', 'paper', 'linen', 'ink', 'darkroom']) {
      expect(PRESETS.some((p) => p.id === id)).toBe(true);
    }
    for (const id of ['meadow', 'blueprint', 'dusk', 'terminal']) {
      expect(PRESETS.some((p) => p.id === id)).toBe(true);
    }
    const looks = new Set(PRESETS.map((p) => `${p.backdrop.value}|${p.doc_color}|${p.text_color}`));
    expect(looks.size).toBe(PRESETS.length);
  });

  it('names every preset in the catalog', () => {
    for (const p of PRESETS) {
      expect(p.name).toBe(`pagePreset.${p.id}`);
      expect(hasMessage(p.name), p.name).toBe(true);
    }
  });

  it.each(PRESETS.filter((p) => p.doc_color !== null).map((p) => [p.id, p] as const))(
    '%s: text and accent read on the document color',
    (_, p) => {
      expect(contrastRatio(p.text_color!, p.doc_color!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.accent!, p.doc_color!)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('validates as page props', () => {
    for (const p of PRESETS) {
      const props = readPageProps({
        backdrop: p.backdrop,
        font: p.font,
        separator: p.separator,
        preset: p.id,
      });
      expect(props.preset).toBe(p.id);
      expect(props.backdrop).toEqual(p.backdrop);
    }
  });

  it('builds every backdrop from CSS and inline data only', () => {
    for (const [id, b] of Object.entries(BACKDROPS)) {
      const urls = [...b.image.matchAll(/url\("([^"]*)"\)/g)].map((m) => m[1]);
      for (const url of urls) expect(url.startsWith('data:image/svg+xml,'), id).toBe(true);
      expect(b.image).not.toMatch(/https?:/);
      expect(b.image).not.toMatch(/[;{}]|expression|javascript/i);
      expect(b.color).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(Object.values(BACKDROPS).some((b) => b.image.includes('feTurbulence'))).toBe(true);
    expect(Object.values(BACKDROPS).some((b) => b.kind === 'pattern')).toBe(true);
  });

  it('writes a preset by clearing the page own look, not its cover or layout', () => {
    expect(presetPatch('dusk')).toEqual({
      preset: 'dusk',
      backdrop: null,
      doc_color: null,
      text_color: null,
      heading_color: null,
      accent: null,
      font: null,
      separator: null,
      card_style: null,
      texture: null,
    });
  });
});

describe('backdropCss', () => {
  it('is empty without a backdrop', () => {
    expect(backdropCss(DEFAULT_STYLE)).toEqual({});
  });

  it('paints a color', () => {
    const style = normalizePageStyle({ backdrop: { kind: 'color', value: '#336699' } });
    expect(backdropCss(style)).toEqual({ backgroundColor: '#336699' });
  });

  it('paints a gradient or pattern with its sizes', () => {
    const css = backdropCss(normalizePageStyle({ preset: 'blueprint' }));
    expect(css.backgroundColor).toBe(BACKDROPS.blueprint.color);
    expect(css.backgroundImage).toBe(BACKDROPS.blueprint.image);
    expect(css.backgroundSize).toBe(BACKDROPS.blueprint.size);
  });

  it('shows an image backdrop only from a safe URL, faded over the document color', () => {
    const style = normalizePageStyle({
      backdrop: { kind: 'image', value: ITEM, mode: 'faded', blur: 8 },
      doc_color: '#ffeedd',
    });
    const css = backdropCss(style, 'blob:https://saver.example/1234');
    expect(css.backgroundImage).toBe(
      'linear-gradient(rgba(255, 238, 221, 0.72), rgba(255, 238, 221, 0.72)), url("blob:https://saver.example/1234")',
    );
    expect(css.backgroundSize).toBe('cover');
    expect(css.backgroundPosition).toBe('center');
    expect(css.filter).toBe('blur(8px)');
    expect(css.transform).toBe('scale(1.06)');
    expect(backdropCss(style, 'javascript:alert(1)')).toEqual({});
    expect(backdropCss(style, 'https://tracker.example/x.png')).toEqual({});
    expect(backdropCss(style)).toEqual({});
    expect(backdropCss(style, 'blob:x") ; background: red')).toEqual({
      ...css,
      backgroundImage:
        'linear-gradient(rgba(255, 238, 221, 0.72), rgba(255, 238, 221, 0.72)), url("blob:x\\") ; background: red")',
    });
  });

  it('immersive images have no wash', () => {
    const style = normalizePageStyle({ backdrop: { kind: 'image', value: ITEM } });
    expect(backdropCss(style, 'data:image/png;base64,AAAA').backgroundImage).toBe(
      'url("data:image/png;base64,AAAA")',
    );
  });
});

describe('docColorsFromImage', () => {
  it.each(['#d23c3c', '#f5e6c8', '#1b2a49', '#00ff00', '#777777', '#ffffff', '#000000', '#3399ff'])(
    'derives readable colors from %s',
    (dominant) => {
      const c = docColorsFromImage(dominant);
      expect(c.doc_color).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrastRatio(c.text_color, c.doc_color)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accent, c.doc_color)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('keeps the image hue and follows its lightness', () => {
    expect(docColorsFromImage('#1b2a49').dark).toBe(true);
    expect(docColorsFromImage('#f5e6c8').dark).toBe(false);
    const red = docColorsFromImage('#d23c3c');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(red.doc_color.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
  });

  it('falls back to neutral colors for a missing or broken color', () => {
    const c = docColorsFromImage(null);
    expect(contrastRatio(c.text_color, c.doc_color)).toBeGreaterThanOrEqual(4.5);
    expect(docColorsFromImage('nope')).toEqual(c);
  });

  it('makes the whole "From this collection" patch', () => {
    const colors = docColorsFromImage('#1b2a49');
    expect(imageBackdropPatch(ITEM, '#1b2a49', 'faded')).toEqual({
      preset: null,
      backdrop: { kind: 'image', value: ITEM, mode: 'faded', blur: 0 },
      doc_color: colors.doc_color,
      text_color: colors.text_color,
      heading_color: null,
      accent: colors.accent,
    });
  });
});

describe('contrastRatio', () => {
  it('matches WCAG', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });
});

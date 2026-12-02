// A collection title's looks and colours (2026-11-21, mockup E; the user: "for projects lets add
// the ability to edit the text more stylized. custom fonts (GOogle fonts), colors, styles, etc."):
// the editor's eight named looks, its swatches, and how a stored title style becomes paint on a
// ground. A look's colour is a pair (one for light grounds, one for dark), so a look reads on any
// page and follows the theme; a colour the user adjusted is kept as picked, and the editor warns
// (with a Fix) when it does not reach 3:1 on the page. Cards and other small surfaces make it read
// on what is behind them.
import type { CSSProperties } from 'react';
import { TITLE_AMOUNT, type TitleSize, type TitleStyle } from '@/core/page/identity_props';
import { contrastRatio, readableOn, type PageFont } from '@/core/page/style';
import { PAIR_CONTRAST } from '@/data/wada';
import { titleTypeCss } from '@/ui/look/title_fonts';

/** A colour for light grounds and one for dark grounds. */
export type ColorPair = readonly [light: string, dark: string];

export interface TitleLook {
  id: string;
  /** Everything but the colour. */
  type: Required<
    Pick<TitleStyle, 'font' | 'weight' | 'tracking' | 'case' | 'italic' | 'effect' | 'intro'>
  >;
  color?: ColorPair;
  /** Gradient stops for light grounds and for dark grounds (Sanzo Wada's combinations). */
  gradient?: readonly [readonly string[], readonly string[]];
}

/** The swatches (and the looks' colours): ink and cream, gold, ember, rose, sage, sky, plum. */
export const TITLE_SWATCHES: readonly { id: string; pair: ColorPair }[] = [
  { id: 'ink', pair: ['#2a2118', '#f5ecdf'] },
  { id: 'gold', pair: ['#8a5f0c', '#f0c46a'] },
  { id: 'ember', pair: ['#b0441a', '#ef8a55'] },
  { id: 'rose', pair: ['#a8475b', '#e9a3b0'] },
  { id: 'sage', pair: ['#4f6b45', '#b7c9a8'] },
  { id: 'sky', pair: ['#2f5ea8', '#a9c4ff'] },
  { id: 'plum', pair: ['#6d3f7a', '#d3b0e0'] },
];
const swatch = (id: string): ColorPair => TITLE_SWATCHES.find((s) => s.id === id)!.pair;

const plain = { case: 'none', italic: false, effect: 'none' } as const;

/** The eight looks, in the editor's order (the approved mockup E). */
export const TITLE_LOOKS: readonly TitleLook[] = [
  {
    id: 'editorial',
    type: { ...plain, font: 'newsreader', weight: 500, tracking: -2, intro: 'ink-bleed' },
    color: swatch('ink'),
  },
  {
    id: 'ink-soft',
    type: {
      ...plain,
      font: 'fraunces',
      weight: 600,
      tracking: -3,
      effect: 'ink',
      intro: 'ink-drying',
    },
    color: swatch('gold'),
  },
  {
    id: 'magazine-caps',
    type: {
      ...plain,
      font: 'bodoni-moda',
      weight: 800,
      tracking: 6,
      case: 'upper',
      intro: 'word-rise',
    },
    color: swatch('ink'),
  },
  {
    id: 'italic-note',
    type: {
      ...plain,
      font: 'instrument-serif',
      weight: 400,
      tracking: -1,
      italic: true,
      intro: 'underline',
    },
    color: swatch('rose'),
  },
  {
    id: 'poster',
    type: {
      ...plain,
      font: 'bricolage-grotesque',
      weight: 800,
      tracking: -5,
      effect: 'extrude',
      intro: 'word-rise',
    },
    color: swatch('ember'),
  },
  {
    id: 'label',
    type: {
      ...plain,
      font: 'jetbrains-mono',
      weight: 500,
      tracking: 12,
      case: 'upper',
      intro: 'none',
    },
    color: swatch('sage'),
  },
  {
    id: 'outline',
    type: {
      ...plain,
      font: 'dm-serif-display',
      weight: 400,
      tracking: 0,
      effect: 'outline',
      intro: 'underline',
    },
    color: swatch('gold'),
  },
  {
    id: 'sunset',
    type: { ...plain, font: 'fraunces', weight: 800, tracking: -3, intro: 'ink-bleed' },
    // Wada v2-s-04 (Burnt Sienna, Old Rose, Red) on light; v1-315 (Golden Yellow, Grenadine Pink,
    // Eupatorium Purple) on dark.
    gradient: [
      ['#b7582b', '#d56f79', '#ae2b45'],
      ['#f2aa52', '#ef8364', '#c25890'],
    ],
  },
];

export function titleLook(id: string | null | undefined): TitleLook | null {
  return (id && TITLE_LOOKS.find((l) => l.id === id)) || null;
}

const worst = (stops: readonly string[], ground: string) =>
  Math.min(...stops.map((s) => contrastRatio(s, ground)));

/** The colour of a pair that reads better on `ground`. */
export function onGround(pair: ColorPair, ground: string): string {
  return contrastRatio(pair[0], ground) >= contrastRatio(pair[1], ground) ? pair[0] : pair[1];
}

function stopsOnGround(
  pair: readonly [readonly string[], readonly string[]],
  ground: string,
): string[] {
  return [...(worst(pair[0], ground) >= worst(pair[1], ground) ? pair[0] : pair[1])];
}

/** The style a look writes on a ground: all its fields, its colour for that ground. */
export function lookStyle(look: TitleLook, ground: string): TitleStyle {
  return {
    look: look.id,
    ...look.type,
    color: look.color ? onGround(look.color, ground) : null,
    gradient: look.gradient ? stopsOnGround(look.gradient, ground) : null,
  };
}

/**
 * A look picked over `prev`: the look whole, with the title's size and fit kept (they are layout,
 * not part of a look), and not edited.
 */
export function pickLook(look: TitleLook, ground: string, prev: TitleStyle | null): TitleStyle {
  const out = lookStyle(look, ground);
  if (prev?.size) out.size = prev.size;
  if (prev?.fit !== undefined) out.fit = prev.fit;
  return out;
}

/** The style's look was adjusted since it was picked (the editor's "Edited" and Revert). */
export function isEdited(style: TitleStyle | null | undefined): boolean {
  return Boolean(titleLook(style?.look) && style?.edited);
}

/** A title's colour: one colour, a gradient's stops, or neither (the page's heading colour). */
export interface TitlePaint {
  color: string | null;
  gradient: string[] | null;
}

/**
 * The colour a title style shows on `ground`. A look unchanged since it was picked takes its
 * colour for this ground (so it follows the theme); any other shows its own colour.
 */
export function titlePaint(style: TitleStyle | null | undefined, ground: string): TitlePaint {
  const look = style?.edited ? null : titleLook(style?.look);
  if (look?.gradient) return { color: null, gradient: stopsOnGround(look.gradient, ground) };
  if (look?.color) return { color: onGround(look.color, ground), gradient: null };
  return { color: style?.color ?? null, gradient: style?.gradient ?? null };
}

/** WCAG 1.4.3 for text under large size (24 px, or 18.66 px bold): 4.5:1. */
export const SMALL_TEXT_CONTRAST = 4.5;

/**
 * The contrast a styled name needs at `px` (unknown: small) and `weight`: large text (24 px, or
 * 18.66 px at 700 or more) 3:1, else 4.5:1. Home cards, piles and the rail flyout are all small.
 */
export function titleContrast(px: number | undefined, weight: number | undefined): number {
  const large = px !== undefined && (px >= 24 || (px >= 18.66 && (weight ?? 400) >= 700));
  return large ? PAIR_CONTRAST : SMALL_TEXT_CONTRAST;
}

/** The paint made to read on a surface's ground (a card, a pile), each colour at `ratio`. */
export function paintOn(paint: TitlePaint, ground: string, ratio = PAIR_CONTRAST): TitlePaint {
  return {
    color: paint.color ? readableOn(paint.color, ground, ratio) : null,
    gradient: paint.gradient?.map((c) => readableOn(c, ground, ratio)) ?? null,
  };
}

/** The colours that must read: the gradient's stops, or the one colour; none for the default. */
export function paintStops(paint: TitlePaint): string[] {
  return paint.gradient ?? (paint.color ? [paint.color] : []);
}

/** Whether every colour of the title reaches 3:1 (large text) on `ground`. */
export function titleReads(style: TitleStyle | null | undefined, ground: string): boolean {
  return paintStops(titlePaint(style, ground)).every(
    (c) => contrastRatio(c, ground) >= PAIR_CONTRAST,
  );
}

/**
 * The style with each colour nudged in lightness until it reads at 3:1 on `ground` (Fix): an
 * edit of its look, no longer a Wada combination's colours.
 */
export function fixContrast(style: TitleStyle, ground: string): TitleStyle {
  const fixed = paintOn(titlePaint(style, ground), ground);
  return edit(style, { color: fixed.color, gradient: fixed.gradient, combo: null });
}

/** `style` with `patch`, marked edited when it came from a look. */
export function edit(style: TitleStyle, patch: Partial<TitleStyle>): TitleStyle {
  const out = { ...style, ...patch };
  if (titleLook(out.look)) out.edited = true;
  else delete out.edited;
  return out;
}

/** The worst contrast of the title's colours on `ground` (none: the page's own heading). */
export function titleRatio(style: TitleStyle | null | undefined, ground: string): number | null {
  const stops = paintStops(titlePaint(style, ground));
  return stops.length ? Math.min(...stops.map((c) => contrastRatio(c, ground))) : null;
}

/**
 * Where the editor's Adjust starts from on a title with no style: the face the page's font gives
 * the title today (styles.css: the default page font sets it in Newsreader italic 400), so the
 * first change moves only what was changed.
 */
export function baseTitleStyle(font: PageFont): TitleStyle {
  const base = { tracking: -2, case: 'none', effect: 'none', intro: 'none' } as const;
  switch (font) {
    case 'default':
      return { ...base, font: 'newsreader', weight: 400, italic: true };
    case 'serif':
      return { ...base, font: 'newsreader', weight: 500, italic: false };
    case 'mono':
      return { ...base, font: 'jetbrains-mono', weight: 500, italic: false };
    case 'rounded':
      return { ...base, font: 'nunito', weight: 500, italic: false };
  }
}

/**
 * The style as Adjust edits it: a look's colour fixed for this ground and the look let go (it is
 * no longer that look), with every field set.
 */
export function adjustable(style: TitleStyle | null, font: PageFont, ground: string): TitleStyle {
  if (!style) return baseTitleStyle(font);
  const paint = titlePaint(style, ground);
  return { ...baseTitleStyle(font), ...style, color: paint.color, gradient: paint.gradient };
}

// -- size on the page ----------------------------------------------------------------------------

/** Each size step's font size (M is the page title as before: styles.css `.page-title`). */
export const TITLE_SIZE_PX: Readonly<Record<TitleSize, string>> = {
  s: 'clamp(28px, 3.6vw, 38px)',
  m: 'clamp(32px, 4.6vw, 48px)',
  l: 'clamp(36px, 5.8vw, 62px)',
  xl: 'clamp(40px, 7.4vw, 80px)',
};
/** Fit: names longer than `over` letters step down to `scale` of the size, never under 26 px. */
export const TITLE_FIT = [
  { over: 34, scale: 0.74 },
  { over: 20, scale: 0.86 },
] as const;

/**
 * The title's font size on its page (a CSS length) and whether its lines balance: the size step,
 * stepped down for a long name when Fit is on (the default).
 */
export function titleSize(
  style: TitleStyle | null | undefined,
  name: string,
): { fontSize: string; balance: boolean } {
  const base = TITLE_SIZE_PX[style?.size ?? 'm'];
  const fit = style?.fit !== false;
  const n = [...name.trim()].length;
  const step = fit ? TITLE_FIT.find((f) => n > f.over) : undefined;
  return {
    fontSize: step ? `max(26px, calc(${base} * ${step.scale}))` : base,
    balance: fit,
  };
}

export type TitleSurface = 'page' | 'card';

/** The attributes and inline CSS of a styled title on a surface (title_style.css draws them). */
export interface TitleCss {
  style: CSSProperties;
  'data-title-styled': '';
  'data-paint': 'solid' | 'gradient' | 'inherit';
  'data-effect': string;
}

/** A gradient's CSS, its stops spread evenly from left to right. */
export function gradientCss(stops: readonly string[]): string {
  const n = stops.length - 1;
  return `linear-gradient(100deg, ${stops.map((s, i) => `${s} ${Math.round((i / n) * 100)}%`).join(', ')})`;
}

/**
 * A styled title's CSS: its type (face, weight, spacing, case, slant), its paint and its effect.
 * Cards and other small surfaces draw only the outline (and Fraunces' ink axes, which are type):
 * no extrude, shadow or intro there.
 */
export function titleCss(style: TitleStyle, paint: TitlePaint, surface: TitleSurface): TitleCss {
  const css: Record<string, string | number> = {
    ...(titleTypeCss(style) as Record<string, string | number>),
  };
  let kind: TitleCss['data-paint'] = 'inherit';
  if (paint.gradient && paint.gradient.length > 1) {
    kind = 'gradient';
    css.backgroundImage = gradientCss(paint.gradient);
    css['--ts-color'] = paint.gradient[0];
  } else if (paint.color) {
    kind = 'solid';
    css.color = paint.color;
    css['--ts-color'] = paint.color;
  }
  const effect = style.effect ?? 'none';
  const shown = surface === 'page' || effect === 'outline' || effect === 'ink' ? effect : 'none';
  if (shown !== 'none') css['--ts-amt'] = (style.amount ?? TITLE_AMOUNT.initial) / 100;
  return {
    style: css as CSSProperties,
    'data-title-styled': '',
    'data-paint': kind,
    'data-effect': shown,
  };
}

/** The colour the title shows in while it is edited: its one colour, or a gradient's first stop. */
export function editColor(paint: TitlePaint): string | null {
  return paint.gradient?.[0] ?? paint.color;
}

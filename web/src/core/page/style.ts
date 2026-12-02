// A collection page's style (WP-10.14, ADR-0013 §3; the user, 2026-11-07: "customizable like
// Craft": style gallery, backdrop, document and text color, cover, separator, fonts, wide page).
// The page block's props are validated on read: an invalid value is dropped and the default
// applies. Presets and backdrops are CSS only (gradients, patterns, SVG noise as data: URIs), so
// the CSP's `img-src 'self' blob: data:` holds and nothing loads from elsewhere.
//
// WP-10.27 (R-42 to R-47, ADR-0015 §2) adds a collection's look: `backdrop.live` (a flag on a
// gradient with a live shader preset, so an older build simply draws the gradient), the live
// motion, `texture`, `card_faces`, `caption_style` and `spacing`. An older build drops the keys it
// does not know on read and never writes them back, since a style write is a map write per key.
import {
  CAPTION_STYLES,
  SPACINGS,
  readCardFaces,
  type CaptionStyle,
  type CardFaces,
  type Spacing,
} from './faces';
import { ROW_LAYOUTS, ROW_SIZES, type RowLayout } from './layouts';
import { readMediaFx, type MediaFx } from './media_fx';
import { readIcon, readTitleStyle, type CollectionIcon, type TitleStyle } from './identity_props';

export type { CollectionIcon, TitleStyle } from './identity_props';

export const FONTS = ['default', 'serif', 'mono', 'rounded'] as const;
export type PageFont = (typeof FONTS)[number];
export const SEPARATORS = ['line', 'dots', 'wave', 'ornament', 'space'] as const;
export type Separator = (typeof SEPARATORS)[number];
/** The library's card styles (prefs CARD_STYLES); null keeps the library's. */
export const PAGE_CARD_STYLES = ['rounded', 'flat', 'polaroid'] as const;
export type PageCardStyle = (typeof PAGE_CARD_STYLES)[number];
// WP-10.65 (ADR-0021 §4): `media` is a picture baked for the page (a collection_media row, with
// an effect); an older build does not know the kind and shows its preset's backdrop instead.
export const BACKDROP_KINDS = ['none', 'color', 'gradient', 'image', 'pattern', 'media'] as const;
export type BackdropKind = (typeof BACKDROP_KINDS)[number];
export const BACKDROP_MODES = ['immersive', 'faded'] as const;
export type BackdropMode = (typeof BACKDROP_MODES)[number];
/** How a live backdrop moves: calm (the default) or slow (barely). */
export const LIVE_MOTIONS = ['calm', 'slow'] as const;
export type LiveMotion = (typeof LIVE_MOTIONS)[number];
/** A static surface over the backdrop (R-46). */
/**
 * The pattern over a page's backdrop (2026-11-13: paper and film "did not turn out well"; patterns
 * after opensourceui's background patterns and its soft spotlight instead). A stored 'paper' or
 * 'film' is no longer valid and reads as none.
 */
export const TEXTURES = [
  'none',
  'diagonal',
  'reverse',
  'dots',
  'grain',
  'graph',
  'lines',
  'spotlight',
] as const;
export type Texture = (typeof TEXTURES)[number];

export const COVER_HEIGHT = { min: 120, max: 560, default: 240 } as const;
export const MAX_BLUR = 40;
/** WP-10.65: the strongest "Fade into page colour", in percent. */
export const MAX_FADE = 95;
const MAX_TITLE = 200;

export interface Backdrop {
  kind: BackdropKind;
  /**
   * color: `#rrggbb`; gradient and pattern: a BACKDROPS id; image: a library item id; media: a
   * collection_media id (WP-10.65).
   */
  value: string | null;
  mode: BackdropMode;
  /** px, 0-40. */
  blur: number;
  /** A gradient with a live preset drawn by the shader (R-42); absent when not live. */
  live?: true;
  /** A live backdrop's motion when not calm; absent otherwise. */
  motion?: 'slow';
  /**
   * WP-10.65 "Fade into page colour": the faded wash's strength in percent (0-95) for an image or
   * media backdrop; absent: the faded mode's usual 72.
   */
  fade?: number;
  /** WP-10.65: how a media backdrop was made (its source and effect). */
  fx?: MediaFx;
}

/** The page block's style props as stored, each one valid. */
export interface PageProps {
  backdrop?: Backdrop;
  doc_color?: string;
  text_color?: string;
  /** The title's and headings' color (palettes); absent: the text color. */
  heading_color?: string;
  accent?: string;
  cover?: string;
  /** ADR-0018 §7: an uploaded cover, a collection_media row id; excludes `cover`. */
  cover_media?: string;
  /** WP-10.65: how the `cover_media` header was made, when it was styled with an effect. */
  cover_fx?: MediaFx;
  cover_height?: number;
  font?: PageFont;
  separator?: Separator;
  wide?: boolean;
  card_style?: PageCardStyle;
  preset?: string;
  rest_layout?: RowLayout;
  rest_size?: number;
  rest_title?: string;
  texture?: Texture;
  card_faces?: CardFaces;
  caption_style?: CaptionStyle;
  spacing?: Spacing;
  /** ADR-0018 §3: the page reads its subcollections down, grouped by child; absent = grouped. */
  read_down?: ReadDown;
  /** ADR-0018 §4: a strip of the children's cards when the page has no collection card. */
  children_strip?: boolean;
  /** WP-10.62: how the strip draws the children, cards or a stack of folders; absent = cards. */
  children_look?: ChildrenLook;
  /** WP-10.62: the folders' color scheme; absent = auto (from each child's own colors). */
  children_palette?: ChildrenPalette;
  /** WP-10.62: what the pointer does to a folder, lift or tilt; absent = lift. */
  children_hover?: ChildrenHover;
  /** The collection's icon in the sidebar, the rail and its cards; absent: from its name. */
  icon?: CollectionIcon;
  /** How the collection's title is set (its own font, color, effect, intro); absent: as before. */
  title_style?: TitleStyle;
  /** Where a page with tabs shows its cards (core/page/tabs.ts); absent: a tab of their own. */
  cards_place?: CardsPlace;
}

export const READ_DOWN = ['grouped', 'off'] as const;
export type ReadDown = (typeof READ_DOWN)[number];
export const CHILDREN_LOOKS = ['cards', 'folders'] as const;
export type ChildrenLook = (typeof CHILDREN_LOOKS)[number];
export const CHILDREN_PALETTES = ['auto', 'pastel', 'earth', 'mono'] as const;
export type ChildrenPalette = (typeof CHILDREN_PALETTES)[number];
export const CHILDREN_HOVERS = ['lift', 'tilt'] as const;
export type ChildrenHover = (typeof CHILDREN_HOVERS)[number];
/**
 * Where a page with tabs shows its cards (the user, 2026-11-29: "they should not be in todo. Or
 * overview"): in a tab of their own, on every tab (as before), or under the first tab.
 */
export const CARDS_PLACES = ['tab', 'every', 'first'] as const;
export type CardsPlace = (typeof CARDS_PLACES)[number];
export type PageStyleKey = keyof PageProps;
/** A style write: each key a valid value, or null to clear it (a map write). */
export type PagePatch = { [K in PageStyleKey]?: PageProps[K] | null };

/** The style a page shows: its own values over its preset's over the defaults. */
export interface PageStyle {
  preset: string;
  backdrop: Backdrop;
  /** null: the library's surface color. */
  docColor: string | null;
  textColor: string | null;
  /** null: the text color. */
  headingColor: string | null;
  accent: string | null;
  /** A library item id. */
  cover: string | null;
  /** An uploaded cover (collection_media id, WP-10.35); when set, `cover` is null. */
  coverMedia: string | null;
  /** How the uploaded cover was made (WP-10.65); null for a plain upload or an item cover. */
  coverFx: MediaFx | null;
  coverHeight: number;
  font: PageFont;
  separator: Separator;
  wide: boolean;
  cardStyle: PageCardStyle | null;
  /** "Everything else". */
  restLayout: RowLayout;
  restSize: number;
  restTitle: string | null;
  /** Whether the document is dark; null follows the library theme. */
  dark: boolean | null;
  texture: Texture;
  /** The faces the page sets per item kind; an unset kind takes its Home face. */
  cardFaces: CardFaces;
  /** null: each face's own caption. */
  captionStyle: CaptionStyle | null;
  spacing: Spacing;
  readDown: ReadDown;
  childrenStrip: boolean;
  childrenLook: ChildrenLook;
  childrenPalette: ChildrenPalette;
  childrenHover: ChildrenHover;
  /** null: the default icon from the name (identity_props defaultIcon). */
  icon: CollectionIcon | null;
  /** null: the title as the page font sets it. */
  titleStyle: TitleStyle | null;
  /** Where a page with tabs shows its cards. */
  cardsPlace: CardsPlace;
}

const NO_BACKDROP: Backdrop = { kind: 'none', value: null, mode: 'immersive', blur: 0 };

export const DEFAULT_STYLE: PageStyle = {
  preset: 'original',
  backdrop: NO_BACKDROP,
  docColor: null,
  textColor: null,
  headingColor: null,
  accent: null,
  cover: null,
  coverMedia: null,
  coverFx: null,
  coverHeight: COVER_HEIGHT.default,
  font: 'default',
  separator: 'line',
  wide: false,
  cardStyle: null,
  restLayout: 'masonry',
  restSize: 2,
  restTitle: null,
  dark: null,
  texture: 'none',
  cardFaces: {},
  captionStyle: null,
  spacing: 'regular',
  readDown: 'grouped',
  childrenStrip: true,
  childrenLook: 'cards',
  childrenPalette: 'auto',
  childrenHover: 'lift',
  icon: null,
  titleStyle: null,
  cardsPlace: 'tab',
};

// -- validation ---------------------------------------------------------------------------------

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && list.includes(v as T);
const hex = (v: unknown) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined);
const number = (v: unknown, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, Math.round(v)))
    : undefined;

function backdrop(v: unknown): Backdrop | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (!oneOf(BACKDROP_KINDS, r.kind)) return undefined;
  let value: string | null = null;
  if (r.kind === 'color') value = hex(r.value) ?? null;
  else if (r.kind === 'image' || r.kind === 'media')
    value = typeof r.value === 'string' && UUID.test(r.value) ? r.value.toLowerCase() : null;
  else if (r.kind === 'gradient' || r.kind === 'pattern') {
    value = typeof r.value === 'string' && BACKDROPS[r.value]?.kind === r.kind ? r.value : null;
    if (r.kind === 'gradient' && value === null && typeof r.value === 'string') {
      const own = parseGradient(r.value);
      value = own ? customGradient(own) : null;
    }
  }
  if (r.kind !== 'none' && value === null) return undefined;
  const out: Backdrop = {
    kind: r.kind,
    value,
    mode: oneOf(BACKDROP_MODES, r.mode) ? r.mode : 'immersive',
    blur: number(r.blur, 0, MAX_BLUR) ?? 0,
  };
  if (r.live === true && r.kind === 'gradient' && value !== null && value in LIVE_PRESETS) {
    out.live = true;
    if (r.motion === 'slow') out.motion = 'slow';
  }
  if (r.kind === 'image' || r.kind === 'media') {
    const fade = number(r.fade, 0, MAX_FADE);
    if (fade !== undefined) out.fade = fade;
  }
  if (r.kind === 'media') {
    const fx = readMediaFx(r.fx);
    if (fx) out.fx = fx;
  }
  return out;
}

const VALIDATORS: { [K in PageStyleKey]-?: (v: unknown) => PageProps[K] | undefined } = {
  backdrop,
  doc_color: hex,
  text_color: hex,
  heading_color: hex,
  accent: hex,
  cover: (v) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined),
  cover_media: (v) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined),
  cover_fx: readMediaFx,
  cover_height: (v) => number(v, COVER_HEIGHT.min, COVER_HEIGHT.max),
  font: (v) => (oneOf(FONTS, v) ? v : undefined),
  separator: (v) => (oneOf(SEPARATORS, v) ? v : undefined),
  wide: (v) => (typeof v === 'boolean' ? v : undefined),
  card_style: (v) => (oneOf(PAGE_CARD_STYLES, v) ? v : undefined),
  preset: (v) => (typeof v === 'string' && PRESET_IDS.has(v) ? v : undefined),
  rest_layout: (v) => (oneOf(ROW_LAYOUTS, v) ? v : undefined),
  rest_size: (v) =>
    typeof v === 'number' && Number.isInteger(v)
      ? Math.min(ROW_SIZES - 1, Math.max(0, v))
      : undefined,
  rest_title: (v) => {
    if (typeof v !== 'string') return undefined;
    const s = v.trim().slice(0, MAX_TITLE);
    return s || undefined;
  },
  texture: (v) => (oneOf(TEXTURES, v) ? v : undefined),
  card_faces: readCardFaces,
  caption_style: (v) => (oneOf(CAPTION_STYLES, v) ? v : undefined),
  spacing: (v) =>
    typeof v === 'string' && Object.hasOwn(SPACINGS, v) ? (v as Spacing) : undefined,
  read_down: (v) => (oneOf(READ_DOWN, v) ? v : undefined),
  children_strip: (v) => (typeof v === 'boolean' ? v : undefined),
  children_look: (v) => (oneOf(CHILDREN_LOOKS, v) ? v : undefined),
  children_palette: (v) => (oneOf(CHILDREN_PALETTES, v) ? v : undefined),
  children_hover: (v) => (oneOf(CHILDREN_HOVERS, v) ? v : undefined),
  icon: readIcon,
  title_style: readTitleStyle,
  cards_place: (v) => (oneOf(CARDS_PLACES, v) ? v : undefined),
};

/** The block's props as an object: stored rows hold one, a string is parsed. */
export function propsObject(raw: unknown): Record<string, unknown> {
  let v = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** The valid style props of a page block; unknown keys and invalid values are left out. */
export function readPageProps(raw: unknown): PageProps {
  const r = propsObject(raw);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(VALIDATORS) as PageStyleKey[]) {
    if (!(key in r)) continue;
    const v = VALIDATORS[key](r[key]);
    if (v !== undefined) out[key] = v;
  }
  return out as PageProps;
}

/**
 * One style key as the editor writes it: the valid value, null to clear the key (the preset or
 * default applies again), or undefined when the key or value is not valid.
 */
export function styleValue(key: string, value: unknown): unknown {
  if (!(key in VALIDATORS)) return undefined;
  if (value === null) return null;
  return VALIDATORS[key as PageStyleKey](value);
}

export function normalizePageStyle(raw: unknown): PageStyle {
  const own = readPageProps(raw);
  const preset = presetById(own.preset ?? 'original');
  const docColor = own.doc_color ?? preset.doc_color;
  return {
    preset: preset.id,
    backdrop: own.backdrop ?? preset.backdrop,
    docColor,
    textColor: own.text_color ?? preset.text_color,
    headingColor: own.heading_color ?? preset.heading_color,
    accent: own.accent ?? preset.accent,
    cover: own.cover_media ? null : (own.cover ?? null),
    coverMedia: own.cover_media ?? null,
    // Provenance only describes an uploaded cover; with an item cover it means nothing.
    coverFx: own.cover_media ? (own.cover_fx ?? null) : null,
    coverHeight: own.cover_height ?? COVER_HEIGHT.default,
    font: own.font ?? preset.font,
    separator: own.separator ?? preset.separator,
    wide: own.wide ?? false,
    cardStyle: own.card_style ?? preset.card_style,
    restLayout: own.rest_layout ?? DEFAULT_STYLE.restLayout,
    restSize: own.rest_size ?? DEFAULT_STYLE.restSize,
    restTitle: own.rest_title ?? null,
    dark: docColor ? isDark(docColor) : null,
    texture: own.texture ?? preset.texture,
    cardFaces: own.card_faces ?? {},
    captionStyle: own.caption_style ?? null,
    spacing: own.spacing ?? DEFAULT_STYLE.spacing,
    readDown: own.read_down ?? DEFAULT_STYLE.readDown,
    childrenStrip: own.children_strip ?? DEFAULT_STYLE.childrenStrip,
    childrenLook: own.children_look ?? DEFAULT_STYLE.childrenLook,
    childrenPalette: own.children_palette ?? DEFAULT_STYLE.childrenPalette,
    childrenHover: own.children_hover ?? DEFAULT_STYLE.childrenHover,
    icon: own.icon ?? null,
    titleStyle: own.title_style ?? null,
    cardsPlace: own.cards_place ?? DEFAULT_STYLE.cardsPlace,
  };
}

// -- colors -------------------------------------------------------------------------------------

type RGB = [number, number, number];

function rgb(color: string): RGB {
  return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as RGB;
}

/** WCAG relative luminance of a `#rrggbb` color, 0 to 1. */
export function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Whether `#rrggbb` is a dark color (the document's light or dark tokens follow it). */
function isDark(color: string): boolean {
  return luminance(color) < 0.18;
}

/** WCAG 2 contrast ratio of two `#rrggbb` colors, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function toHsl([r, g, b]: RGB): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === x
      ? ((y - z) / d + (y < z ? 6 : 0)) / 6
      : max === y
        ? ((z - x) / d + 2) / 6
        : ((x - y) / d + 4) / 6;
  return [h, s, l];
}

/** Hue, saturation and lightness (each 0 to 1) of a `#rrggbb` color. */
export function hslOf(color: string): [number, number, number] {
  return toHsl(rgb(color));
}

/** `#rrggbb` of a hue, saturation and lightness, each 0 to 1. */
export function fromHsl(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return `#${[f(0), f(8), f(4)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** The lightness nearest `start`, stepping toward `end`, that reads on `ground` at `ratio`:1. */
function readable(
  h: number,
  s: number,
  start: number,
  end: number,
  ground: string,
  ratio = 4.5,
): string {
  const step = end > start ? 0.02 : -0.02;
  for (let l = start; step > 0 ? l <= end : l >= end; l += step) {
    const c = fromHsl(h, s, l);
    if (contrastRatio(c, ground) >= ratio) return c;
  }
  return fromHsl(h, s, end);
}

/**
 * The text color the Style panel suggests for a document color: near black or near white with a
 * hint of the document's hue, at least 4.5:1 on it.
 */
export function textColorFor(ground: string): string {
  const g = hex(ground) ?? '#ffffff';
  const [h, s] = toHsl(rgb(g));
  const sat = s < 0.08 ? 0 : clamp(s * 0.45, 0.08, 0.3);
  const dark = readable(h, sat, 0.16, 0, g);
  const light = readable(h, sat, 0.93, 1, g);
  const [first, second] = isDark(g) ? [light, dark] : [dark, light];
  if (contrastRatio(first, g) >= 4.5) return first;
  return contrastRatio(second, g) > contrastRatio(first, g) ? second : first;
}

/**
 * `color` made to read on `ground` at 4.5:1 (the Style panel's fix for an accent that does not):
 * the same hue and saturation, darker on a light ground or lighter on a dark one, as little as it
 * takes. A color that already reads comes back as it is.
 */
export function readableOn(color: string, ground: string, ratio = 4.5): string {
  const c = hex(color);
  const g = hex(ground) ?? '#ffffff';
  if (!c) return textColorFor(g);
  if (contrastRatio(c, g) >= ratio) return c;
  const [h, s, l] = toHsl(rgb(c));
  return readable(h, s, l, isDark(g) ? 1 : 0, g, ratio);
}

/**
 * `color` as the page shows it on `ground` (the user, 2026-11-12: going from dark to light "forces
 * us to manually switch the text color"): a color that reads comes back as it is; one on the same
 * side as its ground (dark text on a dark document, or on the library's dark theme) is mirrored to
 * the other side in its own hue first, then made to read; any other is moved only as far as it
 * takes. So a page's own colors survive a change of document color or of the library's theme.
 */
export function adaptColor(color: string, ground: string, ratio = 4.5): string {
  const c = hex(color);
  const g = hex(ground);
  if (!c || !g) return color;
  if (contrastRatio(c, g) >= ratio) return c;
  if (isDark(c) !== isDark(g)) return readableOn(c, g, ratio);
  const [h, s, l] = toHsl(rgb(c));
  return readableOn(fromHsl(h, s, 1 - l), g, ratio);
}

/** Text, heading and accent as shown on `ground`: text 4.5:1, headings and accent 3:1 (large). */
export interface ShownColors {
  text: string | null;
  heading: string | null;
  accent: string | null;
}

export function shownColors(style: PageStyle, ground: string | null): ShownColors {
  const fit = (c: string | null, ratio: number) => (c && ground ? adaptColor(c, ground, ratio) : c);
  return {
    text: fit(style.textColor, 4.5),
    heading: fit(style.headingColor, 3),
    accent: fit(style.accent, 3),
  };
}

/**
 * Whether the page's backdrop is dark, or null when it is none or a picture of unknown tone: what
 * lies on it outside the document (the pinned strip, the texture) takes light or dark ink from it.
 */
export function backdropDark(style: PageStyle): boolean | null {
  const b = style.backdrop;
  if (!b.value) return null;
  switch (b.kind) {
    case 'none':
      return null;
    case 'color':
      return isDarkColor(b.value);
    case 'gradient':
    case 'pattern': {
      if (b.mode === 'faded' && style.docColor) return isDark(style.docColor);
      const def = BACKDROPS[b.value];
      if (def) return def.dark;
      const own = parseGradient(b.value);
      return own ? (luminance(own.from) + luminance(own.to)) / 2 < 0.18 : null;
    }
    case 'image':
    case 'media':
      return b.mode === 'faded' ? style.dark : null;
  }
}

/** Whether `#rrggbb` is a dark color. */
export function isDarkColor(color: string): boolean {
  const c = hex(color);
  return c ? isDark(c) : false;
}

export interface ImageColors {
  doc_color: string;
  text_color: string;
  accent: string;
  dark: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Document, text and accent colors for a page whose backdrop is a saved image ("From this
 * collection"): a quiet tint of the image's dominant hue, light or dark as the image is, with
 * text and accent that read on it.
 */
export function docColorsFromImage(dominant: string | null | undefined): ImageColors {
  const color = hex(dominant);
  const [h, s] = color ? toHsl(rgb(color)) : [0, 0];
  const grey = s < 0.1;
  const dark = color ? luminance(color) < 0.2 : false;
  const tint = grey ? 0 : clamp(s * 0.5, 0.12, 0.4);
  if (dark) {
    const doc = fromHsl(h, grey ? 0 : clamp(s * 0.5, 0.1, 0.32), 0.12);
    return {
      doc_color: doc,
      text_color: readable(h, grey ? 0 : clamp(s * 0.3, 0.06, 0.2), 0.92, 1, doc),
      accent: grey ? '#93b4ff' : readable(h, clamp(s, 0.5, 0.85), 0.66, 0.95, doc),
      dark,
    };
  }
  const doc = fromHsl(h, tint, 0.955);
  return {
    doc_color: doc,
    text_color: readable(h, grey ? 0 : clamp(s * 0.5, 0.12, 0.35), 0.17, 0, doc),
    accent: grey ? '#2f55c4' : readable(h, clamp(s, 0.5, 0.85), 0.4, 0.05, doc),
    dark,
  };
}

// -- backdrops ----------------------------------------------------------------------------------

export interface BackdropDef {
  kind: 'gradient' | 'pattern';
  /** The color under the layers. */
  color: string;
  /** `background-image` layers. */
  image: string;
  size?: string;
  position?: string;
  dark: boolean;
}

/** SVG film grain, as a data: URI: dark specks for light pages, light ones for dark pages. */
function noise(tone: 'dark' | 'light', alpha: number, frequency = 0.85): string {
  const c = tone === 'dark' ? 0 : 1;
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'>` +
    `<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='${frequency}' numOctaves='3' stitchTiles='stitch'/>` +
    `<feColorMatrix values='0 0 0 0 ${c} 0 0 0 0 ${c} 0 0 0 0 ${c} 0 0 0 ${alpha} 0'/></filter>` +
    `<rect width='100%' height='100%' filter='url(#n)'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const glow = (at: string, color: string, reach = '60%', size = '90% 70%') =>
  `radial-gradient(${size} at ${at}, ${color} 0%, transparent ${reach})`;

/** A soft-edged shape: solid to `solid`, fading out by its rim (opensourceui's blurred blobs). */
const blob = (at: string, size: string, color: string, solid = '62%') =>
  `radial-gradient(${size} at ${at}, ${color} 0%, ${color} ${solid}, transparent 100%)`;

/** A 1 px dot lattice (a layer of its own size). */
const dots = (color: string) => `radial-gradient(circle, ${color} 1px, transparent 1px)`;

/** Hairline grid lines (two layers of one size). */
const gridLines = (color: string) =>
  `linear-gradient(to right, ${color} 1px, transparent 1px), linear-gradient(to bottom, ${color} 1px, transparent 1px)`;

/**
 * Terrazzo chips as a tile of rotated stones (opensourceui terrazzo-fragment: the chips' colors,
 * sizes, turns and places, MIT), as an SVG data: URI.
 */
function terrazzoTile(): string {
  // x and y in % of the tile; w and h in px at full size; the turn; the color and its opacity;
  // the corner radius in px.
  const chips: [number, number, number, number, number, string, number, number][] = [
    [8, 12, 64, 40, -18, '#d9c4a9', 0.8, 6],
    [34, 18, 32, 32, 24, '#f43f5e', 0.35, 16],
    [62, 10, 80, 48, 12, '#99f6e4', 0.55, 8],
    [14, 42, 40, 56, 36, '#a8a29e', 0.55, 6],
    [76, 36, 48, 64, -28, '#fcd34d', 0.45, 8],
    [42, 62, 56, 36, -8, '#2dd4bf', 0.4, 6],
    [10, 70, 36, 48, 42, '#d6d3d1', 0.7, 8],
    [60, 76, 64, 40, -14, '#fb923c', 0.4, 6],
    [84, 58, 32, 32, 16, '#78716c', 0.45, 16],
    [58, 58, 28, 44, 30, '#5eead4', 0.35, 6],
  ];
  // A 240 px tile with the stones at 40 % of their size, so the floor reads as small chips.
  const tile = 240;
  const k = 0.4;
  const rects = chips
    .map(([x, y, w, h, turn, color, opacity, r]) => {
      const [cw, ch] = [w * k, h * k];
      const cx = (x / 100) * tile + cw / 2;
      const cy = (y / 100) * tile + ch / 2;
      return (
        `<rect x='${(cx - cw / 2).toFixed(1)}' y='${(cy - ch / 2).toFixed(1)}' width='${cw.toFixed(1)}' ` +
        `height='${ch.toFixed(1)}' rx='${(r * k).toFixed(1)}' fill='${color}' fill-opacity='${opacity}' ` +
        `transform='rotate(${turn} ${cx.toFixed(1)} ${cy.toFixed(1)})'/>`
      );
    })
    .join('');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${tile}' height='${tile}'>${rects}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The gradients and patterns presets and the backdrop picker offer. */
export const BACKDROPS: Record<string, BackdropDef> = {
  sunrise: {
    kind: 'gradient',
    color: '#ffeadb',
    image: [
      glow('8% 0%', '#ffd0ad', '62%', '120% 80%'),
      glow('92% 8%', '#ffc4d4', '58%'),
      glow('50% 100%', '#fff1c7', '60%', '110% 80%'),
      'linear-gradient(180deg, #ffe4d3 0%, #fff3e8 100%)',
    ].join(', '),
    dark: false,
  },
  golden_hour: {
    kind: 'gradient',
    color: '#ffc77f',
    image: [
      glow('85% 0%', '#ffd88a', '62%', '110% 90%'),
      glow('0% 100%', '#ff9a57', '58%'),
      'linear-gradient(160deg, #ffdb9e 0%, #ffb56a 55%, #f39459 100%)',
    ].join(', '),
    dark: false,
  },
  sunset: {
    kind: 'gradient',
    color: '#e8709f',
    image: [
      glow('18% 0%', '#ff8d7a', '60%', '100% 80%'),
      glow('100% 30%', '#c46cd8', '60%'),
      glow('50% 110%', '#ffb36b', '55%', '120% 90%'),
      'linear-gradient(180deg, #f7739a 0%, #8e5bd9 100%)',
    ].join(', '),
    dark: false,
  },
  meadow: {
    kind: 'gradient',
    color: '#d9eed2',
    image: [
      glow('0% 0%', '#d8f2c2', '60%'),
      glow('100% 20%', '#bce7d4', '60%', '80% 70%'),
      glow('40% 100%', '#eaf6b7', '60%', '110% 80%'),
      'linear-gradient(180deg, #e2f3d5 0%, #cbe7cc 100%)',
    ].join(', '),
    dark: false,
  },
  tide: {
    kind: 'gradient',
    color: '#c4e9e5',
    image: [
      glow('10% 0%', '#d5f5ef', '60%', '100% 80%'),
      glow('100% 60%', '#9fd6e0', '60%'),
      'linear-gradient(200deg, #d9f4f1 0%, #a6dcd8 100%)',
    ].join(', '),
    dark: false,
  },
  sakura: {
    kind: 'gradient',
    color: '#fde3ea',
    image: [
      glow('15% 10%', '#ffd6e2', '58%'),
      glow('90% 0%', '#fbe7f3', '60%'),
      glow('60% 100%', '#ffeede', '60%', '110% 80%'),
      'linear-gradient(180deg, #ffe6ee 0%, #fff4f1 100%)',
    ].join(', '),
    dark: false,
  },
  dusk: {
    kind: 'gradient',
    color: '#1d1840',
    image: [
      glow('15% 0%', '#4c3b90', '60%'),
      glow('100% 10%', '#7b3e8f', '55%', '80% 70%'),
      glow('50% 110%', '#1f2b5d', '60%', '120% 90%'),
      'linear-gradient(180deg, #231c47 0%, #110e25 100%)',
    ].join(', '),
    dark: true,
  },
  darkroom: {
    kind: 'gradient',
    color: '#120a0a',
    image: [
      noise('light', 0.06),
      glow('50% 0%', 'rgba(214, 48, 32, 0.42)', '70%', '70% 55%'),
      glow('50% 120%', '#2a0b0b', '60%', '120% 90%'),
      'linear-gradient(180deg, #1a0d0d 0%, #0b0707 100%)',
    ].join(', '),
    dark: true,
  },
  aurora: {
    kind: 'gradient',
    color: '#06141b',
    image: [
      noise('light', 0.035),
      glow('12% 0%', 'rgba(38, 196, 150, 0.55)', '58%', '80% 60%'),
      glow('70% 10%', 'rgba(108, 75, 209, 0.5)', '56%', '70% 55%'),
      glow('100% 60%', 'rgba(37, 120, 214, 0.38)', '60%'),
      'linear-gradient(180deg, #0a1d26 0%, #050d12 100%)',
    ].join(', '),
    dark: true,
  },
  citrus: {
    kind: 'gradient',
    color: '#fff3b8',
    image: [
      glow('0% 0%', '#fff6a3', '60%', '100% 80%'),
      glow('100% 15%', '#d4f59a', '58%'),
      glow('55% 105%', '#ffd88f', '60%', '110% 80%'),
      'linear-gradient(170deg, #fff8c9 0%, #f3f7b8 100%)',
    ].join(', '),
    dark: false,
  },
  paper: {
    kind: 'pattern',
    color: '#f2ede3',
    image: [
      noise('dark', 0.11),
      'radial-gradient(120% 90% at 50% 40%, transparent 55%, rgba(120, 96, 60, 0.12) 100%)',
    ].join(', '),
    dark: false,
  },
  linen: {
    kind: 'pattern',
    color: '#ebe4d6',
    image: [
      noise('dark', 0.07, 1.2),
      'repeating-linear-gradient(0deg, rgba(92, 72, 40, 0.06) 0 1px, transparent 1px 3px)',
      'repeating-linear-gradient(90deg, rgba(92, 72, 40, 0.05) 0 1px, transparent 1px 3px)',
    ].join(', '),
    dark: false,
  },
  notebook: {
    kind: 'pattern',
    color: '#fbfaf5',
    image: [
      'linear-gradient(90deg, transparent 63px, rgba(222, 84, 84, 0.34) 63px 64px, transparent 64px)',
      'repeating-linear-gradient(180deg, transparent 0 27px, rgba(70, 112, 182, 0.17) 27px 28px)',
    ].join(', '),
    dark: false,
  },
  grid: {
    kind: 'pattern',
    color: '#f6f7f9',
    image: [
      'linear-gradient(rgba(36, 52, 84, 0.075) 1px, transparent 1px)',
      'linear-gradient(90deg, rgba(36, 52, 84, 0.075) 1px, transparent 1px)',
    ].join(', '),
    size: '24px 24px',
    position: '-1px -1px',
    dark: false,
  },
  lines: {
    kind: 'pattern',
    color: '#f7f6f2',
    image:
      'repeating-linear-gradient(180deg, transparent 0 31px, rgba(40, 44, 56, 0.08) 31px 32px)',
    dark: false,
  },
  noise: {
    kind: 'pattern',
    color: '#eceae5',
    image: [
      noise('dark', 0.16, 0.9),
      'radial-gradient(130% 100% at 50% 30%, transparent 50%, rgba(40, 36, 30, 0.12) 100%)',
    ].join(', '),
    dark: false,
  },
  dots: {
    kind: 'pattern',
    color: '#f4f3ef',
    image: 'radial-gradient(rgba(40, 40, 40, 0.17) 1px, transparent 1.5px)',
    size: '20px 20px',
    dark: false,
  },
  riso: {
    kind: 'pattern',
    color: '#fff1e6',
    image: [
      'radial-gradient(rgba(255, 79, 123, 0.34) 1.3px, transparent 1.8px)',
      'radial-gradient(rgba(40, 70, 200, 0.22) 1.3px, transparent 1.8px)',
    ].join(', '),
    size: '14px 14px, 14px 14px',
    position: '0 0, 7px 7px',
    dark: false,
  },
  blueprint: {
    kind: 'pattern',
    color: '#1b4580',
    image: [
      'linear-gradient(rgba(255, 255, 255, 0.09) 1px, transparent 1px)',
      'linear-gradient(90deg, rgba(255, 255, 255, 0.09) 1px, transparent 1px)',
      'linear-gradient(rgba(255, 255, 255, 0.045) 1px, transparent 1px)',
      'linear-gradient(90deg, rgba(255, 255, 255, 0.045) 1px, transparent 1px)',
    ].join(', '),
    size: '96px 96px, 96px 96px, 24px 24px, 24px 24px',
    position: '-1px -1px, -1px -1px, -1px -1px, -1px -1px',
    dark: true,
  },
  ink: {
    kind: 'pattern',
    color: '#0d1017',
    image: [noise('light', 0.05), glow('50% 0%', 'rgba(84, 112, 182, 0.2)', '70%', '80% 60%')].join(
      ', ',
    ),
    dark: true,
  },
  terminal: {
    kind: 'pattern',
    color: '#050906',
    image: [
      'repeating-linear-gradient(180deg, rgba(120, 255, 140, 0.035) 0 1px, transparent 1px 3px)',
      glow('50% 30%', 'rgba(40, 160, 70, 0.16)', '70%', '90% 80%'),
    ].join(', '),
    dark: true,
  },

  // Ported from opensourceui.in (github.com/bidyut10/opensourceui, 892f486, MIT, (c) 2026 Bidyut
  // Kundu; R-45): their colors, places and sizes as gradient layers, not blurred boxes.
  frost_mesh: {
    kind: 'gradient',
    color: '#fafcfd',
    image: [
      dots('rgba(15, 23, 42, 0.045)'),
      blob('14% 8%', '40% 40%', 'rgba(165, 243, 252, 0.42)', '20%'),
      blob('90% 34%', '36% 36%', 'rgba(110, 231, 183, 0.34)', '20%'),
      blob('47% 97%', '34% 34%', 'rgba(153, 246, 228, 0.3)', '20%'),
      gridLines('rgba(148, 163, 184, 0.09)'),
      gridLines('rgba(148, 163, 184, 0.045)'),
      'linear-gradient(135deg, #fafcfd 0%, #f2f8fa 50%, #eaf4f6 100%)',
    ].join(', '),
    size: '6px 6px, auto, auto, auto, 20px 20px, 20px 20px, 4px 4px, 4px 4px, auto',
    dark: false,
  },
  mint_lagoon: {
    kind: 'gradient',
    color: '#f8fffe',
    image: [
      dots('rgba(15, 118, 110, 0.05)'),
      blob('58% 18%', '46% 46%', 'rgba(110, 231, 183, 0.62)', '24%'),
      blob('82% 42%', '40% 40%', 'rgba(45, 212, 191, 0.55)', '24%'),
      blob('26% 94%', '44% 44%', 'rgba(34, 211, 238, 0.5)', '24%'),
      blob('55% 69%', '36% 36%', 'rgba(167, 243, 208, 0.6)', '24%'),
      'linear-gradient(#f8fffe, #f8fffe)',
    ].join(', '),
    size: '5px 5px, auto, auto, auto, auto, auto',
    dark: false,
  },
  sand_drift: {
    kind: 'gradient',
    color: '#f4ede4',
    image: [
      dots('rgba(139, 115, 85, 0.07)'),
      blob('67% 25%', '24% 19%', 'rgba(245, 230, 211, 0.8)', '55%'),
      blob('76% 91%', '34% 29%', 'rgba(201, 168, 130, 0.45)', '84%'),
      blob('54% 98%', '38% 26%', 'rgba(221, 184, 146, 0.55)', '84%'),
      blob('32% 97%', '46% 33%', 'rgba(232, 201, 168, 0.7)', '84%'),
      'linear-gradient(180deg, #faf4ec 0%, #f0e4d6 52%, #e8d8c8 100%)',
    ].join(', '),
    size: '3px 3px, auto, auto, auto, auto, auto',
    dark: false,
  },
  midnight_mesh: {
    kind: 'gradient',
    color: '#0a0d10',
    image: [
      'radial-gradient(circle at center, transparent 54%, rgba(0, 0, 0, 0.42) 100%)',
      dots('rgba(255, 255, 255, 0.03)'),
      blob('17% 11%', '36% 36%', 'rgba(45, 212, 191, 0.17)', '16%'),
      blob('88% 32%', '32% 32%', 'rgba(56, 189, 248, 0.15)', '16%'),
      blob('45% 93%', '34% 34%', 'rgba(52, 211, 153, 0.13)', '16%'),
      gridLines('rgba(148, 163, 184, 0.035)'),
      'linear-gradient(145deg, #101418 0%, #0a0d10 52%, #06080a 100%)',
    ].join(', '),
    size: 'auto, 6px 6px, auto, auto, auto, 28px 28px, 28px 28px, auto',
    dark: true,
  },
  ember: {
    kind: 'gradient',
    color: '#100c0a',
    image: [
      dots('rgba(255, 255, 255, 0.028)'),
      blob('24% 62%', '42% 42%', 'rgba(245, 158, 11, 0.2)', '18%'),
      blob('58% 62%', '34% 34%', 'rgba(251, 146, 60, 0.16)', '18%'),
      blob('77% 47%', '38% 38%', 'rgba(244, 63, 94, 0.14)', '18%'),
      blob('36% 26%', '30% 30%', 'rgba(251, 191, 36, 0.12)', '18%'),
      'radial-gradient(circle at 50% 120%, #1a1210 0%, #100c0a 48%, #080605 100%)',
    ].join(', '),
    size: '5px 5px, auto, auto, auto, auto, auto',
    dark: true,
  },
  teal_depth: {
    kind: 'gradient',
    color: '#061014',
    image: [
      dots('rgba(255, 255, 255, 0.025)'),
      'radial-gradient(circle at 80% 20%, rgba(45, 212, 191, 0.08) 0%, transparent 42%)',
      blob('23% 37%', '44% 44%', 'rgba(13, 148, 136, 0.22)', '18%'),
      blob('83% 49%', '38% 38%', 'rgba(8, 145, 178, 0.18)', '18%'),
      blob('51% 89%', '40% 40%', 'rgba(20, 184, 166, 0.14)', '18%'),
      blob('70% 74%', '32% 32%', 'rgba(34, 211, 238, 0.12)', '18%'),
      'linear-gradient(160deg, #0a1820 0%, #061014 45%, #030a0d 100%)',
    ].join(', '),
    size: '4px 4px, auto, auto, auto, auto, auto, auto',
    dark: true,
  },
  terrazzo: {
    kind: 'pattern',
    color: '#f3f0ea',
    image: [
      dots('rgba(87, 83, 78, 0.06)'),
      terrazzoTile(),
      'linear-gradient(180deg, #faf8f4 0%, #eee8df 100%)',
    ].join(', '),
    size: '4px 4px, 240px 240px, auto',
    dark: false,
  },
  linen_weave: {
    kind: 'pattern',
    color: '#f7f3ed',
    image: [
      'radial-gradient(circle at center, transparent 58%, rgba(120, 98, 72, 0.08) 100%)',
      gridLines('rgba(255, 255, 255, 0.16)'),
      'repeating-linear-gradient(45deg, rgba(120, 98, 72, 0.05) 0 1px, transparent 1px 6px)',
      'repeating-linear-gradient(-45deg, rgba(120, 98, 72, 0.036) 0 1px, transparent 1px 6px)',
      'linear-gradient(180deg, #faf6f0 0%, #f3ede4 48%, #efe8de 100%)',
    ].join(', '),
    size: 'auto, 24px 24px, 24px 24px, auto, auto, auto',
    dark: false,
  },
  /** opensourceui fine-grain-pattern: two dot lattices that read as paper grain. */
  fine_grain: {
    kind: 'pattern',
    color: '#fafafa',
    image: [dots('rgba(212, 212, 212, 0.55)'), dots('rgba(229, 229, 229, 0.4)')].join(', '),
    size: '3px 3px, 5px 5px',
    dark: false,
  },
};

// -- live backdrops (R-42, R-43) ----------------------------------------------------------------

export type LiveShader = 'mesh' | 'grain' | 'warp';

/**
 * A gradient's live version, drawn by Paper Shaders (`ui/look/ShaderCanvas`): its shader, its
 * colors (the gradient's own stops; a stop listed twice weighs more), and its calm speed. Slow
 * motion runs at 60 % of it. No pointer effects.
 */
export interface LivePreset {
  shader: LiveShader;
  /** grain-gradient's shape. */
  shape?: 'wave' | 'ripple';
  colors: string[];
  /** grain-gradient's ground. */
  colorBack?: string;
  /** Calm speed, 0.25-0.35. */
  speed: number;
  dark: boolean;
  /** Shader settings beyond the colors. */
  params?: Record<string, number>;
}

/** The nine live presets of R-43, by the id of the gradient they bring to life. */
export const LIVE_PRESETS: Readonly<Record<string, LivePreset>> = {
  sunrise: {
    shader: 'mesh',
    colors: ['#ffd0ad', '#ffc4d4', '#fff1c7', '#ffe4d3', '#fff3e8'],
    speed: 0.3,
    dark: false,
    params: { distortion: 0.8, swirl: 0.12 },
  },
  sunset: {
    shader: 'mesh',
    colors: ['#ff8d7a', '#c46cd8', '#ffb36b', '#f7739a', '#8e5bd9'],
    speed: 0.3,
    dark: false,
    params: { distortion: 0.85, swirl: 0.18 },
  },
  sakura: {
    shader: 'mesh',
    colors: ['#ffd6e2', '#fbe7f3', '#ffeede', '#ffe6ee', '#fff4f1'],
    speed: 0.28,
    dark: false,
    params: { distortion: 0.7, swirl: 0.1 },
  },
  meadow: {
    shader: 'grain',
    shape: 'wave',
    colorBack: '#e2f3d5',
    colors: ['#d8f2c2', '#bce7d4', '#eaf6b7', '#cbe7cc'],
    speed: 0.3,
    dark: false,
    params: { softness: 0.85, intensity: 0.12, noise: 0.18 },
  },
  tide: {
    shader: 'grain',
    shape: 'ripple',
    colorBack: '#d9f4f1',
    colors: ['#d5f5ef', '#9fd6e0', '#a6dcd8'],
    speed: 0.26,
    dark: false,
    params: { softness: 0.8, intensity: 0.2, noise: 0.16, scale: 0.6 },
  },
  aurora: {
    shader: 'mesh',
    colors: ['#0a1d26', '#26c496', '#050d12', '#6c4bd1', '#0a1d26', '#2578d6'],
    speed: 0.3,
    dark: true,
    params: { distortion: 0.9, swirl: 0.3, grainOverlay: 0.08 },
  },
  dusk: {
    shader: 'mesh',
    colors: ['#231c47', '#4c3b90', '#110e25', '#7b3e8f', '#1f2b5d'],
    speed: 0.28,
    dark: true,
    params: { distortion: 0.8, swirl: 0.2, grainOverlay: 0.06 },
  },
  darkroom: {
    shader: 'warp',
    colors: ['#0b0707', '#1a0d0d', '#d63020', '#2a0b0b'],
    speed: 0.35,
    dark: true,
    params: {
      proportion: 0.38,
      softness: 1,
      distortion: 0.22,
      swirl: 0.7,
      swirlIterations: 8,
      shapeScale: 0.12,
      scale: 1.2,
    },
  },
  midnight_mesh: {
    shader: 'mesh',
    colors: ['#0a0d10', '#2dd4bf', '#06080a', '#38bdf8', '#101418', '#34d399'],
    speed: 0.25,
    dark: true,
    params: { distortion: 0.75, swirl: 0.22, grainOverlay: 0.06 },
  },
};

/** The live preset a backdrop shows, or null when it is not live. */
export function livePreset(b: Backdrop): string | null {
  return b.live && b.kind === 'gradient' && b.value && b.value in LIVE_PRESETS ? b.value : null;
}

/** A live preset's speed in this motion (R-43: 0.15-0.35). */
export function liveSpeed(id: string, motion: LiveMotion = 'calm'): number {
  const p = LIVE_PRESETS[id];
  if (!p) return 0;
  const calm = Math.min(0.35, Math.max(0.25, p.speed));
  return motion === 'slow' ? Math.round(calm * 60) / 100 : calm;
}

// -- textures (R-46) ----------------------------------------------------------------------------

export interface TextureLayer {
  backgroundImage: string;
  backgroundSize?: string;
  opacity: number;
  mixBlendMode: 'normal';
}

export interface TextureLayers {
  base: TextureLayer;
  overlay?: TextureLayer;
  /** Whether the document sheet carries it too; a hatch or a grid stays around the sheet, off the text. */
  onSheet: boolean;
}

const layer = (backgroundImage: string, backgroundSize?: string): TextureLayer => ({
  backgroundImage,
  backgroundSize,
  opacity: 1,
  mixBlendMode: 'normal',
});

/**
 * The pattern over a page's backdrop, drawn in the ground's own ink (dark lines on a light ground,
 * light ones on a dark ground) at a few percent, CSS gradients only:
 *   diagonal, reverse  a 45° hairline hatch, 9 px apart, either way;
 *   dots               a soft dot grid, 16 px;
 *   grain              a micro dot grain, 4 px, the one that also lies on the document sheet;
 *   graph              a square grid of hairlines, 24 px;
 *   lines              ruled lines, 28 px;
 *   spotlight          light from above with a soft vignette (no lines).
 */
export function textureLayers(texture: Texture, dark: boolean): TextureLayers | null {
  const ink = (a: number) => (dark ? `rgba(255, 255, 255, ${a * 0.8})` : `rgba(28, 25, 23, ${a})`);
  const hatch = (deg: number) =>
    layer(`repeating-linear-gradient(${deg}deg, ${ink(0.08)} 0 1px, transparent 1px 9px)`);
  switch (texture) {
    case 'none':
      return null;
    case 'diagonal':
      return { base: hatch(-45), onSheet: false };
    case 'reverse':
      return { base: hatch(45), onSheet: false };
    case 'dots':
      return {
        base: layer(`radial-gradient(circle, ${ink(0.17)} 1px, transparent 1.4px)`, '16px 16px'),
        onSheet: false,
      };
    case 'grain':
      return {
        base: layer(`radial-gradient(circle, ${ink(0.1)} 0.6px, transparent 0.9px)`, '4px 4px'),
        onSheet: true,
      };
    case 'graph':
      return {
        base: layer(
          `linear-gradient(to right, ${ink(0.065)} 1px, transparent 1px), linear-gradient(to bottom, ${ink(0.065)} 1px, transparent 1px)`,
          '24px 24px',
        ),
        onSheet: false,
      };
    case 'lines':
      return {
        base: layer(
          `linear-gradient(to bottom, transparent 27px, ${ink(0.08)} 27px, ${ink(0.08)} 28px)`,
          '100% 28px',
        ),
        onSheet: false,
      };
    case 'spotlight':
      return {
        base: layer(
          dark
            ? 'radial-gradient(circle at 50% 0%, rgba(255, 255, 255, 0.1) 0%, transparent 55%)'
            : 'radial-gradient(circle at 50% 12%, rgba(255, 255, 255, 0.75) 0%, rgba(255, 255, 255, 0.2) 38%, transparent 70%)',
        ),
        overlay: layer(
          `radial-gradient(circle at center, transparent 48%, ${dark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(41, 37, 36, 0.12)'} 100%)`,
        ),
        onSheet: false,
      };
  }
}

// -- custom gradients ---------------------------------------------------------------------------

/** A gradient the user made in the backdrop picker: two colors and a direction. */
export interface CustomGradient {
  from: string;
  to: string;
  /** Degrees, 0-359, as CSS `linear-gradient` takes them (180 runs top to bottom). */
  angle: number;
}

const CUSTOM_GRADIENT = /^linear:(\d{1,3}):(#[0-9a-f]{6}):(#[0-9a-f]{6})$/i;

/** A custom gradient as the backdrop's value: `linear:<angle>:<from>:<to>`. */
export function customGradient(g: CustomGradient): string {
  const angle = ((Math.round(g.angle) % 360) + 360) % 360;
  return `linear:${angle}:${g.from.toLowerCase()}:${g.to.toLowerCase()}`;
}

export function parseGradient(value: string | null | undefined): CustomGradient | null {
  const m = typeof value === 'string' ? CUSTOM_GRADIENT.exec(value) : null;
  if (!m || Number(m[1]) > 359) return null;
  return { angle: Number(m[1]), from: m[2].toLowerCase(), to: m[3].toLowerCase() };
}

/** The layers of a custom gradient: the blend, with a soft sheen from the top left. */
function customGradientCss(g: CustomGradient): Pick<BackdropDef, 'color' | 'image'> {
  return {
    color: g.from,
    image: [
      glow('12% 0%', 'rgba(255, 255, 255, 0.16)', '62%', '90% 70%'),
      `linear-gradient(${g.angle}deg, ${g.from} 0%, ${g.to} 100%)`,
    ].join(', '),
  };
}

// -- the style gallery --------------------------------------------------------------------------

export interface Preset {
  id: string;
  /** Message key of its name. */
  name: string;
  backdrop: Backdrop;
  doc_color: string | null;
  text_color: string | null;
  heading_color: string | null;
  accent: string | null;
  font: PageFont;
  separator: Separator;
  card_style: PageCardStyle | null;
  texture: Texture;
}

function preset(
  id: string,
  look: Partial<Omit<Preset, 'id' | 'name' | 'backdrop'>> & { backdrop?: string },
): Preset {
  const def = look.backdrop ? BACKDROPS[look.backdrop] : null;
  return {
    id,
    name: `pagePreset.${id}`,
    backdrop: def
      ? { kind: def.kind, value: look.backdrop!, mode: 'immersive', blur: 0 }
      : NO_BACKDROP,
    doc_color: look.doc_color ?? null,
    text_color: look.text_color ?? null,
    heading_color: look.heading_color ?? null,
    accent: look.accent ?? null,
    font: look.font ?? 'default',
    separator: look.separator ?? 'line',
    card_style: look.card_style ?? null,
    texture: look.texture ?? 'none',
  };
}

/** The style gallery, in the order it is shown. "original" is the library's own look. */
export const PRESETS: readonly Preset[] = [
  preset('original', {}),
  preset('sunrise', {
    backdrop: 'sunrise',
    doc_color: '#fffaf6',
    text_color: '#3b2724',
    accent: '#b4432a',
    separator: 'wave',
  }),
  preset('golden_hour', {
    backdrop: 'golden_hour',
    doc_color: '#fff8ec',
    text_color: '#3a2810',
    accent: '#9a4f06',
    font: 'serif',
    separator: 'ornament',
  }),
  preset('sunset', {
    backdrop: 'sunset',
    doc_color: '#fff6f4',
    text_color: '#3b1d2c',
    accent: '#b0285f',
    separator: 'wave',
  }),
  preset('paper', {
    backdrop: 'paper',
    doc_color: '#fbf8f1',
    text_color: '#2a2620',
    accent: '#8a4b1f',
    font: 'serif',
    separator: 'ornament',
    card_style: 'flat',
  }),
  preset('linen', {
    backdrop: 'linen',
    doc_color: '#f8f4ec',
    text_color: '#33302a',
    accent: '#5f6331',
    font: 'serif',
    separator: 'dots',
  }),
  preset('notebook', {
    backdrop: 'notebook',
    doc_color: '#fffefa',
    text_color: '#22262e',
    accent: '#2f55c4',
    separator: 'line',
    card_style: 'flat',
  }),
  preset('riso', {
    backdrop: 'riso',
    doc_color: '#fff8f1',
    text_color: '#1d2a5a',
    accent: '#c4234f',
    font: 'rounded',
    separator: 'dots',
  }),
  preset('meadow', {
    backdrop: 'meadow',
    doc_color: '#f6faf2',
    text_color: '#1d3323',
    accent: '#2a6e3f',
    font: 'rounded',
    separator: 'wave',
  }),
  preset('tide', {
    backdrop: 'tide',
    doc_color: '#f3fbfa',
    text_color: '#12343b',
    accent: '#0b6a63',
    separator: 'space',
  }),
  preset('sakura', {
    backdrop: 'sakura',
    doc_color: '#fff7f9',
    text_color: '#3d2230',
    accent: '#b03063',
    font: 'serif',
    separator: 'dots',
  }),
  preset('citrus', {
    backdrop: 'citrus',
    doc_color: '#fffdf2',
    text_color: '#2b2a12',
    accent: '#7a5b00',
    font: 'rounded',
    separator: 'dots',
    card_style: 'rounded',
  }),
  preset('graph', {
    backdrop: 'grid',
    doc_color: '#ffffff',
    text_color: '#1c2433',
    accent: '#2559c7',
    separator: 'line',
    card_style: 'rounded',
  }),
  preset('press', {
    backdrop: 'noise',
    doc_color: '#f7f5ef',
    text_color: '#141414',
    accent: '#b3261e',
    font: 'serif',
    separator: 'ornament',
    card_style: 'flat',
  }),
  preset('ink', {
    backdrop: 'ink',
    doc_color: '#11141b',
    text_color: '#e9e6df',
    accent: '#93b4ff',
    font: 'serif',
    separator: 'ornament',
  }),
  preset('darkroom', {
    backdrop: 'darkroom',
    doc_color: '#151011',
    text_color: '#f0e7e4',
    accent: '#ff7a66',
    separator: 'space',
    card_style: 'polaroid',
  }),
  preset('dusk', {
    backdrop: 'dusk',
    doc_color: '#1b1930',
    text_color: '#ece9ff',
    accent: '#c0aaff',
    separator: 'wave',
  }),
  preset('aurora', {
    backdrop: 'aurora',
    doc_color: '#0d1a21',
    text_color: '#e2f3ee',
    accent: '#6ee7c8',
    separator: 'wave',
    card_style: 'rounded',
  }),
  preset('blueprint', {
    backdrop: 'blueprint',
    doc_color: '#123a6b',
    text_color: '#eaf2ff',
    accent: '#ffd27a',
    font: 'mono',
    separator: 'dots',
    card_style: 'flat',
  }),
  preset('terminal', {
    backdrop: 'terminal',
    doc_color: '#0a0f0b',
    text_color: '#b9f6c3',
    accent: '#5be38b',
    font: 'mono',
    separator: 'line',
    card_style: 'flat',
  }),
  // WP-10.27: the opensourceui backdrops (R-45), each with a document that reads on it.
  preset('frost', {
    backdrop: 'frost_mesh',
    doc_color: '#fbfdfe',
    text_color: '#16323a',
    accent: '#0e7490',
    separator: 'space',
  }),
  preset('lagoon', {
    backdrop: 'mint_lagoon',
    doc_color: '#f6fffc',
    text_color: '#0f3b33',
    accent: '#0f766e',
    font: 'rounded',
    separator: 'wave',
  }),
  preset('dune', {
    backdrop: 'sand_drift',
    doc_color: '#fffaf3',
    text_color: '#3a2a1a',
    accent: '#94561c',
    font: 'serif',
    separator: 'ornament',
    texture: 'grain',
  }),
  preset('terrazzo', {
    backdrop: 'terrazzo',
    doc_color: '#fffdf9',
    text_color: '#2b2622',
    accent: '#b4314f',
    separator: 'dots',
    card_style: 'rounded',
  }),
  preset('midnight', {
    backdrop: 'midnight_mesh',
    doc_color: '#0e1216',
    text_color: '#e3f1ef',
    accent: '#5eead4',
    separator: 'line',
    texture: 'grain',
  }),
  preset('ember', {
    backdrop: 'ember',
    doc_color: '#16110e',
    text_color: '#f6e7da',
    accent: '#fbbf24',
    font: 'serif',
    separator: 'ornament',
    texture: 'spotlight',
  }),
  preset('deep', {
    backdrop: 'teal_depth',
    doc_color: '#0b161b',
    text_color: '#dcf2f0',
    accent: '#2dd4bf',
    separator: 'wave',
  }),
];
const PRESET_IDS = new Set(PRESETS.map((p) => p.id));

/** The same backdrop; live or not, a gradient is its preset's (Live is how it is drawn). */
const sameBackdrop = (a: Backdrop, b: Backdrop) =>
  a.kind === b.kind && a.value === b.value && a.mode === b.mode && a.blur === b.blur;

/**
 * Whether a page looks as preset `id` does: the gallery marks that one as the current style. The
 * page's cover, width and "Everything else" settings do not count.
 */
export function styleMatchesPreset(style: PageStyle, id: string): boolean {
  const p = PRESETS.find((q) => q.id === id);
  if (!p) return false;
  return (
    sameBackdrop(style.backdrop, p.backdrop) &&
    style.docColor === p.doc_color &&
    style.textColor === p.text_color &&
    style.headingColor === p.heading_color &&
    style.accent === p.accent &&
    style.font === p.font &&
    style.separator === p.separator &&
    style.cardStyle === p.card_style &&
    style.texture === p.texture
  );
}

export function presetById(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0];
}

/** Whether a preset's backdrop is a gradient with a live preset. */
export function presetCanBeLive(id: string): boolean {
  const b = presetById(id).backdrop;
  return b.kind === 'gradient' && !!b.value && b.value in LIVE_PRESETS;
}

/**
 * The props a preset pick writes: the preset, with the page's own look cleared. `live` (from the
 * gallery, where the preset was shown moving) writes its gradient as a live backdrop.
 */
export function presetPatch(id: string, live = false): PagePatch {
  const p = presetById(id);
  return {
    preset: p.id,
    backdrop: live && presetCanBeLive(id) ? { ...p.backdrop, live: true } : null,
    doc_color: null,
    text_color: null,
    heading_color: null,
    accent: null,
    font: null,
    separator: null,
    card_style: null,
    texture: null,
  };
}

/** "From this collection": a saved image as the backdrop, with colors from its dominant color. */
export function imageBackdropPatch(
  itemId: string,
  dominant: string | null | undefined,
  mode: BackdropMode = 'immersive',
): PagePatch {
  const colors = docColorsFromImage(dominant);
  return {
    preset: null,
    backdrop: { kind: 'image', value: itemId.toLowerCase(), mode, blur: 0 },
    doc_color: colors.doc_color,
    text_color: colors.text_color,
    heading_color: null,
    accent: colors.accent,
  };
}

// -- CSS ----------------------------------------------------------------------------------------

/** CSS properties of a page's backdrop layer, as React style keys. */
export type BackdropStyle = Partial<
  Record<
    | 'backgroundColor'
    | 'backgroundImage'
    | 'backgroundSize'
    | 'backgroundPosition'
    | 'filter'
    | 'transform',
    string
  >
>;

const SAFE_URL = /^(blob:|data:image\/)/;

/** The faded mode's wash of the document's color, as one CSS image (over a live canvas too). */
export function fadedWash(style: PageStyle): string {
  return wash(style);
}

function wash(style: PageStyle): string {
  // WP-10.65: an image or media backdrop may say how strong the wash is ("Fade into page colour").
  const pct = style.backdrop.fade ?? 72;
  const c = style.docColor
    ? `rgba(${rgb(style.docColor).join(', ')}, ${pct / 100})`
    : `color-mix(in srgb, var(--surface) ${pct}%, transparent)`;
  return `linear-gradient(${c}, ${c})`;
}

/**
 * The backdrop layer's CSS. An image backdrop needs the URL of the item's image from the display
 * cache (blob: or data:); without one, or with any other URL, there is no backdrop.
 */
export function backdropCss(style: PageStyle, imageUrl?: string | null): BackdropStyle {
  const b = style.backdrop;
  const out: BackdropStyle = {};
  const faded = b.mode === 'faded';
  switch (b.kind) {
    case 'none':
      return out;
    case 'color':
      out.backgroundColor = b.value!;
      return out;
    case 'gradient':
    case 'pattern': {
      const own = b.kind === 'gradient' ? parseGradient(b.value) : null;
      const def: Pick<BackdropDef, 'color' | 'image' | 'size' | 'position'> | undefined =
        BACKDROPS[b.value!] ?? (own ? customGradientCss(own) : undefined);
      if (!def) return out;
      out.backgroundColor = def.color;
      out.backgroundImage = faded ? `${wash(style)}, ${def.image}` : def.image;
      if (def.size) out.backgroundSize = faded ? `auto, ${def.size}` : def.size;
      if (def.position) out.backgroundPosition = faded ? `0 0, ${def.position}` : def.position;
      break;
    }
    case 'image':
    case 'media': {
      if (!imageUrl || !SAFE_URL.test(imageUrl)) return out;
      const url = `url("${imageUrl.replace(/["\\\n\r]/g, (c) => `\\${c}`)}")`;
      out.backgroundImage = faded ? `${wash(style)}, ${url}` : url;
      out.backgroundSize = 'cover';
      out.backgroundPosition = 'center';
      break;
    }
  }
  if (b.blur > 0) {
    out.filter = `blur(${b.blur}px)`;
    // Hides the blur's soft edge.
    out.transform = 'scale(1.06)';
  }
  return out;
}

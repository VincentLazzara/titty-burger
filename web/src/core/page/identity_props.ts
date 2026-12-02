// A collection's icon and its title's style (2026-11-21; the user: "maybe we add in custom icons,
// svgs, etc." and "for projects lets add the ability to edit the text more stylized. custom fonts
// (GOogle fonts), colors, styles, etc."). Both live in the collection's page block's props, as
// `icon` and `title_style` (no migration; the Mac ignores them), and are validated on read like
// every other style key (style.ts VALIDATORS): an invalid value is dropped, an invalid field of
// a valid value is left out. Pure: no DOM, no React.

const HEX = /^#[0-9a-f]{6}$/i;
const hex = (v: unknown) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

// -- icon ---------------------------------------------------------------------------------------

export const ICON_KINDS = ['glyph', 'emoji', 'letters', 'image'] as const;
export type IconKind = (typeof ICON_KINDS)[number];

/** The icon's colors: `fg` the glyph's or letters' color (absent: the look's accent); `bg` the
 *  tile's fill (absent or null: the fg tinted). Hex only. */
export interface IconColors {
  fg?: string;
  bg?: string | null;
}

export type CollectionIcon =
  | ({ kind: 'glyph'; name: string } & IconColors)
  | ({ kind: 'emoji'; value: string } & IconColors)
  | ({ kind: 'letters'; value: string } & IconColors)
  | ({
      kind: 'image';
      /** A `data:image/svg+xml;base64,` or `data:image/png;base64,` URI, sanitized before it was
       *  stored, at most MAX_ICON_SRC characters. */
      src: string;
      /** A one-colour SVG: drawn as a mask in `fg` instead of as an image. */
      mono?: boolean;
    } & IconColors);

/** An uploaded icon's data: URI, at most 24 KiB of text. */
export const MAX_ICON_SRC = 24 * 1024;
export const MAX_EMOJI = 16;
export const MAX_LETTERS = 3;
const GLYPH_NAME = /^[a-z0-9-]{1,48}$/;
const ICON_SRC = /^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/]+={0,2}$/;
// Control and format characters other than the joiners and selectors emoji are made of.
const CONTROL = /[\p{Cc}\u2028\u2029]/u;

const chars = (s: string) => [...s].length;

/** A stored icon, or undefined when it is not a valid one. */
export function readIcon(v: unknown): CollectionIcon | undefined {
  if (!isRecord(v)) return undefined;
  let icon: CollectionIcon;
  switch (v.kind) {
    case 'glyph':
      if (typeof v.name !== 'string' || !GLYPH_NAME.test(v.name)) return undefined;
      icon = { kind: 'glyph', name: v.name };
      break;
    case 'emoji': {
      const value = typeof v.value === 'string' ? v.value.trim() : '';
      if (!value || value.length > MAX_EMOJI || CONTROL.test(value)) return undefined;
      icon = { kind: 'emoji', value };
      break;
    }
    case 'letters': {
      const value = typeof v.value === 'string' ? v.value.trim() : '';
      if (!value || chars(value) > MAX_LETTERS || CONTROL.test(value)) return undefined;
      icon = { kind: 'letters', value };
      break;
    }
    case 'image': {
      const src = v.src;
      if (typeof src !== 'string' || src.length > MAX_ICON_SRC || !ICON_SRC.test(src))
        return undefined;
      icon = { kind: 'image', src };
      if (v.mono === true && src.startsWith('data:image/svg+xml')) icon.mono = true;
      break;
    }
    default:
      return undefined;
  }
  const fg = hex(v.fg);
  if (fg) icon.fg = fg;
  if (v.bg === null) icon.bg = null;
  else {
    const bg = hex(v.bg);
    if (bg) icon.bg = bg;
  }
  return icon;
}

/**
 * The glyph a collection's name suggests (the default icon and the picker's "Suggested"): the
 * Lucide icon of the first word that names a keyword, in the name's order. Deterministic.
 */
export const ICON_KEYWORDS: Readonly<Record<string, string>> = {
  apartment: 'house',
  home: 'house',
  house: 'house',
  flat: 'house',
  bath: 'bath',
  bathroom: 'bath',
  bed: 'bed-double',
  bedroom: 'bed-double',
  kitchen: 'utensils',
  food: 'utensils',
  recipe: 'chef-hat',
  cook: 'chef-hat',
  cooking: 'chef-hat',
  wall: 'frame',
  decor: 'frame',
  frame: 'frame',
  art: 'image',
  print: 'image',
  poster: 'image',
  '3d': 'box',
  record: 'disc-3',
  vinyl: 'disc-3',
  music: 'music',
  book: 'book-open',
  read: 'book-open',
  reading: 'book-open',
  garden: 'sprout',
  plant: 'sprout',
  flower: 'flower-2',
  travel: 'plane',
  trip: 'plane',
  vacation: 'tree-palm',
  beach: 'tree-palm',
  camp: 'tent',
  camping: 'tent',
  hike: 'mountain',
  hiking: 'mountain',
  gift: 'gift',
  clothes: 'shirt',
  outfit: 'shirt',
  fashion: 'shirt',
  wardrobe: 'shirt',
  shoe: 'footprints',
  sneaker: 'footprints',
  car: 'car',
  bike: 'bike',
  watch: 'watch',
  camera: 'camera',
  photo: 'camera',
  photography: 'camera',
  film: 'clapperboard',
  movie: 'clapperboard',
  game: 'gamepad-2',
  gaming: 'gamepad-2',
  tech: 'laptop',
  gadget: 'laptop',
  computer: 'laptop',
  office: 'briefcase',
  work: 'briefcase',
  furniture: 'armchair',
  chair: 'armchair',
  sofa: 'sofa',
  lamp: 'lamp',
  lighting: 'lamp',
  coffee: 'coffee',
  wine: 'wine',
  cocktail: 'wine',
  idea: 'lightbulb',
  inspiration: 'lightbulb',
  color: 'palette',
  colour: 'palette',
  paint: 'palette',
  design: 'palette',
  tool: 'hammer',
  diy: 'hammer',
  baby: 'baby',
  kid: 'baby',
  pet: 'paw-print',
  dog: 'paw-print',
  cat: 'paw-print',
  fitness: 'dumbbell',
  gym: 'dumbbell',
  health: 'heart-pulse',
  jewelry: 'gem',
  jewellery: 'gem',
  ring: 'gem',
  auction: 'gavel',
  antique: 'amphora',
  vintage: 'amphora',
  place: 'map-pin',
  map: 'map-pin',
  shop: 'shopping-bag',
  shopping: 'shopping-bag',
  wishlist: 'shopping-bag',
  note: 'notebook-pen',
  journal: 'notebook-pen',
  bookmark: 'bookmark',
  link: 'bookmark',
  architecture: 'building-2',
  building: 'building-2',
  lego: 'toy-brick',
  toy: 'toy-brick',
  favorite: 'star',
  favourite: 'star',
  cake: 'cake',
  baking: 'cake',
  sport: 'trophy',
};

/** Every glyph a keyword gives, once each (the default icons; drawn without a lazy load). */
export const KEYWORD_GLYPHS: readonly string[] = [...new Set(Object.values(ICON_KEYWORDS))];

const WORD = /[\p{L}\p{N}]+/gu;
const words = (name: string) => name.toLowerCase().match(WORD) ?? [];

function keywordOf(word: string): string | undefined {
  if (Object.hasOwn(ICON_KEYWORDS, word)) return ICON_KEYWORDS[word];
  // Plurals: prints, records, shoes, boxes.
  for (const cut of [1, 2]) {
    const stem = word.slice(0, -cut);
    if (word.length > cut + 2 && Object.hasOwn(ICON_KEYWORDS, stem)) return ICON_KEYWORDS[stem];
  }
  return undefined;
}

/** The glyphs the name's words suggest, in the name's order, once each. */
export function suggestedGlyphs(name: string): string[] {
  const out: string[] = [];
  const ws = words(name);
  for (const w of ws) {
    let g = keywordOf(w);
    // Run-together names ("walldecor", "bathroom2"): a keyword of four letters or more it starts with.
    if (!g) {
      for (const [k, v] of Object.entries(ICON_KEYWORDS))
        if (k.length >= 4 && w.startsWith(k)) {
          g = v;
          break;
        }
    }
    if (g && !out.includes(g)) out.push(g);
  }
  return out;
}

/** The name's monogram: the first letters of its first two words, else of its one word. */
export function monogram(name: string): string {
  const ws: string[] = name.match(WORD) ?? [];
  const first = (w: string | undefined) => (w ? [...w][0].toLocaleUpperCase() : '');
  return first(ws[0]) + first(ws[1]) || '·';
}

/** The icon a collection with none shows: a keyword's glyph, else its monogram. No colors (the
 *  look's accent on a tinted tile). */
export function defaultIcon(name: string): CollectionIcon {
  const glyph = suggestedGlyphs(name)[0];
  return glyph ? { kind: 'glyph', name: glyph } : { kind: 'letters', value: monogram(name) };
}

/** An icon as drawn: the stored one or the default, and its colors with the defaults applied. */
export interface ResolvedIcon {
  icon: CollectionIcon;
  /** The glyph's or letters' color: the icon's own, else the look's accent. */
  fg: string;
  /** The tile's fill, or null for the fg tinted. */
  bg: string | null;
  /** False when the icon is the default one from the name. */
  own: boolean;
}

/** The icon a collection shows: its own (validated) or the one its name suggests. */
export function resolveIcon(stored: unknown, name: string, accent: string): ResolvedIcon {
  const own = stored ? readIcon(stored) : undefined;
  const icon = own ?? defaultIcon(name);
  return { icon, fg: icon.fg ?? accent, bg: icon.bg ?? null, own: !!own };
}

// -- title style --------------------------------------------------------------------------------

/** The curated title faces (ui/look/title_fonts.ts holds their stacks and loaders). */
export const TITLE_FONT_IDS = [
  'newsreader',
  'instrument-sans',
  'jetbrains-mono',
  'nunito',
  'fraunces',
  'bodoni-moda',
  'instrument-serif',
  'dm-serif-display',
  'gloock',
  'bricolage-grotesque',
  'space-grotesk',
  'syne',
  'caveat',
] as const;
export type TitleFontId = (typeof TITLE_FONT_IDS)[number];
export const TITLE_CASES = ['none', 'upper', 'lower'] as const;
export type TitleCase = (typeof TITLE_CASES)[number];
export const TITLE_EFFECTS = ['none', 'outline', 'extrude', 'shadow', 'ink'] as const;
export type TitleEffect = (typeof TITLE_EFFECTS)[number];
export const TITLE_INTROS = [
  'none',
  'ink-bleed',
  'ink-drying',
  'word-rise',
  'underline',
  'blur-in',
] as const;
export type TitleIntro = (typeof TITLE_INTROS)[number];
export const TITLE_WEIGHT = { min: 300, max: 900, step: 50 } as const;
/** Letter spacing in hundredths of an em. */
export const TITLE_TRACKING = { min: -6, max: 14 } as const;
export const TITLE_GRADIENT_STOPS = { min: 2, max: 3 } as const;
/** The title's size steps on its page (absent: M, the title as before). */
export const TITLE_SIZES = ['s', 'm', 'l', 'xl'] as const;
export type TitleSize = (typeof TITLE_SIZES)[number];
/** An effect's strength, 0-100 in steps of 5 (absent: 50). */
export const TITLE_AMOUNT = { min: 0, max: 100, step: 5, initial: 50 } as const;

/**
 * How a collection's title is set (one block_props key, last writer wins as a whole). Every field
 * is optional; an absent `title_style` is the page's title as before.
 */
export interface TitleStyle {
  /**
   * The named look it was picked from (the editor's Looks). Kept when the style is adjusted
   * (WP-10.73: the editor shows "Edited" and offers Revert); null for a style that never was one.
   */
  look?: string | null;
  /** Adjusted since the look was picked: its own colours show, not the look's for the ground. */
  edited?: boolean;
  font?: TitleFontId;
  /** 300-900 in steps of 50. */
  weight?: number;
  /** Hundredths of an em, -6 to 14. */
  tracking?: number;
  case?: TitleCase;
  italic?: boolean;
  color?: string | null;
  /** 2 or 3 stops, left to right. */
  gradient?: string[] | null;
  effect?: TitleEffect;
  /** The effect's strength, 0-100 (absent: 50). */
  amount?: number;
  intro?: TitleIntro;
  /** The size step on the page (absent: M). Not part of a look: a look pick keeps it. */
  size?: TitleSize;
  /** Long names step down a size and balance their lines (absent: on). Kept like `size`. */
  fit?: boolean;
  /** The Wada combination the colour or gradient was picked from (`v1-193`), or null. */
  combo?: string | null;
}

const LOOK_ID = /^[a-z0-9-]{1,32}$/;
const COMBO_ID = /^[a-z0-9-]{1,32}$/;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && list.includes(v as T);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored title style, or undefined when it is not an object or keeps no valid field. */
export function readTitleStyle(v: unknown): TitleStyle | undefined {
  if (!isRecord(v)) return undefined;
  const out: TitleStyle = {};
  if (v.look === null) out.look = null;
  else if (typeof v.look === 'string' && LOOK_ID.test(v.look)) out.look = v.look;
  if (oneOf(TITLE_FONT_IDS, v.font)) out.font = v.font;
  if (finite(v.weight)) {
    const { min, max, step } = TITLE_WEIGHT;
    out.weight = Math.min(max, Math.max(min, Math.round(v.weight / step) * step));
  }
  if (finite(v.tracking)) {
    out.tracking = Math.min(
      TITLE_TRACKING.max,
      Math.max(TITLE_TRACKING.min, Math.round(v.tracking)),
    );
  }
  if (oneOf(TITLE_CASES, v.case)) out.case = v.case;
  if (typeof v.italic === 'boolean') out.italic = v.italic;
  if (v.color === null) out.color = null;
  else if (hex(v.color)) out.color = hex(v.color);
  if (v.gradient === null) out.gradient = null;
  else if (Array.isArray(v.gradient)) {
    const stops = v.gradient.map(hex);
    const { min, max } = TITLE_GRADIENT_STOPS;
    if (stops.length >= min && stops.length <= max && stops.every(Boolean))
      out.gradient = stops as string[];
  }
  if (oneOf(TITLE_EFFECTS, v.effect)) out.effect = v.effect;
  if (finite(v.amount)) {
    const { min, max, step } = TITLE_AMOUNT;
    out.amount = Math.min(max, Math.max(min, Math.round(v.amount / step) * step));
  }
  if (oneOf(TITLE_INTROS, v.intro)) out.intro = v.intro;
  if (typeof v.edited === 'boolean') out.edited = v.edited;
  if (oneOf(TITLE_SIZES, v.size)) out.size = v.size;
  if (typeof v.fit === 'boolean') out.fit = v.fit;
  if (v.combo === null) out.combo = null;
  else if (typeof v.combo === 'string' && COMBO_ID.test(v.combo)) out.combo = v.combo;
  return Object.keys(out).length ? out : undefined;
}

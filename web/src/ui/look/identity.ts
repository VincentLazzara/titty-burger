// A collection's identity (WP-10.27, contract C10; R-48, R-49; ADR-0015 §2): one accent and one
// wash from its page style, so the sidebar dot and selected row, the Home card, the All
// collections pile, the page title's dot and the film roll all carry the same look.
//
// accent: the page's accent (its preset's included), else the backdrop's dominant stop, else this
//   browser's legacy local accent (WP-10.7), else a hue from the name (lib/hue.ts); made to show
//   (3:1) on the library's surface in its light or dark theme.
// wash:   a live gradient's still frame (drawn by ThemeSurface; its CSS until then), else the
//   gradient, pattern or color as CSS, else the cover or backdrop picture blurred 24 px (drawn by
//   ThemeSurface; the accent until then), else a soft radial of the accent.
import { useMemo, useRef } from 'react';
import { seedProps } from '@/core/page/editor';
import {
  BACKDROPS,
  backdropCss,
  contrastRatio,
  isDarkColor,
  livePreset,
  normalizePageStyle,
  parseGradient,
  readableOn,
  type Backdrop,
  type PageStyle,
} from '@/core/page/style';
import { usePageStyles } from '@/data/page_styles';
import { inkFor } from '@/lib/hue';
import { useApp } from '@/ui/app/context';
import { pageSeed } from '@/ui/settings/CollectionStyle';
import { useScheme, type Scheme } from './scheme';

export type { Scheme } from './scheme';

export interface CollectionLook {
  id: string;
  /** The page's style (the defaults when it has none). */
  style: PageStyle;
  /** The identity color, readable (3:1) on the library's surface in the current theme. */
  accent: string;
  /** Whether the wash is dark (text over it is light). */
  dark: boolean;
  /** The cover item's id. */
  cover: string | null;
  /** A CSS `background` value for the wash. */
  washCss: string;
  /** The live preset, when the backdrop is a live gradient. */
  live: string | null;
}

export interface LookInput {
  id: string;
  name: string;
  /** The page's style, or null when the collection has no page block. */
  style: PageStyle | null;
  /** This browser's old local accent (prefs.collections[id].accent). */
  legacyAccent?: string | null;
}

/** The library's surface colors the accent must show on (styles.css --surface). */
export const SURFACES = { light: '#ffffff', dark: '#1d1f22' } as const;

const HEX = /^#[0-9a-f]{6}$/i;
const COLOR = /#([0-9a-f]{6})\b|rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/gi;

const toHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

/** The colors of a CSS value with their weight: chroma (max - min channel) times alpha. */
function weightedColors(css: string): { hex: string; weight: number; alpha: number }[] {
  const out: { hex: string; weight: number; alpha: number }[] = [];
  for (const m of css.matchAll(COLOR)) {
    let rgb: number[];
    let alpha = 1;
    if (m[1]) rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    else {
      rgb = [m[2], m[3], m[4]].map(Number);
      if (m[5] !== undefined) alpha = Number(m[5]);
    }
    const weight = (Math.max(...rgb) - Math.min(...rgb)) * alpha;
    out.push({ hex: toHex(rgb[0], rgb[1], rgb[2]), weight, alpha });
  }
  return out;
}

/**
 * The opaque colours a color, gradient or pattern backdrop paints (its base and solid stops; the
 * soft glows and grain aside), for what words on it are measured against. Empty for none or a
 * picture.
 */
export function washStops(b: Backdrop): string[] {
  if (b.kind === 'color') return b.value && HEX.test(b.value) ? [b.value.toLowerCase()] : [];
  if (b.kind !== 'gradient' && b.kind !== 'pattern') return [];
  const own = b.kind === 'gradient' ? parseGradient(b.value) : null;
  const def = b.value ? BACKDROPS[b.value] : undefined;
  const css = own ? `${own.from} ${own.to}` : def ? `${def.color} ${def.image}` : '';
  const stops = weightedColors(css.replace(/url\("[^"]*"\)/g, ''))
    .filter((c) => c.alpha >= 0.9)
    .map((c) => c.hex);
  return [...new Set(stops)];
}

/**
 * The stop that gives a backdrop its color: the most colorful one (chroma by opacity), so a pale
 * wash's tint and a dark one's glow both count. Null for none or a picture.
 */
export function dominantStop(b: Backdrop): string | null {
  if (b.kind === 'color') return b.value && HEX.test(b.value) ? b.value.toLowerCase() : null;
  if (b.kind !== 'gradient' && b.kind !== 'pattern') return null;
  const own = b.kind === 'gradient' ? parseGradient(b.value) : null;
  const def = b.value ? BACKDROPS[b.value] : undefined;
  const css = own ? `${own.from} ${own.to}` : def ? `${def.color} ${def.image}` : '';
  // Data URIs (grain, tiles) hold colors of their own that are not the backdrop's stops.
  const colors = weightedColors(css.replace(/url\("[^"]*"\)/g, ''));
  if (!colors.length) return null;
  return colors.reduce((best, c) => (c.weight > best.weight ? c : best)).hex;
}

/** A CSS image list split at its top-level commas. */
export function washLayers(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(css.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = css.slice(start).trim();
  if (last) out.push(last);
  return out;
}

const rgbList = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');

/** A soft radial of the accent: the wash of a collection with no backdrop or picture. */
function accentWash(accent: string, scheme: Scheme): string {
  const c = rgbList(accent);
  const [a, b] = scheme === 'dark' ? [0.42, 0.24] : [0.3, 0.16];
  return [
    `radial-gradient(120% 160% at 0% 0%, rgba(${c}, ${a}) 0%, transparent 62%)`,
    `radial-gradient(90% 120% at 100% 100%, rgba(${c}, ${b}) 0%, transparent 70%)`,
  ].join(', ');
}

/** A gradient's or pattern's layers as one `background` shorthand, each with its size. */
function backdropShorthand(style: PageStyle): string | null {
  const b = style.backdrop;
  if (b.kind === 'color') return b.value;
  if (b.kind !== 'gradient' && b.kind !== 'pattern') return null;
  const css = backdropCss({ ...style, backdrop: { ...b, mode: 'immersive', blur: 0 } });
  if (!css.backgroundImage) return null;
  const images = washLayers(css.backgroundImage);
  const sizes = css.backgroundSize ? washLayers(css.backgroundSize) : [];
  const positions = css.backgroundPosition ? washLayers(css.backgroundPosition) : [];
  const layers = images.map((img, i) => {
    // As in CSS, a shorter list of sizes or positions repeats.
    const size = sizes.length ? sizes[i % sizes.length] : null;
    const pos = positions.length ? positions[i % positions.length] : null;
    return size || pos ? `${img} ${pos ?? '0 0'} / ${size ?? 'auto'}` : img;
  });
  return `${layers.join(', ')}, ${css.backgroundColor ?? 'transparent'}`;
}

function washIsDark(style: PageStyle): boolean {
  const b = style.backdrop;
  if (b.kind === 'color' && b.value) return isDarkColor(b.value);
  if (b.kind === 'gradient' || b.kind === 'pattern') {
    const def = b.value ? BACKDROPS[b.value] : undefined;
    if (def) return def.dark;
    const own = parseGradient(b.value);
    if (own) return isDarkColor(own.from) && isDarkColor(own.to);
  }
  return style.dark ?? false;
}

/** The look of one collection in the library's light or dark theme. */
export function collectionLook(input: LookInput, scheme: Scheme): CollectionLook {
  const style = input.style ?? normalizePageStyle(null);
  const raw =
    style.accent ??
    dominantStop(style.backdrop) ??
    (input.legacyAccent && HEX.test(input.legacyAccent)
      ? input.legacyAccent.toLowerCase()
      : null) ??
    inkFor(input.name);
  const ground = SURFACES[scheme];
  const accent = contrastRatio(raw, ground) >= 3 ? raw : readableOn(raw, ground, 3);
  const live = livePreset(style.backdrop);
  const washCss = backdropShorthand(style) ?? accentWash(accent, scheme);
  const picture = ['none', 'image', 'media'].includes(style.backdrop.kind);
  return {
    id: input.id,
    style,
    accent,
    dark: washIsDark(style),
    cover: picture ? style.cover : null,
    washCss,
    live,
  };
}

/** The picture a look's wash shows when it has no gradient, pattern or color: backdrop, then cover. */
export function washPicture(look: CollectionLook): string | null {
  const b = look.style.backdrop;
  if (b.kind === 'image') return b.value;
  // WP-10.65: a baked background washes with the item it was made from.
  if (b.kind === 'media') return b.fx?.source?.kind === 'item' ? b.fx.source.id : null;
  if (b.kind === 'none') return look.cover;
  return null;
}

const sameLook = (a: CollectionLook, b: CollectionLook) =>
  a.style === b.style &&
  a.accent === b.accent &&
  a.dark === b.dark &&
  a.cover === b.cover &&
  a.washCss === b.washCss &&
  a.live === b.live;

/**
 * Every live collection's look, by id. A look whose inputs did not change is the same object, and
 * when none changed the map is too, so a library write (a new index) draws nothing again.
 */
export function useCollectionLooks(): Map<string, CollectionLook> {
  const { account, library, prefs } = useApp();
  const styles = usePageStyles(account);
  const scheme = useScheme();
  const last = useRef<Map<string, CollectionLook>>(new Map());
  const collections = library.index.collections;
  const legacy = prefs.collections;
  return useMemo(() => {
    const prev = last.current;
    const next = new Map<string, CollectionLook>();
    let changed = prev.size !== collections.length;
    for (const c of collections) {
      const own = styles.get(c.id);
      const seed = own ? null : pageSeed({ collections: legacy }, c.id);
      const style = own ?? (seed ? normalizePageStyle(seedProps(seed)) : null);
      const made = collectionLook(
        {
          id: c.id,
          name: typeof c.name === 'string' ? c.name : '',
          style,
          legacyAccent: legacy?.[c.id]?.accent ?? null,
        },
        scheme,
      );
      const before = prev.get(c.id);
      // A look made from a seed is new each time; compare its values.
      const keep =
        before &&
        (before.style === made.style ||
          (!own && JSON.stringify(before.style) === JSON.stringify(made.style))) &&
        sameLook({ ...before, style: made.style }, made);
      next.set(c.id, keep ? before : made);
      if (!keep) changed = true;
    }
    if (!changed) return prev;
    last.current = next;
    return next;
  }, [collections, styles, legacy, scheme]);
}

/** One collection's look, or null when it is not a live collection. */
export function useCollectionLook(id: string | null | undefined): CollectionLook | null {
  const looks = useCollectionLooks();
  return id ? (looks.get(id) ?? null) : null;
}

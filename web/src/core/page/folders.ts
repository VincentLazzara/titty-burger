// The folder stack's colors (WP-10.62; the user, 2026-11-14: "add color schemes auto"). Each
// folder gets a flat fill and the ink that reads on it; every scheme has a light and a dark side.
//
// - auto: each child's own color, from its cover's dominant color, else the dominant colors of its
//   newest pictures (a hue mean weighted by saturation), softened into a pastel of similar
//   luminance so the stack reads as one set; a child with no color (or only greys) takes a stable
//   pastel from a hash of its id. The hues are then spread across the whole stack: a folder within
//   28° of an earlier one moves the least it takes to clear every earlier one (when there is room).
// - pastel: the reference set (pink, yellow, green, blue, violet, peach).
// - earth: muted clay, sage, sand, slate, ochre and lichen.
// - mono: tints of the page's accent.
//
// Auto's light fills sit in 0.44–0.70 relative luminance and mono's tints near it; pastel and
// earth keep their set colors on light pages (up to about 0.80, the yellow), all with dark ink.
// Every scheme's dark fills are deeper (0.075–0.14 for auto, pastel and earth) and saturated, like
// jewel-toned pastels rather than mud: on the dark side a dark yellow would read as olive and a
// dark gold as mustard, so golds gather into amber and terracotta (26°–38°, a little more
// saturated) and yellow-greens move toward green first. Light ink on all of them. The ink
// is textColorFor's (at least 4.5:1, WCAG AA for the small count as well as the large name);
// `soft`, for the count and the subcollections' counts, is the ink a little toward the fill and
// still 4.5:1.
import type { ChildrenPalette } from './style';
import { contrastRatio, fromHsl, hslOf, luminance, textColorFor } from './style';

export interface FolderColor {
  fill: string;
  ink: string;
  /** The ink a little toward the fill, still at least 4.5:1 on it. */
  soft: string;
}

export interface FolderSource {
  id: string;
  /** The child's own color (auto); null when it has none. */
  color: string | null;
}

/** The reference folders (the user's Framer component). */
export const PASTEL_SET = ['#ffadb5', '#f0ee9a', '#b3e18c', '#8fb8e0', '#c5a6f5', '#ffc8a8'];
/** Clay, sage, sand, slate, ochre, lichen. */
export const EARTH_SET = ['#d9a68f', '#b6c5a2', '#e4d3b0', '#a8b6c5', '#d4b77f', '#c8c6a0'];

const HEX = /^#[0-9a-f]{6}$/i;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Below this saturation a color is a grey and says nothing about the collection's hue. */
const GREY = 0.12;

interface Band {
  sat: [number, number];
  light: [number, number];
  lum: [number, number];
  start: number;
}
const LIGHT: Band = { sat: [0.42, 0.78], light: [0.68, 0.88], lum: [0.44, 0.7], start: 0.8 };
const DARK: Band = { sat: [0.44, 0.55], light: [0.2, 0.5], lum: [0.075, 0.14], start: 0.36 };
/** The dark side's golds (26°–38°): a little more saturated, so they read amber, not mustard. */
const DARK_GOLD_SAT: [number, number] = [0.58, 0.66];
/** Where the dark side's gold band ends: above it a dark fill reads mustard (Studio's #7f6430). */
const GOLD_END = 38;

/**
 * A hue as it reads on the dark side: at a dark fill's luminance 26°–70° (gold, yellow) turns
 * mustard or olive, so it gathers into amber and terracotta (26°–38°), and 70°–125°
 * (yellow-green) into green (100°–125°). No dark fill takes 38°–100°.
 */
export function darkHue(h: number): number {
  const d = (((h % 1) + 1) % 1) * 360;
  if (d >= 26 && d < 70) return (26 + ((d - 26) * (GOLD_END - 26)) / 44) / 360;
  if (d >= 70 && d < 125) return (100 + ((d - 70) * 25) / 55) / 360;
  return d / 360;
}

/** Whether a dark fill may take this hue (darkHue never returns 38°–100°). */
const darkShows = (h: number) => h * 360 < GOLD_END || h * 360 >= 100;
/** Whether a dark fill's hue is one of the golds, which take DARK_GOLD_SAT. */
const darkGold = (h: number) => h * 360 > 26 - 1e-6 && h * 360 < GOLD_END;

/** A hue as a soft pastel: the band's saturation, its lightness moved until its luminance fits. */
export function soften(h: number, s: number, dark: boolean): string {
  return paint(dark ? darkHue(h) : h, s, dark);
}

/** soften without the dark side's move of golds and yellow-greens. */
function paint(h: number, s: number, dark: boolean): string {
  const b = dark ? DARK : LIGHT;
  const [lo, hi] = dark && darkGold(h) ? DARK_GOLD_SAT : b.sat;
  const sat = clamp(dark ? s * 0.85 : s, lo, hi);
  let l = b.start;
  for (let i = 0; i < 60; i++) {
    const y = luminance(fromHsl(h, sat, l));
    if (y < b.lum[0] && l < b.light[1]) l += 0.005;
    else if (y > b.lum[1] && l > b.light[0]) l -= 0.005;
    else break;
  }
  return fromHsl(h, sat, l);
}

/** FNV-1a of a string, as a hue 0 to 1: the same id always gets the same pastel. */
export function hashHue(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 0x100000000;
}

/** Several colors as one: their hues' mean weighted by saturation; null when all are greys. */
export function blendColors(colors: readonly (string | null | undefined)[]): string | null {
  let x = 0;
  let y = 0;
  let w = 0;
  let s = 0;
  let l = 0;
  for (const c of colors) {
    if (!c || !HEX.test(c)) continue;
    const [ch, cs, cl] = hslOf(c.toLowerCase());
    if (cs < GREY) continue;
    x += Math.cos(ch * 2 * Math.PI) * cs;
    y += Math.sin(ch * 2 * Math.PI) * cs;
    w += cs;
    s += cs * cs;
    l += cl * cs;
  }
  if (w === 0) return null;
  const hue = (Math.atan2(y, x) / (2 * Math.PI) + 1) % 1;
  return fromHsl(hue, s / w, l / w);
}

/** A child's own color: its cover's dominant color, else its pictures' blended; null if none. */
export function autoColor(
  cover: string | null | undefined,
  pictures: readonly (string | null | undefined)[],
): string | null {
  return blendColors([cover]) ?? blendColors(pictures);
}

const mix = (a: string, b: string, t: number) => {
  const ch = (c: string, i: number) => parseInt(c.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) => Math.round(ch(a, i) * (1 - t) + ch(b, i) * t))
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`;
};

/** A fill with its ink. */
export function inkOn(fill: string): FolderColor {
  const ink = textColorFor(fill);
  const soft = mix(ink, fill, 0.24);
  return { fill, ink, soft: contrastRatio(soft, fill) >= 4.5 ? soft : ink };
}

/** The distance between two hues (0 to 1) round the wheel: 0 to 0.5. */
export const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

/** How far apart two folders' hues stay, when the stack has room: 28°. */
export const MIN_HUE_GAP = 28 / 360;

/**
 * Hues spread across a whole stack, in order: each one that sits within `gap` of an earlier one
 * moves, a degree at a time either way, the least it takes to clear them all (skipping hues that
 * `allowed` refuses); when no hue clears them (a stack of more than a dozen), it takes the nearest
 * hue farthest from them.
 */
export function spreadHues(
  hues: readonly number[],
  gap = MIN_HUE_GAP,
  allowed: (h: number) => boolean = () => true,
): number[] {
  const out: number[] = [];
  const nearest = (h: number) => out.reduce((m, o) => Math.min(m, hueGap(h, o)), 1);
  // A hair under the gap still clears it: 18° and 46° are 28° apart, whatever the floats say.
  const room = gap - 1e-9;
  for (const h0 of hues) {
    let best = h0;
    let bestGap = nearest(h0);
    for (let k = 1; k <= 180 && bestGap < room; k++) {
      for (const h of [(h0 + k / 360) % 1, (h0 - k / 360 + 1) % 1]) {
        if (!allowed(h)) continue;
        const g = nearest(h);
        if (g > bestGap + 1e-9) {
          best = h;
          bestGap = g;
          if (g >= room) break;
        }
      }
    }
    out.push(best);
  }
  return out;
}

function autoFills(sources: readonly FolderSource[], dark: boolean): string[] {
  const own = sources.map((src) => {
    const c = src.color && HEX.test(src.color) ? hslOf(src.color.toLowerCase()) : null;
    return c && c[1] >= GREY ? c : [hashHue(src.id), 0.62, 0.5];
  });
  // Spread the hues as the fills will show them (the dark side gathers golds into amber).
  const shown = own.map(([h]) => (dark ? darkHue(h) : h));
  const spread = spreadHues(shown, MIN_HUE_GAP, dark ? darkShows : undefined);
  return own.map(([, s], i) => paint(spread[i], s, dark));
}

const MONO_LIGHT = [0.8, 0.88, 0.73, 0.84, 0.76, 0.9];
const MONO_DARK = [0.3, 0.38, 0.25, 0.34, 0.28, 0.41];

function monoFills(count: number, accent: string, dark: boolean): string[] {
  const [h, s0] = HEX.test(accent) ? hslOf(accent.toLowerCase()) : [0.04, 0.8];
  const grey = s0 < 0.08;
  const s = grey ? 0 : dark ? clamp(s0 * 0.6, 0.18, 0.4) : clamp(s0, 0.28, 0.62);
  const steps = dark ? MONO_DARK : MONO_LIGHT;
  return Array.from({ length: count }, (_, i) => fromHsl(h, s, steps[i % steps.length]));
}

function setFills(set: readonly string[], count: number, dark: boolean): string[] {
  return Array.from({ length: count }, (_, i) => {
    const c = set[i % set.length];
    if (!dark) return c;
    const [h, s] = hslOf(c);
    return soften(h, s, true);
  });
}

/** Each folder's colors, in order, for a scheme on a light or dark page. */
export function folderColors(
  sources: readonly FolderSource[],
  palette: ChildrenPalette,
  opts: { dark: boolean; accent: string },
): FolderColor[] {
  const n = sources.length;
  const fills =
    palette === 'pastel'
      ? setFills(PASTEL_SET, n, opts.dark)
      : palette === 'earth'
        ? setFills(EARTH_SET, n, opts.dark)
        : palette === 'mono'
          ? monoFills(n, opts.accent, opts.dark)
          : autoFills(sources, opts.dark);
  return fills.map(inkOn);
}

/** Three swatches of a scheme for the Customize picker. */
export function paletteSwatches(
  palette: ChildrenPalette,
  opts: { dark: boolean; accent: string },
  sources: readonly FolderSource[] = [],
): string[] {
  const three = [0, 1, 2].map((i) => sources[i] ?? { id: `swatch-${i}`, color: null });
  return folderColors(three, palette, opts).map((c) => c.fill);
}

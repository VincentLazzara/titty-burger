// Effects on a collection page's header and background (WP-10.65, ADR-0021 §4; the approved
// mockups, Design artifact "Image Effects Editor", Header and Background artboards). The pickers
// offer a few effects drawn in the page's own colours (or riso inks for the header) with one size
// control; this file turns those choices into EffectSpecs the engine bakes, checks that the page's
// text still reads on a faded background, and saves the baked file as a new collection_media row
// the page points at. Pure apart from the injected `bake` and the editor, so it runs in Node.
//
// Storage (decided here, ADR-0021 §4 "settled in WP-10.65"): a styled header is a new
// collection_media cover row named by `cover_media`, with its provenance in the page block's
// `cover_fx`; the previous header row is kept. A styled background is a collection_media row named
// by a `media` backdrop that carries its own `fx`. Both rows use role `cover`, the only role the
// server takes today (0032); the backdrop prop, not the role, says what a row is for.
import { INKS, effectDef } from '@/core/effects/registry';
import {
  REF_SIDE,
  type EffectId,
  type EffectParams,
  type EffectSpec,
  type Rgba,
} from '@/core/effects/types';
import type { PageEditor, StyleOptions } from './editor';
import type { FxSource, MediaFx } from './media_fx';
import { MAX_FADE, contrastRatio, luminance, type Backdrop, type PageStyle } from './style';

/** The header picker's tiles, in the mockup's order; `none` is "Plain". */
export const HEADER_EFFECTS = [
  'none',
  'halftone',
  'riso',
  'noisy_halftone',
  'dither',
  'overprint',
] as const;
export type HeaderEffect = (typeof HEADER_EFFECTS)[number];
/** The background picker's tiles, in the mockup's order; `none` is "Photo". */
export const BACKGROUND_EFFECTS = [
  'none',
  'dither',
  'halftone',
  'noisy_halftone',
  'ascii',
  'bitmap',
] as const;
export type BackgroundEffect = (typeof BACKGROUND_EFFECTS)[number];

/** The header's "Dot size" / "Grain size", in pixels at REF_SIDE. */
export const HEADER_SIZE = { min: 2, max: 18, default: 7 } as const;
/** The background's "Pattern size", in pixels at REF_SIDE. */
export const PATTERN_SIZE = { min: 1, max: 10, default: 4 } as const;
/** "Fade into page colour", in percent. */
export const FADE = { min: 0, max: MAX_FADE, default: 62 } as const;
/** WCAG AA for body text. */
export const READABLE_RATIO = 4.5;

/** The header's colours: the page's own, or riso inks on cream. */
export type InkMode = 'page' | 'riso';

export interface PageInks {
  ink: string;
  accent: string;
  paper: string;
}

const HEX = /^#[0-9a-f]{6}$/i;
const inkHex = (id: string) => INKS.find((i) => i.id === id)!.hex;
const RISO = {
  one: [inkHex('blue')],
  two: [inkHex('fluorescent_pink'), inkHex('blue')],
  three: ['#00a0e9', '#e4007f', '#ffe100'],
  paper: inkHex('cream_paper'),
};

/** The riso inks the "Riso inks" choice shows as dots. */
export const RISO_DOTS = [RISO.two[0], RISO.two[1], RISO.paper] as const;

// -- colours ------------------------------------------------------------------------------------

type RGB = [number, number, number];
const rgbOf = (c: string): RGB => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as RGB;
const hexOf = (c: readonly number[]) =>
  `#${c
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** `a` moved towards `b` by `t` (0: a, 1: b), in sRGB as the CSS wash blends. */
export function mixHex(a: string, b: string, t: number): string {
  const A = rgbOf(a);
  const B = rgbOf(b);
  return hexOf(A.map((v, i) => v + (B[i] - v) * t));
}

/**
 * The page's own colours for an effect (ADR-0021 §4 "page colours"): paper is the document colour,
 * ink the text colour, accent the accent. A page that sets none takes the library's (`fallback`,
 * read from the theme by the caller). An ink that would not show on the paper (under 3:1) is
 * swapped for black or white, so a tile never comes out blank; an accent that does not show
 * (under 1.5:1) becomes the ink.
 */
export function pageInks(
  style: Pick<PageStyle, 'docColor' | 'textColor' | 'accent'>,
  fallback: { ink: string; paper: string },
): PageInks {
  const pick = (c: string | null | undefined, or: string) =>
    c && HEX.test(c) ? c.toLowerCase() : or;
  const paper = pick(style.docColor, fallback.paper.toLowerCase());
  let ink = pick(style.textColor, fallback.ink.toLowerCase());
  if (contrastRatio(ink, paper) < 3) {
    ink =
      contrastRatio('#111111', paper) >= contrastRatio('#ffffff', paper) ? '#111111' : '#ffffff';
  }
  let accent = pick(style.accent, ink);
  if (contrastRatio(accent, paper) < 1.5) accent = ink;
  return { ink, accent, paper };
}

// -- specs --------------------------------------------------------------------------------------

const spec = (effect: EffectId, params: EffectParams): EffectSpec => ({
  effect,
  // Built from the page's colours and one size, not from a preset (registry presets carry their
  // own inks): "Custom" in the item editor's terms.
  preset: null,
  params,
  v: 1,
});

/** The header effect a tile and "Save header" bake, or null for Plain. As in the mockup. */
export function headerSpec(
  effect: HeaderEffect,
  options: { mode: InkMode; size: number; inks: PageInks },
): EffectSpec | null {
  const { mode } = options;
  const size = Math.min(HEADER_SIZE.max, Math.max(HEADER_SIZE.min, Math.round(options.size)));
  const page = mode === 'page';
  // Riso and overprint multiply their inks into the paper, so on a dark page (dark paper, light
  // text) they would come out black. There the page's light text colour becomes the paper and its
  // dark paper colour an ink (review of WP-10.65: the dark-theme tiles were blank).
  const multiply = effect === 'riso' || effect === 'overprint';
  const inks = page && multiply ? printable(options.inks) : options.inks;
  const one = page ? [inks.ink] : RISO.one;
  // A page without its own accent has accent = ink, and two identical inks print as grey noise;
  // there the second ink is the riso pink, which reads on any light paper.
  const accent = contrastRatio(inks.accent, inks.ink) < 1.5 ? RISO.two[0] : inks.accent;
  const two = page ? [accent, inks.ink] : RISO.two;
  const paper = page ? inks.paper : RISO.paper;
  const fine = Math.max(1, Math.round(size / 3));
  switch (effect) {
    case 'none':
      return null;
    case 'halftone':
      return spec('halftone', {
        shape: 'dot',
        cell: size,
        angle: 45,
        contrast: 1.15,
        inks: one,
        paper,
      });
    case 'riso':
      return spec('riso', {
        inks: two,
        paper,
        screen: 'grain',
        cell: fine,
        misreg: 3,
        grain: 0.5,
        contrast: 1.15,
      });
    case 'noisy_halftone':
      return spec('noisy_halftone', {
        cell: size,
        angle: 45,
        grain: 0.7,
        contrast: 1.2,
        inks: one,
        paper,
      });
    case 'dither':
      return spec('dither', { method: 'bayer4', scale: fine, inks: one, paper, contrast: 1.1 });
    case 'overprint':
      return spec('overprint', {
        inks: page ? two : RISO.three,
        paper,
        cell: size,
        misreg: 4,
        grain: 0.15,
        contrast: 1.1,
      });
  }
}

/** Page inks for a multiplied print: as they are on light paper, turned around on dark paper. */
function printable(inks: PageInks): PageInks {
  if (luminance(inks.paper) >= 0.25) return inks;
  const paper = inks.ink;
  const accent = contrastRatio(inks.accent, paper) >= 1.5 ? inks.accent : inks.paper;
  return { ink: inks.paper, accent, paper };
}

/** Whether the header's size control reads "Grain size" (fine screens) or "Dot size". */
export const sizeIsGrain = (effect: HeaderEffect) => effect === 'dither' || effect === 'riso';

/** The background effect a tile and "Save background" bake, or null for Photo. As in the mockup. */
export function backgroundSpec(
  effect: BackgroundEffect,
  options: { scale: number; inks: PageInks },
): EffectSpec | null {
  const scale = Math.min(PATTERN_SIZE.max, Math.max(PATTERN_SIZE.min, Math.round(options.scale)));
  const inks = [options.inks.ink];
  const paper = options.inks.paper;
  switch (effect) {
    case 'none':
      return null;
    case 'dither':
      return spec('dither', { method: 'bayer8', scale, inks, paper, contrast: 1 });
    case 'halftone':
      return spec('halftone', {
        shape: 'dot',
        cell: scale * 3,
        angle: 45,
        contrast: 1,
        inks,
        paper,
      });
    case 'noisy_halftone':
      return spec('noisy_halftone', {
        cell: scale * 2,
        angle: 45,
        grain: 0.8,
        contrast: 1.1,
        inks,
        paper,
      });
    case 'ascii':
      return spec('ascii', { cell: scale * 3, color: 'ink', inks, paper, contrast: 1.1 });
    case 'bitmap':
      return spec('bitmap', { scale, threshold: 0.6, inks, paper });
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clampTo = (v: number, r: { min: number; max: number }) =>
  Math.min(r.max, Math.max(r.min, Math.round(v)));

/**
 * The header picker's choices behind a saved header's spec (the picker opens where it was), or
 * null when the header was not made by this picker's effects.
 */
export function headerChoiceOf(
  s: EffectSpec | null | undefined,
): { effect: HeaderEffect; mode: InkMode; size: number } | null {
  if (!s || !(HEADER_EFFECTS as readonly string[]).includes(s.effect)) return null;
  const effect = s.effect as HeaderEffect;
  const p = s.params;
  const cell = num(p.cell);
  const scale = num(p.scale);
  const size =
    effect === 'riso' && cell !== null
      ? cell * 3
      : effect === 'dither' && scale !== null
        ? scale * 3
        : (cell ?? HEADER_SIZE.default);
  const inks = Array.isArray(p.inks) ? p.inks : [];
  const mode: InkMode =
    p.paper === RISO.paper &&
    inks.length > 0 &&
    inks.every((c) => [...RISO.two, ...RISO.three].includes(c))
      ? 'riso'
      : 'page';
  return { effect, mode, size: clampTo(size, HEADER_SIZE) };
}

/** The background picker's choices behind a saved background's spec, or null (as above). */
export function backgroundChoiceOf(
  s: EffectSpec | null | undefined,
): { effect: BackgroundEffect; scale: number } | null {
  if (!s || !(BACKGROUND_EFFECTS as readonly string[]).includes(s.effect)) return null;
  const effect = s.effect as BackgroundEffect;
  const p = s.params;
  const cell = num(p.cell);
  const scale =
    effect === 'dither' || effect === 'bitmap'
      ? (num(p.scale) ?? PATTERN_SIZE.default)
      : cell === null
        ? PATTERN_SIZE.default
        : cell / (effect === 'noisy_halftone' ? 2 : 3);
  return { effect, scale: clampTo(scale, PATTERN_SIZE) };
}

/**
 * A spec for a small tile shown `side` CSS pixels on its long side. Sizes are at REF_SIDE, so a
 * tile drawn as a true miniature would shrink a 7 px dot to under a pixel; as in the mockup, the
 * tile shows the pattern at 0.6 of its size on the page instead, so the effects can be told apart.
 */
export function thumbSpec(s: EffectSpec, side: number): EffectSpec {
  const k = (0.6 * REF_SIDE) / Math.max(1, side);
  const px = new Set(
    effectDef(s.effect)
      .controls.filter((c) => c.kind === 'range' && c.unit === 'px')
      .map((c) => c.key),
  );
  const params: EffectParams = { ...s.params };
  for (const key of px) {
    const v = params[key];
    if (typeof v === 'number') params[key] = Math.round(v * k * 100) / 100;
  }
  return { ...s, params };
}

// -- readability --------------------------------------------------------------------------------

/**
 * The mean colour of a picture as it lies on `under` (its alpha composed over it), from about
 * 4096 sampled pixels: the "average background" the contrast check reads.
 */
export function averageColor(img: Rgba, under = '#ffffff'): string {
  const [ur, ug, ub] = rgbOf(under);
  const n = img.width * img.height;
  if (n === 0) return under.toLowerCase();
  const step = Math.max(1, Math.floor(n / 4096));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let p = 0; p < n; p += step) {
    const i = p * 4;
    const a = img.data[i + 3]! / 255;
    r += img.data[i]! * a + ur * (1 - a);
    g += img.data[i + 1]! * a + ug * (1 - a);
    b += img.data[i + 2]! * a + ub * (1 - a);
    count += 1;
  }
  return hexOf([r / count, g / count, b / count]);
}

export interface Readability {
  /** WCAG contrast of the page's text on the faded average background, 1 to 21. */
  ratio: number;
  ok: boolean;
  /** The faded average background colour. */
  ground: string;
}

/**
 * ADR-0021 §4, WP-10.65 design notes: the text colour against the background's average colour
 * once faded `fade` percent into the paper, as the page draws it (the wash over the picture).
 */
export function readability(input: {
  text: string;
  average: string;
  paper: string;
  fade: number;
}): Readability {
  const t = Math.min(MAX_FADE, Math.max(0, input.fade)) / 100;
  const ground = mixHex(input.average, input.paper, t);
  const ratio = contrastRatio(input.text, ground);
  return { ratio, ok: ratio >= READABLE_RATIO, ground };
}

/** The least fade (in whole percent) that makes the text readable, or null when none does. */
export function fadeToRead(input: { text: string; average: string; paper: string }): number | null {
  for (let f = 0; f <= MAX_FADE; f += 1) if (readability({ ...input, fade: f }).ok) return f;
  return null;
}

// -- saving -------------------------------------------------------------------------------------

/** The effects worker's bake (web/src/workers/effects_client.ts `bakeEffect`). */
export type Bake = (
  source: Blob,
  spec: EffectSpec,
) => Promise<{
  blob: Blob;
  mime: 'image/webp' | 'image/png';
  width: number;
  height: number;
  sha256: string;
}>;

type Attach = Pick<PageEditor, 'attachPageMedia'>;

async function bakeFile(bake: Bake, source: Blob, s: EffectSpec) {
  const out = await bake(source, s);
  return {
    bytes: new Uint8Array(await out.blob.arrayBuffer()),
    mime: out.mime,
    width: out.width,
    height: out.height,
    sha256: out.sha256,
  };
}

/**
 * "Save header" (ADR-0021 §4): bakes `spec` from the source picture, writes the new
 * collection_media row and then points the page at it with its provenance, in one undo step. The
 * previous header row is kept (keepCover), so the user can switch back.
 */
export async function saveStyledHeader(
  editor: Attach,
  input: { id: string; source: Blob; from: FxSource | null; spec: EffectSpec; bake: Bake },
): Promise<void> {
  const file = await bakeFile(input.bake, input.source, input.spec);
  const fx: MediaFx = { source: input.from, spec: input.spec };
  const keep: StyleOptions = { keepCover: true };
  await editor.attachPageMedia(input.id, file, { cover_media: input.id, cover_fx: fx }, keep);
}

/**
 * A version of an item as the page's header ("Use as page header" in the version strip): its
 * bytes copied as they are into a new collection_media row, the old header kept.
 */
export async function copyAsHeader(
  editor: Attach,
  input: {
    id: string;
    file: { bytes: Uint8Array; mime: string; width: number | null; height: number | null };
    from: FxSource;
    spec: EffectSpec | null;
  },
): Promise<void> {
  const fx: MediaFx = { source: input.from, spec: input.spec };
  await editor.attachPageMedia(
    input.id,
    input.file,
    { cover_media: input.id, cover_fx: fx },
    { keepCover: true },
  );
}

/** The backdrop "Save background" writes for a baked picture: faded into the paper when asked. */
export function mediaBackdrop(id: string, fade: number, fx: MediaFx): Backdrop {
  const f = Math.min(MAX_FADE, Math.max(0, Math.round(fade)));
  return { kind: 'media', value: id, mode: f > 0 ? 'faded' : 'immersive', blur: 0, fade: f, fx };
}

/** The backdrop "Save background" writes for the photo itself (Photo): the item, faded. */
export function photoBackdrop(itemId: string, fade: number): Backdrop {
  const f = Math.min(MAX_FADE, Math.max(0, Math.round(fade)));
  return { kind: 'image', value: itemId, mode: f > 0 ? 'faded' : 'immersive', blur: 0, fade: f };
}

/**
 * "Save background": bakes the effect from the item's picture, writes the collection_media row,
 * then the `media` backdrop that names it (one undo step). The backdrop it replaces, when it was
 * a baked one too, has its row soft-deleted by setStyle (Undo brings it back).
 */
export async function saveStyledBackground(
  editor: Attach,
  input: { id: string; source: Blob; from: FxSource; spec: EffectSpec; fade: number; bake: Bake },
): Promise<void> {
  const file = await bakeFile(input.bake, input.source, input.spec);
  const backdrop = mediaBackdrop(input.id, input.fade, { source: input.from, spec: input.spec });
  await editor.attachPageMedia(input.id, file, { backdrop });
}

// The curated faces a collection's title can be set in (2026-11-21; the user: "custom fonts
// (GOogle fonts)"). Self-hosted from Fontsource packages (the CSP's `font-src 'self'`: no Google
// CDN), each fetched the first time a title, card or picker row shows it: `load()` imports the
// package's CSS as a chunk of its own and Vite emits its woff2 files as hashed assets. Variable
// builds where Fontsource has one; static builds import only the 400 weight (and its italic).
// Newsreader, Instrument Sans and JetBrains Mono are already loaded by styles.css; their italics
// and Nunito load here.
import { useEffect, useState, type CSSProperties } from 'react';
import type { TitleFontId, TitleStyle } from '@/core/page/identity_props';
import { t } from '@/messages/t';

export { TITLE_FONT_IDS, type TitleFontId } from '@/core/page/identity_props';

export interface TitleFont {
  id: TitleFontId;
  /** The face's name, as the font list shows it. */
  readonly label: string;
  /** A CSS font-family stack that ends in a generic family. */
  family: string;
  /** Imports the face's CSS (once; later calls resolve at once). */
  load(): Promise<void>;
  /** Fraunces' extra axes (SOFT, WONK) and optical size, where the build has them. */
  axes?: { soft?: true; wonk?: true; opsz?: true };
  variable: boolean;
  /** The build has an italic (else the browser slants it). */
  italic: boolean;
  /** The weights the build draws, [lightest, boldest]; a static face has one. */
  weights: readonly [number, number];
}

/** `fn` run once; a run that fails is forgotten, so the next call tries again. */
export const once = (fn: () => Promise<unknown>): (() => Promise<void>) => {
  let p: Promise<void> | null = null;
  return () =>
    (p ??= fn()
      .then(() => undefined)
      .catch((e: unknown) => {
        p = null;
        throw e;
      }));
};

const SERIF = "'Iowan Old Style', Georgia, serif";
const SANS = "system-ui, -apple-system, 'Segoe UI', sans-serif";

function font(
  id: TitleFontId,
  family: string,
  load: () => Promise<unknown>,
  rest: Pick<TitleFont, 'variable' | 'italic' | 'weights'> & Pick<Partial<TitleFont>, 'axes'>,
): TitleFont {
  return {
    id,
    get label() {
      return t(`identity.font.${id}`);
    },
    family,
    load: once(load),
    ...rest,
  };
}

export const TITLE_FONTS: readonly TitleFont[] = [
  font(
    'newsreader',
    `'Newsreader Variable', ${SERIF}`,
    // styles.css imports opsz.css and opsz-italic.css.
    () => Promise.resolve(),
    { variable: true, italic: true, weights: [200, 800], axes: { opsz: true } },
  ),
  font(
    'instrument-sans',
    `'Instrument Sans Variable', ${SANS}`,
    () => import('@fontsource-variable/instrument-sans/wght-italic.css'),
    { variable: true, italic: true, weights: [400, 700] },
  ),
  font(
    'jetbrains-mono',
    "'JetBrains Mono Variable', ui-monospace, 'SF Mono', Menlo, monospace",
    () => import('@fontsource-variable/jetbrains-mono/wght-italic.css'),
    { variable: true, italic: true, weights: [100, 800] },
  ),
  font(
    'nunito',
    `'Nunito Variable', ${SANS}`,
    () =>
      Promise.all([
        import('@fontsource-variable/nunito'),
        import('@fontsource-variable/nunito/wght-italic.css'),
      ]),
    { variable: true, italic: true, weights: [200, 900] },
  ),
  font(
    'fraunces',
    `'Fraunces Variable', ${SERIF}`,
    () =>
      Promise.all([
        import('@fontsource-variable/fraunces/full.css'),
        import('@fontsource-variable/fraunces/full-italic.css'),
      ]),
    {
      variable: true,
      italic: true,
      weights: [100, 900],
      axes: { soft: true, wonk: true, opsz: true },
    },
  ),
  font(
    'bodoni-moda',
    `'Bodoni Moda Variable', 'Didot', ${SERIF}`,
    () =>
      Promise.all([
        import('@fontsource-variable/bodoni-moda/opsz.css'),
        import('@fontsource-variable/bodoni-moda/opsz-italic.css'),
      ]),
    { variable: true, italic: true, weights: [400, 900], axes: { opsz: true } },
  ),
  font(
    'instrument-serif',
    `'Instrument Serif', ${SERIF}`,
    () =>
      Promise.all([
        import('@fontsource/instrument-serif/400.css'),
        import('@fontsource/instrument-serif/400-italic.css'),
      ]),
    { variable: false, italic: true, weights: [400, 400] },
  ),
  font(
    'dm-serif-display',
    `'DM Serif Display', ${SERIF}`,
    () =>
      Promise.all([
        import('@fontsource/dm-serif-display/400.css'),
        import('@fontsource/dm-serif-display/400-italic.css'),
      ]),
    { variable: false, italic: true, weights: [400, 400] },
  ),
  font('gloock', `'Gloock', ${SERIF}`, () => import('@fontsource/gloock/400.css'), {
    variable: false,
    italic: false,
    weights: [400, 400],
  }),
  font(
    'bricolage-grotesque',
    `'Bricolage Grotesque Variable', ${SANS}`,
    () => import('@fontsource-variable/bricolage-grotesque/opsz.css'),
    { variable: true, italic: false, weights: [200, 800], axes: { opsz: true } },
  ),
  font(
    'space-grotesk',
    `'Space Grotesk Variable', ${SANS}`,
    () => import('@fontsource-variable/space-grotesk'),
    { variable: true, italic: false, weights: [300, 700] },
  ),
  font('syne', `'Syne Variable', ${SANS}`, () => import('@fontsource-variable/syne'), {
    variable: true,
    italic: false,
    weights: [400, 800],
  }),
  font(
    'caveat',
    "'Caveat Variable', 'Bradley Hand', 'Segoe Print', cursive",
    () => import('@fontsource-variable/caveat'),
    { variable: true, italic: false, weights: [400, 700] },
  ),
];

const BY_ID = new Map<string, TitleFont>(TITLE_FONTS.map((f) => [f.id, f]));

export function titleFont(id: TitleFontId | string | null | undefined): TitleFont | null {
  return id ? (BY_ID.get(id) ?? null) : null;
}

/** The first family of a stack, as `document.fonts.load` takes it. */
const firstFamily = (stack: string) => stack.split(',')[0].trim();

/**
 * Loads a title face and waits until the browser can draw it (`document.fonts.load`), so a title
 * swaps once to the face instead of flashing its fallback. Resolves false for an unknown id; never
 * rejects (a failed load leaves the fallback).
 */
export async function ensureTitleFont(
  id: TitleFontId | string | null | undefined,
  opts: { weight?: number; italic?: boolean } = {},
): Promise<boolean> {
  const f = titleFont(id);
  if (!f) return false;
  try {
    await f.load();
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fonts?.load) {
      const style = opts.italic ? 'italic ' : '';
      await fonts.load(`${style}${opts.weight ?? 400} 1em ${firstFamily(f.family)}`);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a title style's face is ready to draw (always true without one). Starts loading it, so
 * every surface that shows a styled title (page, Home cards, children strips, piles, the rail
 * flyout) calls the loader, not only the page.
 */
export function useTitleFont(style: TitleStyle | null | undefined): boolean {
  const id = style?.font ?? null;
  const weight = style?.weight;
  const italic = style?.italic ?? false;
  const key = id ? `${id}:${weight ?? ''}:${italic}` : '';
  const [ready, setReady] = useState<string>(id ? '' : key);
  useEffect(() => {
    if (!id) return;
    let live = true;
    void ensureTitleFont(id, { weight, italic }).then(() => live && setReady(key));
    return () => {
      live = false;
    };
  }, [id, weight, italic, key]);
  return !id || ready === key;
}

/** The variable axes a title style sets (Fraunces' SOFT and WONK for the Ink effect). */
export function titleVariation(style: TitleStyle | null | undefined): string | undefined {
  const f = titleFont(style?.font);
  if (!f?.axes?.soft || style?.effect !== 'ink') return undefined;
  return "'SOFT' 100, 'WONK' 1";
}

/**
 * The type of a styled title as inline CSS: face, weight, tracking, case and slant. Colour,
 * gradient, effect and intro are the surface's (they differ between the page and a card). Empty
 * for no style, so the surface's own CSS applies as before.
 */
export function titleTypeCss(style: TitleStyle | null | undefined): CSSProperties {
  if (!style) return {};
  const out: CSSProperties = {};
  const f = titleFont(style.font);
  if (f) out.fontFamily = f.family;
  if (style.weight !== undefined) out.fontWeight = style.weight;
  if (style.tracking !== undefined) out.letterSpacing = `${style.tracking / 100}em`;
  if (style.case === 'upper') out.textTransform = 'uppercase';
  else if (style.case === 'lower') out.textTransform = 'lowercase';
  else if (style.case === 'none') out.textTransform = 'none';
  if (style.italic !== undefined) out.fontStyle = style.italic ? 'italic' : 'normal';
  const variation = titleVariation(style);
  if (variation) out.fontVariationSettings = variation;
  return out;
}

// How a collection page's style reaches the screen (WP-10.15, ADR-0013 §3). The page block's
// style, or before the first edit the browser's old local style as the first edit will write it
// (editor.seedProps), and the CSS custom properties the page's document sets on itself so every
// part inside, cards included, takes the page's colors and font:
//   --page-doc, --page-text, --page-accent   the document, text and accent colors (when set), as
//                                            shown: made to read on the document, or on the
//                                            library's surface when the page keeps it (adaptColor)
//   --page-heading                           the title's and headings' color (when set)
//   --page-font, --page-title-font           the body and title typefaces
//   --page-pad                               the document's side padding (strips bleed into it)
//   --page-gap                               the spacing between cards and rows (WP-10.27, R-47)
//   --page-texture, --page-texture-size      the page's grain on the document sheet, in the
//                                            sheet's own ink (R-46; other patterns: unset)
// With document colors the library's tokens (--bg, --surface, --surface-2, --ink, --muted, --line,
// --accent) are mixed from them inside the document (styles.css "Collection pages").
import type { CSSProperties } from 'react';
import { seedProps, type PageSeed } from '@/core/page/editor';
import type { Page } from '@/core/page/model';
import { SPACINGS, type Spacing } from '@/core/page/faces';
import {
  normalizePageStyle,
  shownColors,
  textureLayers,
  type PageFont,
  type PageStyle,
  type Texture,
} from '@/core/page/style';

export function shownStyle(page: Page, seed: PageSeed | null): PageStyle {
  if (page.page || !seed) return page.style;
  return normalizePageStyle(seedProps(seed));
}

const FONTS: Record<PageFont, { body: string; title: string }> = {
  default: { body: 'var(--font-ui)', title: 'var(--font-display)' },
  serif: { body: 'var(--font-display)', title: 'var(--font-display)' },
  mono: { body: 'var(--font-mono)', title: 'var(--font-mono)' },
  rounded: {
    body: "'Nunito Variable', var(--font-ui)",
    title: "'Nunito Variable', var(--font-ui)",
  },
};

export interface PageLook {
  style: CSSProperties;
  /** light or dark document colors; undefined keeps the library's. */
  colors: 'light' | 'dark' | undefined;
  /** The document is a sheet of its own (colors or a backdrop), not the library's table. */
  sheet: boolean;
  /** Its own text, heading and accent colors are set. */
  text: boolean;
  heading: boolean;
  accent: boolean;
  /** The pattern the document sheet carries ('none' when it stays around it) and the spacing. */
  texture: Texture;
  spacing: Spacing;
}

/** The library's own document ground, for a page that keeps it: its surface color and theme. */
export interface LibraryGround {
  color: string;
  dark: boolean;
}

export function pageLook(style: PageStyle, library?: LibraryGround): PageLook {
  const font = FONTS[style.font];
  const vars: Record<string, string> = {
    '--page-font': font.body,
    '--page-title-font': font.title,
  };
  const shown = shownColors(style, style.docColor ?? library?.color ?? null);
  if (style.docColor) vars['--page-doc'] = style.docColor;
  if (shown.text) vars['--page-text'] = shown.text;
  if (shown.heading) vars['--page-heading'] = shown.heading;
  if (shown.accent) vars['--page-accent'] = shown.accent;
  vars['--page-gap'] = `${SPACINGS[style.spacing]}px`;
  const texture = textureLayers(style.texture, style.dark ?? library?.dark ?? false);
  // Only a pattern that suits text (the grain) lies on the document sheet too.
  if (texture?.onSheet) {
    vars['--page-texture'] = texture.base.backgroundImage;
    vars['--page-texture-size'] = texture.base.backgroundSize ?? 'auto';
  }
  const colors = style.docColor ? (style.dark ? 'dark' : 'light') : undefined;
  return {
    style: vars as CSSProperties,
    colors,
    sheet: Boolean(style.docColor) || style.backdrop.kind !== 'none',
    text: Boolean(shown.text),
    heading: Boolean(shown.heading),
    accent: Boolean(shown.accent),
    texture: texture?.onSheet ? style.texture : 'none',
    spacing: style.spacing,
  };
}

/** What a popup drawn outside the page (in document.body) copies from it to take its colors. */
export interface PageTheme {
  'data-page-theme': '';
  'data-colors'?: string;
  'data-text'?: '';
  'data-heading'?: '';
  'data-accent'?: '';
  style: Record<string, string>;
}

const THEME_VARS = [
  '--page-doc',
  '--page-text',
  '--page-heading',
  '--page-accent',
  '--page-font',
] as const;

/**
 * The colors of the page document around `el` (the slash menu and the format toolbar are portals,
 * so the page's own variables do not reach them), or null outside a page or on a page with the
 * library's own colors. styles.css mixes the tokens on `[data-page-theme]` as on the document.
 */
export function pageTheme(el: Element | null | undefined): PageTheme | null {
  const doc = el?.closest<HTMLElement>('.page-doc');
  if (!doc) return null;
  const style: Record<string, string> = {};
  for (const v of THEME_VARS) {
    const value = doc.style.getPropertyValue(v);
    if (value) style[v] = value;
  }
  return {
    'data-page-theme': '',
    'data-colors': doc.getAttribute('data-colors') ?? undefined,
    'data-text': doc.hasAttribute('data-text') ? '' : undefined,
    'data-heading': doc.hasAttribute('data-heading') ? '' : undefined,
    'data-accent': doc.hasAttribute('data-accent') ? '' : undefined,
    style,
  };
}

/**
 * The same colors for a part of the page drawn beside its document rather than inside it (the
 * block dock in the gutter), from the page's look; null on a page with the library's own colors.
 */
export function lookTheme(look: PageLook): PageTheme | null {
  if (!look.colors && !look.text && !look.accent) return null;
  const vars = look.style as Record<string, string | undefined>;
  const style: Record<string, string> = {};
  for (const v of THEME_VARS) {
    const value = vars[v];
    if (value) style[v] = value;
  }
  return {
    'data-page-theme': '',
    'data-colors': look.colors,
    'data-text': look.text ? '' : undefined,
    'data-heading': look.heading ? '' : undefined,
    'data-accent': look.accent ? '' : undefined,
    style,
  };
}

// A collection's icon (2026-11-21; the user: "right now theyre just dots no obvious way to see hwat
// is what. maybe we add in custom icons, svgs, etc."): the sidebar rows, the rail's tiles, a closed
// parent's children and the flyout draw it with <IconTile>. The icon is the collection's own
// (block_props `icon`) or one from its name (a keyword's glyph, else its monogram), in its colors
// or the look's accent on a tinted tile.
//
// Decorative (aria-hidden): the row's or tile's link names the collection. Letters and emoji are
// drawn from data-text by CSS, so a row link's text stays the collection's name. An uploaded
// picture renders only through <img src> or as a CSS mask, never as inline markup.
import { useMemo, type CSSProperties, type HTMLAttributes } from 'react';
import {
  monogram,
  resolveIcon,
  type CollectionIcon,
  type ResolvedIcon,
} from '@/core/page/identity_props';
import { contrastRatio, readableOn } from '@/core/page/style';
import { useShellLook } from '@/ui/home/useShellLook';
import { useGlyph } from './glyphs';
import { useTileGround } from './scheme';
import '@/styles/identity.css';

export type IconVariant = 'tile' | 'glyph' | 'mini';

export interface IconTileColors {
  fg: string;
  /** null: the fg tinted. */
  bg: string | null;
}

export interface IconTileProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'color'> {
  icon: CollectionIcon;
  colors: IconTileColors;
  /** px: the tile's side (default 22; mini 15), or the bare glyph's for `glyph`. */
  size?: number;
  /** tile: filled in the colors; glyph: the bare glyph in fg; mini: a small tile. */
  variant?: IconVariant;
  /** The collection's name: its monogram shows while a lazy glyph loads, or for an unknown one. */
  name?: string;
}

const letterCount = (s: string) => Math.min(3, [...s].length);

/** How much of the fg tints a tile with no fill (identity.css: color-mix 18% over the ground). */
export const TILE_TINT = 0.18;
/** Icons are non-text graphics: WCAG 1.4.11's 3:1. */
const ICON_CONTRAST = 3;

/** `fg` at `alpha` over `ground`, as the browser composites it (sRGB, per channel). */
export function tintOver(fg: string, ground: string, alpha = TILE_TINT): string {
  const ch = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2]
    .map((i) =>
      Math.round(alpha * ch(fg, i) + (1 - alpha) * ch(ground, i))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/**
 * The colour a glyph is drawn in so it reads at 3:1 on what is behind it: on a tile with its own
 * fill, the fg as picked (a Wada pair reads by construction); on a tinted tile, the fg nudged
 * until it reads on its own tint over `ground`; a bare glyph, on `ground` itself. The tint stays
 * the picked colour's.
 */
export function tileInk(
  fg: string,
  bg: string | null,
  ground: string,
  variant: IconVariant = 'tile',
): string {
  if (bg || !/^#[0-9a-f]{6}$/i.test(fg) || !/^#[0-9a-f]{6}$/i.test(ground)) return fg;
  const behind = variant === 'glyph' ? ground : tintOver(fg, ground);
  return contrastRatio(fg, behind) >= ICON_CONTRAST ? fg : readableOn(fg, behind, ICON_CONTRAST);
}

function TextMark({ text }: { text: string }) {
  return <span className="ci-text" data-text={text} data-len={letterCount(text)} />;
}

function GlyphMark({ name, fallback }: { name: string; fallback: string | null }) {
  const Glyph = useGlyph(name);
  if (Glyph) return <Glyph aria-hidden focusable={false} />;
  return fallback ? <TextMark text={fallback} /> : null;
}

export function IconTile({
  icon,
  colors,
  size,
  variant = 'tile',
  name,
  className,
  style,
  ...rest
}: IconTileProps) {
  const ground = useTileGround();
  const ink = useMemo(
    () => tileInk(colors.fg, colors.bg, ground, variant),
    [colors.fg, colors.bg, ground, variant],
  );
  const css = {
    ...style,
    '--ci-fg': colors.fg,
    '--ci-ink': ink,
    ...(colors.bg ? { '--ci-bg': colors.bg } : {}),
    ...(size ? { '--ci-size': `${size}px` } : {}),
  } as CSSProperties;
  const mono = icon.kind === 'image' && icon.mono;
  let mark;
  switch (icon.kind) {
    case 'glyph':
      mark = <GlyphMark name={icon.name} fallback={name !== undefined ? monogram(name) : null} />;
      break;
    case 'emoji':
    case 'letters':
      mark = <TextMark text={icon.value} />;
      break;
    case 'image':
      mark = mono ? (
        <span
          className="ci-mask"
          style={{ maskImage: `url("${icon.src}")`, WebkitMaskImage: `url("${icon.src}")` }}
        />
      ) : (
        <img src={icon.src} alt="" draggable={false} decoding="async" />
      );
      break;
  }
  return (
    <span
      aria-hidden
      {...rest}
      className={className ? `ci-tile ${className}` : 'ci-tile'}
      data-variant={variant}
      data-kind={icon.kind}
      // The Lucide name picks the glyph's hover motion in the sidebar (sidebar_icons.css).
      data-glyph={icon.kind === 'glyph' ? icon.name : undefined}
      data-mono={mono ? '' : undefined}
      data-tint={colors.bg ? undefined : ''}
      style={css}
    >
      {mark}
    </span>
  );
}

/**
 * A collection's icon as drawn: its own or its name's default, fg its own or the look's accent,
 * bg its own or null (tinted). Re-derived only when the stored icon, name or accent changes.
 */
export function useCollectionIcon(collectionId: string, name: string): ResolvedIcon {
  const shell = useShellLook(collectionId, name);
  const stored = shell.icon;
  const accent = shell.accent;
  return useMemo(() => resolveIcon(stored, name, accent), [stored, name, accent]);
}

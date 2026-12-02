// A collection's identity as the shell shows it (R-48): its accent for the sidebar dot and the
// Home card, the wash behind its selected row, its cover, caption style and font. Read from
// WP-10.27's `collectionLook` (C10) when it is there; before that, from the legacy local style.
import type { CollectionIcon, TitleStyle } from '@/core/page/identity_props';
import { inkFor } from '@/lib/hue';
import type { Prefs } from '@/prefs/prefs';
import type { CollectionLook } from '@/ui/look/identity';

export type CardCaption = 'plain' | 'glass' | 'placard' | 'sticky';

export interface ShellLook {
  accent: string;
  /** CSS for the wash: the backdrop's still frame or gradient, or a soft radial of the accent. */
  washCss: string;
  /** The look is a dark one: light words on it. */
  dark: boolean;
  /** How the Home card captions the name (the collection's caption style). */
  caption: CardCaption;
  /** The collection's display font, as a CSS font-family, if it has one. */
  font: string | null;
  /** The wash is opaque (a color, gradient or pattern) and sets its own text color; else it is
   *  a tint over the library's surface and text keeps the library's ink. */
  ground: 'own' | 'app';
  /** The full look, for ThemeSurface; null before WP-10.27's identity is read. */
  look: CollectionLook | null;
  /** The collection's own icon (block_props `icon`); null: the default from its name. */
  icon: CollectionIcon | null;
  /** The collection's title style (block_props `title_style`); null: the title as before. */
  titleStyle: TitleStyle | null;
}

/** The look before WP-10.27's identity is read: the legacy local accent, else a hue of the name. */
export function fallbackLook(prefs: Prefs, id: string, name: string): ShellLook {
  const accent = prefs.collections[id]?.accent ?? inkFor(name);
  return {
    accent,
    washCss: accentWash(accent),
    dark: false,
    caption: 'plain',
    font: null,
    ground: 'app',
    look: null,
    icon: null,
    titleStyle: null,
  };
}

export function accentWash(accent: string): string {
  return `radial-gradient(120% 140% at 100% 50%, color-mix(in oklab, ${accent} 70%, transparent) 0%, color-mix(in oklab, ${accent} 26%, transparent) 55%, transparent 100%)`;
}

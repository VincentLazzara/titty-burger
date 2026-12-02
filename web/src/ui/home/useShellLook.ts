// A collection's look for the shell (R-48): WP-10.27's identity (C10), read once per window
// (LooksContext, provided by the library screen) and shared by the sidebar rows, the rail, Home's
// cards and All collections' piles.
import { createContext, useContext } from 'react';
import type { PageFont } from '@/core/page/style';
import { useApp } from '@/ui/app/context';
import type { CollectionLook } from '@/ui/look/identity';
import { fallbackLook, type CardCaption, type ShellLook } from './looks';

export const LooksContext = createContext<Map<string, CollectionLook> | null>(null);

/** The title typeface of a page font, for a card's masthead. */
const TITLE_FONTS: Record<PageFont, string | null> = {
  default: null,
  serif: 'var(--font-display)',
  mono: 'var(--font-mono)',
  rounded: "'Nunito Variable', var(--font-ui)",
};

export function shellLook(look: CollectionLook): ShellLook {
  return {
    accent: look.accent,
    washCss: look.washCss,
    dark: look.dark,
    caption: (look.style.captionStyle ?? 'plain') as CardCaption,
    font: TITLE_FONTS[look.style.font] ?? null,
    ground: ['color', 'gradient', 'pattern'].includes(look.style.backdrop.kind) ? 'own' : 'app',
    look,
    icon: look.style.icon,
    titleStyle: look.style.titleStyle,
  };
}

export function useShellLook(id: string, name: string): ShellLook {
  const { prefs } = useApp();
  const looks = useContext(LooksContext);
  const look = looks?.get(id);
  return look ? shellLook(look) : fallbackLook(prefs, id, name);
}

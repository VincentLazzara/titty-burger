// A collection page's typeface (WP-10.15, ADR-0013 §3 `font`; Craft's Default / Serif / Mono /
// Rounded): Instrument Sans, Newsreader, JetBrains Mono or Nunito, each card set in its own face.
// Nunito is fetched the first time it shows (prefs/theme.ts loadPageFont).
import { useEffect } from 'react';
import { FONTS, type PageFont } from '@/core/page/style';
import { t } from '@/messages/t';
import { loadPageFont } from '@/prefs/theme';
import { gridKeys } from './gridNav';

/** The CSS font stack of each page font, as the page's --page-font (ui/page/look.ts). */
export const FONT_FACES: Record<PageFont, string> = {
  default: 'var(--font-ui)',
  serif: 'var(--font-display)',
  mono: 'var(--font-mono)',
  rounded: "'Nunito Variable', var(--font-ui)",
};

export function FontPicker({
  value,
  onChange,
}: {
  value: PageFont;
  onChange(font: PageFont): void;
}) {
  useEffect(() => loadPageFont('rounded'), []);
  return (
    <div
      role="radiogroup"
      aria-label={t('page.style.font')}
      className="grid grid-cols-2 gap-2"
      onKeyDown={gridKeys}
    >
      {FONTS.map((f) => {
        const on = value === f;
        return (
          <button
            key={f}
            type="button"
            role="radio"
            aria-checked={on}
            data-grid-cell=""
            data-font-choice={f}
            tabIndex={on ? 0 : -1}
            className="style-font"
            onClick={() => !on && onChange(f)}
          >
            <span className="style-font-sample" style={{ fontFamily: FONT_FACES[f] }} aria-hidden>
              {t('page.style.fontSample')}
            </span>
            <span className="text-[12px] font-medium text-ink">{t(`page.style.font.${f}`)}</span>
            <span className="text-[10.5px] text-muted">{t(`page.style.fontFace.${f}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

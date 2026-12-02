// Two small choices of a page's style (WP-10.15, ADR-0013 §3 `separator`, `card_style`): the
// separator dividers take when they have no style of their own (line, dots, wave, ornament,
// space), each shown as it draws; and the card style of this page (the library's, rounded, flat
// or polaroid), each a little card.
import {
  PAGE_CARD_STYLES,
  SEPARATORS,
  type PageCardStyle,
  type Separator,
} from '@/core/page/style';
import { t } from '@/messages/t';
import { DividerArt } from '../blocks/DividerBlock';
import { gridKeys } from './gridNav';

export function SeparatorPicker({
  value,
  onChange,
}: {
  value: Separator;
  onChange(separator: Separator): void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={t('page.style.separator')}
      className="grid grid-cols-5 gap-1.5"
      onKeyDown={gridKeys}
    >
      {SEPARATORS.map((s) => {
        const on = value === s;
        return (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-grid-cell=""
            data-separator-choice={s}
            className="style-choice"
            onClick={() => !on && onChange(s)}
          >
            <span className="style-sep-art" aria-hidden>
              {s === 'space' ? <span className="style-sep-space" /> : <DividerArt style={s} />}
            </span>
            <span className="style-choice-label">{t(`page.separator.${s}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

const CARD_CHOICES: readonly (PageCardStyle | 'library')[] = ['library', ...PAGE_CARD_STYLES];

export function CardStylePicker({
  value,
  onChange,
}: {
  value: PageCardStyle | null;
  onChange(style: PageCardStyle | null): void;
}) {
  const current = value ?? 'library';
  return (
    <div
      role="radiogroup"
      aria-label={t('page.style.cards')}
      className="grid grid-cols-4 gap-1.5"
      onKeyDown={gridKeys}
    >
      {CARD_CHOICES.map((c) => {
        const on = current === c;
        return (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-grid-cell=""
            data-card-choice={c}
            className="style-choice"
            onClick={() => !on && onChange(c === 'library' ? null : c)}
          >
            <span className="style-card-art" data-kind={c} aria-hidden>
              <i />
            </span>
            <span className="style-choice-label">{t(`page.style.cards.${c}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

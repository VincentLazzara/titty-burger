// The Style panel's palettes (2026-11-12, core/page/palettes.ts): each a small page in its own
// colors (the document on its backdrop, a heading "Aa", two lines of text and the accent), light
// ones then dark ones. One pick writes the backdrop, document, text, heading and accent colors.
import { PALETTES, currentPalette } from '@/core/page/palettes';
import type { PageStyle } from '@/core/page/style';
import { t } from '@/messages/t';
import { Tip } from '@/ui/kit/popover';
import { gridKeys } from './gridNav';

export function PalettePicker({ style, onPick }: { style: PageStyle; onPick(id: string): void }) {
  const current = currentPalette(style);
  return (
    <div
      role="radiogroup"
      aria-label={t('page.style.palette')}
      className="style-palettes"
      onKeyDown={gridKeys}
    >
      {PALETTES.map((p, i) => {
        const on = current === p.id;
        const name = t(p.name);
        return (
          <Tip key={p.id} label={name} side="top">
            <button
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={name}
              tabIndex={on || (!current && i === 0) ? 0 : -1}
              data-grid-cell=""
              data-palette={p.id}
              className="style-palette"
              style={{ background: p.ground }}
              onClick={() => onPick(p.id)}
            >
              <span className="style-palette-doc" style={{ background: p.doc }} aria-hidden>
                <span className="style-palette-aa" style={{ color: p.heading }}>
                  {t('page.style.fontSample')}
                </span>
                <span className="style-palette-line" style={{ background: p.text }} />
                <span className="style-palette-line short" style={{ background: p.text }} />
                <span className="style-palette-dot" style={{ background: p.accent }} />
              </span>
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

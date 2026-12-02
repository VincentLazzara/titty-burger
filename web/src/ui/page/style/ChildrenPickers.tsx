// Customize › Subcollections (ADR-0018 §3–§4, WP-10.62): whether the page shows its children's
// strip and its children's items read down, how the strip draws them (cards or folders), and for
// folders their color scheme (auto, pastel, earth, mono; each shown as three of its fills on this
// page's ground) and what the pointer does (lift or tilt). Each pick is one style write of one key.
import type { CSSProperties, ReactNode } from 'react';
import { paletteSwatches } from '@/core/page/folders';
import {
  CHILDREN_HOVERS,
  CHILDREN_LOOKS,
  CHILDREN_PALETTES,
  type ChildrenHover,
  type ChildrenLook,
  type ChildrenPalette,
  type PagePatch,
  type PageStyle,
} from '@/core/page/style';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Switch } from '@/ui/kit/controls';
import { useScheme } from '@/ui/look/scheme';
import { gridKeys } from './gridNav';
import { tokenColor } from './tokens';
import '@/styles/folders.css';

function Choices<T extends string>({
  label,
  list,
  value,
  attr,
  onPick,
  art,
  name,
}: {
  label: string;
  list: readonly T[];
  value: T;
  attr: string;
  onPick(v: T): void;
  art(v: T): ReactNode;
  name(v: T): string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid gap-1.5"
      style={{ gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))` }}
      onKeyDown={gridKeys}
    >
      {list.map((v) => {
        const on = value === v;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-grid-cell=""
            {...{ [attr]: v }}
            className="style-choice pressable"
            onClick={() => !on && onPick(v)}
          >
            {art(v)}
            <span className="style-choice-label">{name(v)}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ChildrenPickers({
  style,
  write,
}: {
  style: PageStyle;
  write(patch: PagePatch): void;
}) {
  const { prefs } = useApp();
  const scheme = useScheme();
  const dark = style.dark ?? scheme === 'dark';
  const accent = style.accent ?? prefs.accent ?? tokenColor('--accent', '#ec5b2a');
  const folders = style.childrenLook === 'folders';
  return (
    <div data-children-pickers="">
      <div className="style-group">
        <label className="style-field cursor-pointer" data-children-strip-switch="">
          <span className="min-w-0">
            <span className="style-field-label block">{t('page.children.show')}</span>
            <span className="block text-[11.5px] text-muted">{t('page.children.showHint')}</span>
          </span>
          <Switch
            checked={style.childrenStrip}
            onCheckedChange={(on) => write({ children_strip: on ? null : false })}
            aria-label={t('page.children.show')}
          />
        </label>
        <label className="style-field cursor-pointer" data-read-down-switch="">
          <span className="min-w-0">
            <span className="style-field-label block">{t('page.readDown')}</span>
            <span className="block text-[11.5px] text-muted">{t('page.readDownHint')}</span>
          </span>
          <Switch
            checked={style.readDown !== 'off'}
            onCheckedChange={(on) => write({ read_down: on ? null : 'off' })}
            aria-label={t('page.readDown')}
          />
        </label>
      </div>
      {style.childrenStrip && (
        <>
          <p className="look-subheading">{t('page.children.look')}</p>
          <Choices<ChildrenLook>
            label={t('page.children.look')}
            list={CHILDREN_LOOKS}
            value={style.childrenLook}
            attr="data-children-look-choice"
            onPick={(v) => write({ children_look: v === 'cards' ? null : v })}
            name={(v) => t(`page.children.look.${v}`)}
            art={(v) => <span className="children-look-art" data-look={v} aria-hidden />}
          />
        </>
      )}
      {style.childrenStrip && folders && (
        <>
          <p className="look-subheading">{t('page.children.colors')}</p>
          <p className="look-hint">{t('page.children.colorsHint')}</p>
          <Choices<ChildrenPalette>
            label={t('page.children.colors')}
            list={CHILDREN_PALETTES}
            value={style.childrenPalette}
            attr="data-children-palette-choice"
            onPick={(v) => write({ children_palette: v === 'auto' ? null : v })}
            name={(v) => t(`page.children.palette.${v}`)}
            art={(v) => (
              <span className="children-palette-art" aria-hidden>
                {paletteSwatches(v, { dark, accent }).map((c, i) => (
                  <i key={i} style={{ '--fill': c } as CSSProperties} />
                ))}
              </span>
            )}
          />
          <p className="look-subheading">{t('page.children.hover')}</p>
          <Choices<ChildrenHover>
            label={t('page.children.hover')}
            list={CHILDREN_HOVERS}
            value={style.childrenHover}
            attr="data-children-hover-choice"
            onPick={(v) => write({ children_hover: v === 'lift' ? null : v })}
            name={(v) => t(`page.children.hover.${v}`)}
            art={(v) => <span className="children-hover-art" data-hover={v} aria-hidden />}
          />
        </>
      )}
    </div>
  );
}

// The Layout panel (07 §4.4; F12 and its addendum): the five layout tiles, then two columns, the
// Sort choices and the options of the chosen layout (Size, Show names, Gap, list density, film
// grouping, Date stamps). "Use everywhere" beside the heading shows when the view has settings of
// its own; it makes them the default and drops every view's own (R-17).
import { CalendarArrowDown, Check, History, Shuffle } from 'lucide-react';
import { useId } from 'react';
import { DEFAULT_VIEW_KEY, ROLL_GROUPS } from '@/prefs/prefs';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Segmented, SegmentedItem, Switch } from '@/ui/kit/controls';
import { LayoutTiles } from './LayoutTiles';
import { previewSize, usePreviewSize } from './preview';
import {
  clampGap,
  clampSize,
  GAP,
  GAPPED,
  layoutPatch,
  LIST_DENSITIES,
  SIZE,
  SIZED,
  SORTS,
  type DisplayControls,
  type Layout,
  type ListDensity,
  type Sort,
} from './settings';
import { shuffleAgain } from './shuffle';
import { ValueSlider } from './ValueSlider';

const SORT_ICONS: Record<Sort, typeof History> = {
  newest: CalendarArrowDown,
  updated: History,
  random: Shuffle,
};

export function DisplayPanel({
  viewKey,
  controls,
  onShuffle = shuffleAgain,
  sorts = true,
  layouts,
  dates = true,
}: {
  viewKey: string | null;
  controls: DisplayControls;
  onShuffle?: () => void;
  /** The view has a Sort (Auctions keeps its priority order, WP-10.37). */
  sorts?: boolean;
  /** The layouts it offers; all when not given. */
  layouts?: readonly Layout[];
  /** The view has date stamps. */
  dates?: boolean;
}) {
  const { display, override, set, everywhere } = controls;
  const { prefs, setPrefs, notify } = useApp();
  const key = viewKey ?? DEFAULT_VIEW_KEY;
  const live = usePreviewSize(key);
  const ids = { sort: useId(), options: useId(), layout: useId() };
  const layout = display.layout;
  return (
    <div className="display-panel-body" data-display-panel="">
      <div className="display-panel-head">
        <span id={ids.layout}>{t('display.layout')}</span>
        {override && (
          <button
            type="button"
            className="display-everywhere press-in"
            onClick={() => {
              everywhere();
              notify(t('display.usedEverywhere'));
            }}
          >
            {t('display.useEverywhere')}
          </button>
        )}
      </div>
      <LayoutTiles
        value={layout}
        options={layouts}
        label={t('display.layout')}
        onChange={(next) => next !== layout && set(layoutPatch(display, next))}
      />
      <div className="display-panel-cols" data-cols={sorts ? undefined : 'one'}>
        {sorts && (
          <section aria-labelledby={ids.sort}>
            <h3 id={ids.sort} className="display-col-title">
              {t('display.sort')}
            </h3>
            <div role="radiogroup" aria-labelledby={ids.sort} className="display-sorts">
              {SORTS.map((sort) => {
                const Icon = SORT_ICONS[sort];
                const on = display.sort === sort;
                return (
                  <button
                    key={sort}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    data-sort={sort}
                    className="display-sort press-in"
                    onClick={() => (on && sort === 'random' ? onShuffle() : set({ sort }))}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">{t(`display.sortBy.${sort}`)}</span>
                    {on && <Check className="display-check size-4 shrink-0" aria-hidden />}
                  </button>
                );
              })}
              {display.sort === 'random' && (
                <button type="button" className="display-shuffle press-in" onClick={onShuffle}>
                  {t('display.shuffle')}
                </button>
              )}
            </div>
          </section>
        )}
        <section aria-labelledby={ids.options} className="display-options">
          <h3 id={ids.options} className="display-col-title">
            {t(`layout.${layout}`)}
          </h3>
          {SIZED.has(layout) && (
            <Field label={t('display.size')}>
              <ValueSlider
                label={t('display.size')}
                min={SIZE.min}
                max={SIZE.max}
                step={4}
                value={clampSize(live ?? display.size)}
                onChange={(v) => previewSize(key, v)}
                onCommit={(v) => {
                  set({ size: v });
                  previewSize(key, undefined);
                }}
              />
            </Field>
          )}
          {GAPPED.has(layout) && (
            <Field label={t('display.gap')}>
              <ValueSlider
                label={t('display.gap')}
                min={GAP.min}
                max={GAP.max}
                value={clampGap(display.gap)}
                onChange={(v) => set({ gap: v })}
                onCommit={(v) => set({ gap: v })}
              />
            </Field>
          )}
          {SIZED.has(layout) && (
            <Toggle
              label={t('display.names')}
              checked={display.names}
              onChange={(names) => set({ names })}
            />
          )}
          {layout === 'list' && (
            <Field label={t('display.density')}>
              <Segmented
                type="single"
                value={display.list}
                onValueChange={(v) => v && set({ list: v as ListDensity })}
                aria-label={t('display.density')}
              >
                {LIST_DENSITIES.map((d) => (
                  <SegmentedItem key={d} value={d} className="press-in px-3">
                    {t(`list.${d}`)}
                  </SegmentedItem>
                ))}
              </Segmented>
            </Field>
          )}
          {layout === 'film' && (
            <Field label={t('display.groupBy')}>
              <Segmented
                type="single"
                value={prefs.rollGroup}
                onValueChange={(v) =>
                  v && setPrefs((p) => ({ ...p, rollGroup: v as (typeof ROLL_GROUPS)[number] }))
                }
                aria-label={t('display.groupBy')}
              >
                <SegmentedItem value="collection" className="press-in px-3">
                  {t('film.byCollection')}
                </SegmentedItem>
                <SegmentedItem value="month" className="press-in px-3">
                  {t('film.byMonth')}
                </SegmentedItem>
              </Segmented>
            </Field>
          )}
          {dates && layout !== 'film' && (
            <Toggle
              label={t('display.dates')}
              checked={display.dates}
              onChange={(dates) => set({ dates })}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="display-field">
      <span className="display-field-label">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange(on: boolean): void;
}) {
  const id = useId();
  return (
    <div className="display-field">
      <label htmlFor={id} className="display-field-label flex-1">
        {label}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

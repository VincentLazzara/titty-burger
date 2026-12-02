// The Display settings of a library view (WP-10.23, R-13 to R-17): its layout, card size, gap,
// names, sort, list density and date stamps, kept per view with a default. The synced
// preferences hold them (prefs/prefs.ts, contract C8 of WP-10.28); this file adds the panel's
// ranges, each layout's own gap, and one hook for a view's settings and their setters.
import { useCallback } from 'react';
import {
  DEFAULT_DISPLAY,
  DEFAULT_VIEW_KEY,
  displayFor,
  LAYOUTS,
  LIST_DENSITIES,
  SORTS,
  type DisplaySettings,
  type Layout,
  type Sort,
} from '@/prefs/prefs';
import { useApp } from '@/ui/app/context';

export { DEFAULT_DISPLAY, displayFor, LAYOUTS, LIST_DENSITIES, SORTS };
export type { DisplaySettings, Layout, Sort };
export type ListDensity = DisplaySettings['list'];

/** Card size limits of the panel, pinch and keys (R-16), and the gap slider's (R-15). */
export const SIZE = { min: 140, max: 560 } as const;
export const GAP = { min: 8, max: 40 } as const;
/** The card widths of the five older density steps, which convert to a size (R-16). */
export const DENSITY_SIZES = [180, 240, 300, 400, 520] as const;
/** Each layout's own gap (R-15): a layout switch takes it unless the gap was changed by hand. */
export const LAYOUT_GAPS: Record<Layout, number> = {
  grid: 20,
  masonry: 22,
  justified: 10,
  list: 22,
  film: 22,
};
/** Auctions' layouts (WP-10.37): the library's, without Film; List is the lots table. */
export const AUCTION_LAYOUTS: readonly Layout[] = ['grid', 'masonry', 'justified', 'list'];
/** Layouts with a size and a pinch (Grid, Masonry, Justified; not List or Film). */
export const SIZED: ReadonlySet<Layout> = new Set(['grid', 'masonry', 'justified']);
/** Layouts with a Gap slider. */
export const GAPPED: ReadonlySet<Layout> = new Set(['masonry', 'justified']);
/** One pinch notch, or one press of + or −, changes the size by this factor. */
export const SIZE_STEP = 1.08;

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const clampInt = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

export function clampSize(v: number): number {
  return clampInt(Number.isFinite(v) ? v : DEFAULT_DISPLAY.size, SIZE.min, SIZE.max);
}

export function clampGap(v: number): number {
  return clampInt(Number.isFinite(v) ? v : DEFAULT_DISPLAY.gap, GAP.min, GAP.max);
}

/**
 * Settings as a view shows them: stored values over `base`, sizes and gaps within the panel's
 * ranges. A `timeline` reads as Masonry (R-13) and an older density step as its size (R-16).
 */
export function normalizeDisplay(
  raw: unknown,
  base: DisplaySettings = DEFAULT_DISPLAY,
): DisplaySettings {
  const out = { ...base };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (r.layout === 'timeline') out.layout = 'masonry';
  else if (oneOf(LAYOUTS, r.layout)) out.layout = r.layout;
  if (typeof r.size === 'number' && Number.isFinite(r.size)) out.size = clampSize(r.size);
  else if (Number.isInteger(r.density) && DENSITY_SIZES[r.density as number])
    out.size = DENSITY_SIZES[r.density as number];
  if (typeof r.gap === 'number' && Number.isFinite(r.gap)) out.gap = clampGap(r.gap);
  if (typeof r.names === 'boolean') out.names = r.names;
  if (oneOf(SORTS, r.sort)) out.sort = r.sort;
  if (oneOf(LIST_DENSITIES, r.list)) out.list = r.list;
  if (typeof r.dates === 'boolean') out.dates = r.dates;
  return out;
}

/** The patch a layout switch makes: the new layout, and its own gap unless the gap was changed. */
export function layoutPatch(current: DisplaySettings, layout: Layout): Partial<DisplaySettings> {
  return current.gap === LAYOUT_GAPS[current.layout]
    ? { layout, gap: LAYOUT_GAPS[layout] }
    : { layout };
}

export interface DisplayControls {
  display: DisplaySettings;
  /** The view keeps settings of its own ("Use everywhere" shows then). */
  override: boolean;
  /** Changes the view's own settings (a view without any starts from the default). */
  set(patch: Partial<DisplaySettings>): void;
  /** Copies the view's settings to the default and drops every view's own (R-17). */
  everywhere(): void;
}

export function useDisplay(viewKey: string | null): DisplayControls {
  const app = useApp();
  const key = viewKey ?? DEFAULT_VIEW_KEY;
  const display = normalizeDisplay(displayFor(app.prefs, viewKey));
  const override = key !== DEFAULT_VIEW_KEY && Boolean(app.prefs.display?.[key]);
  const { setDisplay } = app;
  const set = useCallback(
    (patch: Partial<DisplaySettings>) => setDisplay(key, patch),
    [setDisplay, key],
  );
  const everywhere = useCallback(() => app.useEverywhere(key), [app, key]);
  return { display, override, set, everywhere };
}

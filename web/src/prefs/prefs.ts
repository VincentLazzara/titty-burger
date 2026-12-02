// Personalization (WP-10.7, WP-10.28): how the library looks. The whole record is kept per
// account in this browser's WebLocalDB; the keys of SYNCED_KEYS (prefs/synced.ts) also follow the
// user to other browsers through user_settings.web_prefs (R-52). A missing or broken record falls
// back to the defaults. Export and import move it to another browser as JSON.
import type { SavedSearch } from './db';

/** The views of WP-10.7, kept for older preference files and the `view.*` messages (07 §8.8). */
export const VIEWS = ['masonry', 'list', 'film', 'timeline'] as const;
export type View = (typeof VIEWS)[number];
export const THEMES = ['system', 'light', 'dark'] as const;
export const PRESETS = ['lighttable', 'paper', 'darkroom', 'studio'] as const;
export const FONTS = ['grotesk', 'humanist', 'serif'] as const;
export const CARD_STYLES = ['rounded', 'flat', 'polaroid'] as const;
export const TIMELINE_UNITS = ['day', 'week', 'month'] as const;
export const ROLL_GROUPS = ['collection', 'month'] as const;
/** Home's default set (R-03): the items in no collection, or everything. */
export const HOME_SETS = ['unsorted', 'all'] as const;
/** All collections as piles of prints or as a stack of folders (WP-10.62); this browser only. */
export const COLLECTIONS_LOOKS = ['piles', 'folders'] as const;

// -- Display settings (R-11 to R-17, 07 §4.4, contract C8) --------------------------------------

export const LAYOUTS = ['grid', 'masonry', 'justified', 'list', 'film'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const SORTS = ['newest', 'updated', 'random'] as const;
export type Sort = (typeof SORTS)[number];
export const LIST_DENSITIES = ['compact', 'comfortable'] as const;

/** How one view lays out its items: the Display panel's knobs. */
export interface DisplaySettings {
  layout: Layout;
  /** Card width (or row height for Justified), in px. */
  size: number;
  /** Space between cards, in px. */
  gap: number;
  names: boolean;
  sort: Sort;
  list: (typeof LIST_DENSITIES)[number];
  dates: boolean;
}

export const DEFAULT_DISPLAY: DisplaySettings = {
  layout: 'masonry',
  size: 260,
  gap: 22,
  names: true,
  sort: 'newest',
  list: 'comfortable',
  dates: true,
};

export const DISPLAY_SIZE = { min: 120, max: 640 } as const;
export const DISPLAY_GAP = { min: 0, max: 64 } as const;
/** The key of the settings every view without its own uses. */
export const DEFAULT_VIEW_KEY = 'default';
/** View keys are short (`home`, `type:images`, `tag:<name>`); longer ones are not stored. */
export const MAX_VIEW_KEY_LENGTH = 120;
/** At most this many views keep their own settings, so the synced map stays under 16 KiB. */
export const MAX_DISPLAY_KEYS = 48;

/** Card widths of the five density steps, in px (Mac Phase 9: 180–520). */
export const DENSITY_WIDTHS = [180, 240, 300, 400, 520] as const;

/** Accent swatches offered in settings; any `#rrggbb` is accepted on import. */
export const ACCENTS = [
  '#2f5bd3',
  '#0f766e',
  '#7c3aed',
  '#be185d',
  '#b45309',
  '#15803d',
  '#475569',
] as const;

export interface CollectionStyle {
  cover?: string | null;
  view?: View | null;
  accent?: string | null;
  roll?: string | null;
  density?: number | null;
}

export interface Prefs {
  theme: (typeof THEMES)[number];
  preset: (typeof PRESETS)[number];
  accent: string | null;
  font: (typeof FONTS)[number];
  cards: (typeof CARD_STYLES)[number];
  density: number;
  view: View;
  timelineUnit: (typeof TIMELINE_UNITS)[number];
  rollGroup: (typeof ROLL_GROUPS)[number];
  keepOffline: boolean;
  cacheCapMb: number;
  collections: Record<string, CollectionStyle>;
  /** Display settings by view key: `default`, `home`, `type:images`, … (C8). */
  display: Record<string, DisplaySettings>;
  homeSet: (typeof HOME_SETS)[number];
  collectionsLook: (typeof COLLECTIONS_LOOKS)[number];
  /** "Make Bench project": move the item to Trash after (WP-10.69); this browser only. */
  benchTrashAfter: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  preset: 'lighttable',
  accent: null,
  font: 'grotesk',
  cards: 'rounded',
  density: 2,
  view: 'masonry',
  timelineUnit: 'week',
  rollGroup: 'collection',
  keepOffline: false,
  cacheCapMb: 500,
  collections: {},
  display: {},
  homeSet: 'unsorted',
  collectionsLook: 'piles',
  benchTrashAfter: false,
};

const HEX = /^#[0-9a-f]{6}$/i;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const intIn = (v: unknown, lo: number, hi: number) =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

function collectionStyle(raw: unknown): CollectionStyle | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: CollectionStyle = {};
  if (typeof r.cover === 'string') out.cover = r.cover;
  if (oneOf(VIEWS, r.view)) out.view = r.view;
  if (typeof r.accent === 'string' && HEX.test(r.accent)) out.accent = r.accent.toLowerCase();
  if (typeof r.roll === 'string') out.roll = r.roll.slice(0, 60);
  if (intIn(r.density, 0, DENSITY_WIDTHS.length - 1)) out.density = r.density as number;
  return out;
}

const num = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : null;

/** One view's settings over the defaults; null when `raw` is not an object. */
export function normalizeDisplay(raw: unknown): DisplaySettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const d: DisplaySettings = { ...DEFAULT_DISPLAY };
  if (oneOf(LAYOUTS, r.layout)) d.layout = r.layout;
  d.size = num(r.size, DISPLAY_SIZE.min, DISPLAY_SIZE.max) ?? d.size;
  d.gap = num(r.gap, DISPLAY_GAP.min, DISPLAY_GAP.max) ?? d.gap;
  if (typeof r.names === 'boolean') d.names = r.names;
  if (oneOf(SORTS, r.sort)) d.sort = r.sort;
  if (oneOf(LIST_DENSITIES, r.list)) d.list = r.list;
  if (typeof r.dates === 'boolean') d.dates = r.dates;
  return d;
}

export const validViewKey = (key: string) => key.length > 0 && key.length <= MAX_VIEW_KEY_LENGTH;

/**
 * The Display settings of a record written before WP-10.28 (no `display`): a view or a card size
 * the user chose becomes the `default` settings, once. Timeline is retired (R-13) and becomes
 * Masonry with date stamps; the five density steps become their card widths. A record that kept
 * the old defaults gets the new ones.
 */
function legacyDisplay(r: Record<string, unknown>): Record<string, DisplaySettings> {
  const view = oneOf(VIEWS, r.view) ? r.view : DEFAULT_PREFS.view;
  const density = intIn(r.density, 0, DENSITY_WIDTHS.length - 1)
    ? (r.density as number)
    : DEFAULT_PREFS.density;
  if (view === DEFAULT_PREFS.view && density === DEFAULT_PREFS.density) return {};
  return {
    [DEFAULT_VIEW_KEY]: {
      ...DEFAULT_DISPLAY,
      layout: view === 'timeline' ? 'masonry' : view,
      size: DENSITY_WIDTHS[density],
    },
  };
}

/** Stored or imported values over the defaults; unknown or bad values are dropped. */
export function normalizePrefs(raw: unknown): Prefs {
  const p: Prefs = { ...DEFAULT_PREFS, collections: {}, display: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return p;
  const r = raw as Record<string, unknown>;
  if (oneOf(THEMES, r.theme)) p.theme = r.theme;
  if (oneOf(PRESETS, r.preset)) p.preset = r.preset;
  if (r.accent === null || (typeof r.accent === 'string' && HEX.test(r.accent))) {
    p.accent = r.accent === null ? null : (r.accent as string).toLowerCase();
  }
  if (oneOf(FONTS, r.font)) p.font = r.font;
  if (oneOf(CARD_STYLES, r.cards)) p.cards = r.cards;
  if (intIn(r.density, 0, DENSITY_WIDTHS.length - 1)) p.density = r.density as number;
  if (oneOf(VIEWS, r.view)) p.view = r.view;
  if (oneOf(TIMELINE_UNITS, r.timelineUnit)) p.timelineUnit = r.timelineUnit;
  if (oneOf(ROLL_GROUPS, r.rollGroup)) p.rollGroup = r.rollGroup;
  if (typeof r.keepOffline === 'boolean') p.keepOffline = r.keepOffline;
  if (intIn(r.cacheCapMb, 64, 8192)) p.cacheCapMb = r.cacheCapMb as number;
  if (r.collections && typeof r.collections === 'object' && !Array.isArray(r.collections)) {
    for (const [id, style] of Object.entries(r.collections)) {
      const s = collectionStyle(style);
      if (s && Object.keys(s).length) p.collections[id] = s;
    }
  }
  if (oneOf(HOME_SETS, r.homeSet)) p.homeSet = r.homeSet;
  if (oneOf(COLLECTIONS_LOOKS, r.collectionsLook)) p.collectionsLook = r.collectionsLook;
  if (typeof r.benchTrashAfter === 'boolean') p.benchTrashAfter = r.benchTrashAfter;
  if (!('display' in r)) p.display = legacyDisplay(r);
  else if (r.display && typeof r.display === 'object' && !Array.isArray(r.display)) {
    for (const [key, value] of Object.entries(r.display)) {
      if (Object.keys(p.display).length >= MAX_DISPLAY_KEYS) break;
      const d = validViewKey(key) ? normalizeDisplay(value) : null;
      if (d) p.display[key] = d;
    }
  }
  return p;
}

/**
 * Where a view starts before any default is set (WP-10.37: Auctions shows its lots as big cards,
 * "i can barely see items").
 */
export const VIEW_DEFAULTS: Readonly<Record<string, Partial<DisplaySettings>>> = {
  auctions: { layout: 'grid', size: 300, gap: 20 },
};

/** What a view shows without settings of its own: the `default` ones, else where it starts. */
function inherited(prefs: Prefs, viewKey: string | null): DisplaySettings {
  const start = viewKey != null ? VIEW_DEFAULTS[viewKey] : undefined;
  return (
    prefs.display[DEFAULT_VIEW_KEY] ?? (start ? { ...DEFAULT_DISPLAY, ...start } : DEFAULT_DISPLAY)
  );
}

/**
 * The settings a view shows: its own, else the `default` ones, else where the view starts
 * (VIEW_DEFAULTS), else DEFAULT_DISPLAY (C8).
 */
export function displayFor(prefs: Prefs, viewKey: string | null): DisplaySettings {
  return (viewKey != null ? prefs.display[viewKey] : undefined) ?? inherited(prefs, viewKey);
}

/** `setDisplay`: the view's settings with `patch` applied; the view gets its own entry. */
export function withDisplay(prefs: Prefs, viewKey: string, patch: Partial<DisplaySettings>): Prefs {
  if (!validViewKey(viewKey)) return prefs;
  const next = normalizeDisplay({ ...displayFor(prefs, viewKey), ...patch })!;
  // A view whose settings come back to the default ones no longer keeps its own (R-17).
  if (viewKey !== DEFAULT_VIEW_KEY && sameDisplay(next, inherited(prefs, viewKey))) {
    if (!(viewKey in prefs.display)) return prefs;
    const display = { ...prefs.display };
    delete display[viewKey];
    return { ...prefs, display };
  }
  return { ...prefs, display: { ...prefs.display, [viewKey]: next } };
}

function sameDisplay(a: DisplaySettings, b: DisplaySettings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DisplaySettings>;
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

/** `useEverywhere`: the view's settings become the default and no view keeps its own. */
export function displayEverywhere(prefs: Prefs, viewKey: string): Prefs {
  return { ...prefs, display: { [DEFAULT_VIEW_KEY]: displayFor(prefs, viewKey) } };
}

export const EXPORT_FORMAT = 'saver-web-preferences';

export interface PrefsExport {
  format: typeof EXPORT_FORMAT;
  version: 1;
  exported_at: string;
  prefs: Prefs;
  saved_searches: SavedSearch[];
}

export function exportPrefs(prefs: Prefs, searches: SavedSearch[], now = Date.now()): string {
  const doc: PrefsExport = {
    format: EXPORT_FORMAT,
    version: 1,
    exported_at: new Date(now).toISOString(),
    prefs,
    saved_searches: searches,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export class ImportError extends Error {
  override name = 'ImportError';
}

/** A preferences file as values to store. Throws ImportError for anything that is not one. */
export function parseImport(text: string): { prefs: Prefs; searches: SavedSearch[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new ImportError('not_json');
  }
  if (!doc || typeof doc !== 'object') throw new ImportError('not_preferences');
  const d = doc as Record<string, unknown>;
  if (d.format !== EXPORT_FORMAT || d.version !== 1) throw new ImportError('not_preferences');
  const searches: SavedSearch[] = [];
  if (Array.isArray(d.saved_searches)) {
    for (const s of d.saved_searches) {
      const r = s as Record<string, unknown>;
      if (
        typeof r?.id === 'string' &&
        typeof r.name === 'string' &&
        Array.isArray(r.chips) &&
        r.chips.every((c) => typeof c === 'string')
      ) {
        searches.push({
          id: r.id,
          name: r.name.slice(0, 80),
          chips: r.chips as string[],
          createdAt: Number(r.createdAt) || 0,
        });
      }
    }
  }
  return { prefs: normalizePrefs(d.prefs), searches };
}

/** The effective style of a collection's view: its own values over the library's. */
export function viewFor(
  prefs: Prefs,
  collectionId: string | null,
): { view: View; density: number; accent: string | null } {
  const s = collectionId ? prefs.collections[collectionId] : undefined;
  return {
    view: s?.view ?? prefs.view,
    density: s?.density ?? prefs.density,
    accent: s?.accent ?? null,
  };
}

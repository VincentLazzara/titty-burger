// Applies Prefs to the page (WP-10.7): light or dark (or the system's), a preset palette, the
// accent, the font pairing and the card style, as attributes and variables on <html>.
import type { Prefs } from './prefs';

const FONT_STACKS: Record<Prefs['font'], string> = {
  grotesk: "'Instrument Sans Variable', system-ui, sans-serif",
  humanist: "'Atkinson Hyperlegible Next Variable', system-ui, sans-serif",
  serif: "'Newsreader Variable', Georgia, serif",
};

const DARK_PRESETS = new Set(['darkroom', 'studio']);

export function resolvedTheme(prefs: Prefs, systemDark: boolean): 'light' | 'dark' {
  if (DARK_PRESETS.has(prefs.preset)) return 'dark';
  if (prefs.theme === 'system') return systemDark ? 'dark' : 'light';
  return prefs.theme;
}

export function applyTheme(prefs: Prefs, root: HTMLElement = document.documentElement): void {
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  root.dataset.theme = resolvedTheme(prefs, systemDark);
  if (prefs.preset === 'lighttable') delete root.dataset.preset;
  else root.dataset.preset = prefs.preset;
  root.dataset.cards = prefs.cards;
  root.style.setProperty('--font-ui', FONT_STACKS[prefs.font]);
  if (prefs.accent) {
    root.style.setProperty('--accent', prefs.accent);
    root.style.setProperty('--accent-ink', inkOn(prefs.accent));
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-ink');
  }
  if (prefs.font !== 'grotesk') void loadFont(prefs.font);
  themeColor(root);
}

/**
 * The browser's and the installed app's title bar follow the library's background (R-53): both
 * theme-color metas of index.html take the resolved --bg of the theme and preset.
 */
export function themeColor(root: HTMLElement = document.documentElement): void {
  const doc = root.ownerDocument;
  const bg = doc.defaultView?.getComputedStyle(root).getPropertyValue('--bg').trim();
  if (!bg) return;
  for (const meta of doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = bg;
  }
}

/** Black or white text, whichever reads better on `hex`. */
export function inkOn(hex: string): string {
  const v = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? '#101318' : '#ffffff';
}

const loaded = new Set<string>();
async function loadFont(font: Prefs['font'] | 'rounded'): Promise<void> {
  if (loaded.has(font)) return;
  loaded.add(font);
  if (font === 'humanist') await import('@fontsource-variable/atkinson-hyperlegible-next');
  if (font === 'serif') await import('@fontsource-variable/newsreader');
  if (font === 'rounded') await import('@fontsource-variable/nunito');
}

/**
 * Loads a collection page's typeface when the library does not already have it (WP-10.15): the
 * Rounded font is Nunito, fetched the first time a page or the style gallery shows it.
 */
export function loadPageFont(font: string): void {
  if (font === 'rounded') void loadFont('rounded');
}

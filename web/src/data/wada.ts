// Sanzo Wada's color combinations (A Dictionary of Color Combinations, 1933; public domain) for
// the icon picker and the title style editor (the user, 2026-11-21: "Incorporate
// ~/Desktop/color to easily select nice color combo;s"). wada.json is written
// by tools/wada_export.py (the classic and seasonal combinations) and loaded lazily, as a chunk of
// its own, the first time a picker shows combos. The helpers are pure: they take the loaded data.
import { useEffect, useState } from 'react';
import { contrastRatio, luminance } from '@/core/page/style';

export interface WadaPalette {
  id: string;
  /** Indices into `colors`. */
  colors: number[];
  /** 1-12 for a seasonal combination. */
  month?: number;
}

export interface WadaData {
  source: string;
  generated: string;
  /** [hex, English name]. */
  colors: [string, string][];
  palettes: WadaPalette[];
}

/** A palette with its colors as hex, in the book's order. */
export interface WadaCombo {
  id: string;
  colors: string[];
  month?: number;
}

/** A tile's colors from one palette: `fg` reads on `bg` at 3:1 or more. */
export interface IconPair {
  bg: string;
  fg: string;
  /** The palette it came from. */
  palette: string;
}

/** Large text and icons: WCAG's 3:1. */
export const PAIR_CONTRAST = 3;

let pending: Promise<WadaData> | null = null;
let loaded: WadaData | null = null;

/** The dataset, imported once (a chunk of its own); a failed import is tried again next time. */
export function loadWada(): Promise<WadaData> {
  pending ??= import('./wada.json')
    .then((m) => {
      loaded = (m.default ?? m) as unknown as WadaData;
      return loaded;
    })
    .catch((e: unknown) => {
      pending = null;
      throw e;
    });
  return pending;
}

/** The dataset once loaded, else null (and it starts loading). */
export function useWada(): WadaData | null {
  const [data, setData] = useState<WadaData | null>(loaded);
  useEffect(() => {
    if (data) return;
    let live = true;
    // On a failed load the combos stay hidden; the next mount tries again.
    loadWada().then(
      (d) => live && setData(d),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [data]);
  return data;
}

/** Every palette (or the seasonal ones of one month) with its colors as hex. */
export function combos(data: WadaData): WadaCombo[] {
  return data.palettes.map((p) => {
    const out: WadaCombo = { id: p.id, colors: p.colors.map((i) => data.colors[i][0]) };
    if (p.month) out.month = p.month;
    return out;
  });
}

/** The seasonal combinations of `month` (1-12). */
export function seasonal(data: WadaData, month: number): WadaCombo[] {
  return combos(data).filter((c) => c.month === month);
}

/** The color names by hex, for a swatch's tooltip. */
export function colorName(data: WadaData, hex: string): string | null {
  const h = hex.toLowerCase();
  return data.colors.find(([c]) => c === h)?.[1] ?? null;
}

/**
 * Tile colors from the combinations: every two colors of a palette that read on each other at
 * 3:1, the lighter as the tile in a light scheme and the darker in a dark one, once each, in the
 * book's order.
 */
export function iconPairs(data: WadaData, scheme: 'light' | 'dark' = 'light'): IconPair[] {
  const seen = new Set<string>();
  const out: IconPair[] = [];
  for (const c of combos(data)) {
    for (let i = 0; i < c.colors.length; i++) {
      for (let j = i + 1; j < c.colors.length; j++) {
        const [a, b] = [c.colors[i], c.colors[j]];
        if (a === b || contrastRatio(a, b) < PAIR_CONTRAST) continue;
        const aLight = luminance(a) >= luminance(b);
        const [light, dark] = aLight ? [a, b] : [b, a];
        const [bg, fg] = scheme === 'light' ? [light, dark] : [dark, light];
        const key = `${bg}|${fg}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ bg, fg, palette: c.id });
      }
    }
  }
  return out;
}

/**
 * Title colors for a page ground: from each palette, its first two or three colors that read on
 * `ground` at 3:1 (large text), when it has two or more; once each. A solid title takes the first
 * stop, a gradient all of them.
 */
export function titleCombos(data: WadaData, ground: string, maxStops = 3): WadaCombo[] {
  const seen = new Set<string>();
  const out: WadaCombo[] = [];
  for (const c of combos(data)) {
    const stops = [...new Set(c.colors)]
      .filter((h) => contrastRatio(h, ground) >= PAIR_CONTRAST)
      .slice(0, Math.max(2, Math.min(3, maxStops)));
    if (stops.length < 2) continue;
    const key = stops.join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: c.id, colors: stops });
  }
  return out;
}

/** Whether every stop reads on `ground` at 3:1 (the title editor's warning chip). */
export function readsOn(stops: readonly string[], ground: string): boolean {
  return stops.length > 0 && stops.every((s) => contrastRatio(s, ground) >= PAIR_CONTRAST);
}

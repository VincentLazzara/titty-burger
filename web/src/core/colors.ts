// Color filter buckets from `items.dominant_color` (SaverCore `ColorBucket`, WP-2.7): twelve hues in
// 30° steps for saturated colors; low saturation maps to white, grey or black by lightness.
// Cases: tools/fixtures/library-scope-cases.json "colors".

export const HUES = [
  'red',
  'orange',
  'yellow',
  'chartreuse',
  'green',
  'spring',
  'cyan',
  'azure',
  'blue',
  'violet',
  'magenta',
  'rose',
] as const;

export type ColorBucket = (typeof HUES)[number] | 'white' | 'grey' | 'black';

export const COLOR_BUCKETS: readonly ColorBucket[] = [...HUES, 'white', 'grey', 'black'];

/** The bucket of a `#rrggbb` value, or null when the value is not one. */
export function colorBucket(hex: string | null | undefined): ColorBucket | null {
  if (!hex || hex.length !== 7 || !hex.startsWith('#') || !/^[0-9a-fA-F]{6}$/.test(hex.slice(1))) {
    return null;
  }
  const value = parseInt(hex.slice(1), 16);
  const r = ((value >> 16) & 0xff) / 255;
  const g = ((value >> 8) & 0xff) / 255;
  const b = (value & 0xff) / 255;
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const chroma = high - low;
  const lightness = (high + low) / 2;
  const saturation = chroma === 0 ? 0 : chroma / (1 - Math.abs(2 * lightness - 1));
  if (lightness <= 0.1) return 'black';
  if (lightness >= 0.94) return 'white';
  if (saturation < 0.15 || chroma < 0.08) {
    return lightness < 0.25 ? 'black' : lightness > 0.85 ? 'white' : 'grey';
  }
  let hue: number;
  if (high === r) hue = 60 * (((g - b) / chroma) % 6);
  else if (high === g) hue = 60 * ((b - r) / chroma + 2);
  else hue = 60 * ((r - g) / chroma + 4);
  if (hue < 0) hue += 360;
  return HUES[Math.floor((hue + 15) / 30) % 12];
}

/** A representative `#rrggbb` for the bucket's swatch. */
export function swatch(bucket: ColorBucket): string {
  if (bucket === 'white') return '#f4f4f4';
  if (bucket === 'grey') return '#8e8e8e';
  if (bucket === 'black') return '#1c1c1c';
  return hslHex(HUES.indexOf(bucket) * 30, 0.75, 0.5);
}

/**
 * The muted swatch the search filters show for a bucket (audit #25): the bucket's hue at low
 * saturation, so a row of them sits with the app's palette; each is drawn with a 1 px ring, so
 * black shows on a dark popover and white on a light one. `swatch` stays the SaverCore value.
 */
export function filterSwatch(bucket: ColorBucket): string {
  if (bucket === 'white') return '#f1efea';
  if (bucket === 'grey') return '#9a9893';
  if (bucket === 'black') return '#2a2a2c';
  return hslHex(HUES.indexOf(bucket) * 30, 0.42, 0.6);
}

function hslHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - chroma / 2;
  const sector = Math.floor(hue / 60) % 6;
  const [r, g, b] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x],
  ][sector];
  const byte = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

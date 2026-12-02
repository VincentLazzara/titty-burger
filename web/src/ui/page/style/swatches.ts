// The color swatches of the Style panel's pickers (WP-10.15, ADR-0013 §3): quiet papers and inks
// for the document, deep and pale grounds for the backdrop, saturated marks for the accent, and
// gradient directions. Hand-picked so that any document swatch with the suggested text reads.

export const BACKDROP_COLORS = [
  '#f4efe6',
  '#ebe6dc',
  '#e9eef5',
  '#dfe9e3',
  '#f6e3df',
  '#ece6f6',
  '#fff1c9',
  '#cde4ea',
  '#2b2f36',
  '#1b2a49',
  '#3a1f2b',
  '#13261f',
  '#3d2a1c',
  '#0d0d0f',
] as const;

export const DOC_COLORS = [
  '#ffffff',
  '#fbf8f1',
  '#f6f1e7',
  '#f3f6fb',
  '#f2f8f3',
  '#fdf2f4',
  '#f6f2fc',
  '#fff8e6',
  '#16181c',
  '#11141b',
  '#1b1930',
  '#0f1c17',
  '#1f1512',
  '#0e1a22',
] as const;

export const TEXT_COLORS = [
  '#17191c',
  '#2a2620',
  '#1d2a5a',
  '#3b1d2c',
  '#12343b',
  '#1d3323',
  '#4a3a1c',
  '#ffffff',
  '#ece9ff',
  '#f0e7e4',
  '#e2f3ee',
  '#fff4d6',
] as const;

export const ACCENT_COLORS = [
  '#ec5b2a',
  '#e0464e',
  '#d9761a',
  '#b8860b',
  '#2f855a',
  '#0b6a63',
  '#1f7ab8',
  '#2f55c4',
  '#6d4ad3',
  '#b03063',
  '#5f6331',
  '#3c4048',
] as const;

/** Gradient directions: CSS degrees, with the arrow the picker shows. */
export const GRADIENT_ANGLES = [
  { angle: 0, arrow: '↑' },
  { angle: 45, arrow: '↗' },
  { angle: 90, arrow: '→' },
  { angle: 135, arrow: '↘' },
  { angle: 180, arrow: '↓' },
  { angle: 225, arrow: '↙' },
  { angle: 270, arrow: '←' },
  { angle: 315, arrow: '↖' },
] as const;

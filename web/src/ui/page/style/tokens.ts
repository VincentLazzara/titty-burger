// The library's own colors as the browser has them now (WP-10.15): the Style panel checks text
// contrast against them when the page keeps the library's document or text color.
const HEX = /^#[0-9a-f]{6}$/i;

export function tokenColor(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return HEX.test(v) ? v.toLowerCase() : fallback;
}

/** The text color a document of its own colors shows when the page sets none (styles.css). */
export const AUTO_INK = { light: '#17191c', dark: '#ecebe8' } as const;

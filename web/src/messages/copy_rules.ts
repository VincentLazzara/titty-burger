// The copy rules (WP-10.79; the user, 2026-12-01: "Utilize less text, more tooltips on hover, with
// 1 sentence max. Ideally a few words."). vitest:copy_length holds the catalog to them, and Tip
// warns in dev for a label over TIP_WORDS.

/** A tooltip: "ideally a few words", with no full stop. */
export const TIP_WORDS = 4;
/** A toast: one short line, verb first ("Moved to Trash", "Saved to {name}"). */
export const TOAST_WORDS = 8;
/** Any other line: a helper, an empty state, a dialog body, a placeholder, a label. */
export const LINE_WORDS = 10;

/** Words that carry a letter: numbers ("24 h") and {vars} are free. */
export function words(text: string): number {
  return text
    .replace(/\{\w+\}/g, ' ')
    .split(/[\s,;:·()]+/)
    .filter((w) => /\p{L}/u.test(w)).length;
}

/** Sentences, split after . ! ? or … followed by more text. */
export function sentences(text: string): number {
  return text
    .replace(/\{\w+\}/g, 'X')
    .trim()
    .split(/(?<=[.!?…])\s+(?=\S)/)
    .filter(Boolean).length;
}

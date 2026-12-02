// Markdown in a page's text blocks (WP-10.15, ADR-0013 §3: "Markdown shortcuts (#, -, 1., [],
// >)"; Craft's shortcuts). A marker typed at the very start of a block turns the block into its
// style: # Title, ## Subtitle, ### Heading, #### Strong, - * + • bullets, 1. numbers, [] and [x]
// to-dos, > a quote, ! a callout; three dashes, stars or underscores put a divider above it.
// Pasted text is read the same way (paste.ts). Inline marks typed (**bold**, *italic*,
// ~~strike~~, `code`, ==highlight==) are the marks' own input rules (extensions.ts).
import type { TextStyle } from '../inspector/inserts';

export type Shortcut = { kind: 'style'; style: TextStyle; checked?: boolean } | { kind: 'divider' };

const HEADINGS: Record<number, TextStyle> = {
  1: 'title',
  2: 'subtitle',
  3: 'heading',
  4: 'strong',
};
const DIVIDER = /^(?:-{3}|\*{3}|_{3})$/;

/** The style a marker stands for; `marker` is without its trailing space. */
function markerStyle(marker: string, callout: boolean): Shortcut | null {
  if (/^#{1,4}$/.test(marker)) return { kind: 'style', style: HEADINGS[marker.length] };
  if (/^[-*+•]$/.test(marker)) return { kind: 'style', style: 'bullet' };
  if (/^\d{1,3}[.)]$/.test(marker)) return { kind: 'style', style: 'number' };
  const todo = /^\[([ xX]?)\]$/.exec(marker);
  if (todo) return { kind: 'style', style: 'todo', checked: todo[1].toLowerCase() === 'x' };
  if (marker === '>') return { kind: 'style', style: 'quote' };
  if (marker === '!' && callout) return { kind: 'style', style: 'callout' };
  return null;
}

/**
 * What the text before the caret (the block's start up to and with the character just typed)
 * turns the block into, or null.
 */
export function shortcutFor(before: string): Shortcut | null {
  if (DIVIDER.test(before)) return { kind: 'divider' };
  if (/^\[ \] $/.test(before)) return { kind: 'style', style: 'todo', checked: false };
  const m = /^(\S+) $/.exec(before);
  return m ? markerStyle(m[1], true) : null;
}

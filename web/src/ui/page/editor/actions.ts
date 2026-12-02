// What changing a text block's style writes (WP-10.15, ADR-0013 §3 `text`): body text has no
// `style` key, only a to-do keeps `checked`, and a callout gets its light bulb the first time.
// The slash menu, the Markdown shortcuts, the floating toolbar and the Format panel all use it.
// A list item's `indent` (E2, 2026-11-29: pasted notes keep their nesting) is how deep it nests;
// only list items show it, and a style that is not a list drops it.
import { MAX_TEXT_INDENT } from '@/core/page/model';
import type { TextStyle } from '../inspector/inserts';

/** The props patch that turns a block with `props` into `style`. */
export function stylePatch(
  style: TextStyle,
  props: Record<string, unknown>,
  checked?: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    style: style === 'body' ? null : style,
    checked: style === 'todo' ? (checked ?? props.checked === true) : null,
  };
  if (!LIST_STYLES.has(style) && props.indent != null) patch.indent = null;
  if (style === 'callout' && !(typeof props.emoji === 'string' && props.emoji)) patch.emoji = '💡';
  return patch;
}

/** List styles continue on Enter; an empty one leaves the list. */
export const LIST_STYLES: ReadonlySet<string> = new Set(['bullet', 'number', 'todo']);

/** Styles that an empty block's Enter turns back into body text. */
export const LEAVE_ON_EMPTY_ENTER: ReadonlySet<string> = new Set([
  'bullet',
  'number',
  'todo',
  'quote',
  'callout',
]);

/** The deepest a list item nests (0: not nested): the page model's limit, one constant. */
export const MAX_INDENT = MAX_TEXT_INDENT;

/** How deep a block nests: its `indent` for a list item, else 0. */
export function indentOf(props: Record<string, unknown>): number {
  if (!LIST_STYLES.has(props.style as string)) return 0;
  const n = Math.floor(Number(props.indent));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_INDENT, n)) : 0;
}

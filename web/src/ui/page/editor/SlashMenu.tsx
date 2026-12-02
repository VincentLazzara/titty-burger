// The "/" menu of a page's text block and of a notebook (WP-10.15, ADR-0013 §3 '"/" opens the
// insert menu'; a1-catalog, round 3). Typing "/" at the start of a block or after a space opens it
// at the caret; the letters after the "/" filter it (names first, then keywords such as "h1" or
// "checkbox"); the arrows, Return and Tab pick, Escape or a space after nothing matched close it.
// The editor keeps the focus and drives it. On a page it offers the one block catalog
// (../add/blockItems.ts, the "+" menu's list) and then the text colors; a notebook passes its own
// items. Rows are drawn by ../add/BlockOptions.tsx, an icon and one word as everywhere. A row with
// names ("Subcollection ›") lists them when picked: its word goes after the "/" (openNames), so the
// letters typed next filter the names and Backspace goes back.
import type { Editor } from '@tiptap/react';
import { motion, useReducedMotion } from 'motion/react';
import { useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/messages/t';
import {
  blockItems,
  filterBlocks,
  STYLE_SHORTCUTS,
  type BlockAction,
  type BlockItem,
  type Named,
  type OptionGroup,
} from '../add/blockItems';
import { BlockOptions, optionId } from '../add/BlockOptions';
import { pageTheme } from '../look';
import { TEXT_TONES } from './extensions';

export { optionId, STYLE_SHORTCUTS };
export type SlashGroup = OptionGroup;
export type SlashAction = BlockAction;

/**
 * A row of the menu. The notebook's (ui/notebook/blocks.ts) may carry a line it called a hint: a
 * style's Markdown, drawn as its key, or else a few words, drawn as its tip.
 */
export type SlashItem = BlockItem & { hint?: string };

const words = (key: string) => t(key).toLowerCase().split(/\s+/).filter(Boolean);

/** The text colors, after the blocks. */
function colorItems(): SlashItem[] {
  const keywords = words('page.slash.keywords.color');
  return [
    { id: 'default', hex: null },
    ...TEXT_TONES.map((tone) => ({ id: tone.id, hex: tone.hex as string | null })),
  ].map(({ id, hex }): SlashItem => ({
    id: `color-${id}`,
    group: 'color',
    label: t(`page.tone.${id}`),
    keywords,
    icon: null,
    tone: id,
    action: { type: 'color', hex },
  }));
}

/**
 * Everything "/" offers on a page, in order: the "+" menu's blocks, then the text colors. `subs`
 * are this collection's subcollections, `below` every collection under it (subs by default).
 */
export function slashItems(subs: readonly Named[], below?: readonly Named[]): SlashItem[] {
  return [...blockItems(subs, below), ...colorItems()];
}

/** The items that match the letters typed after "/", best first (all of them, for none). */
export const filterSlash = (items: readonly SlashItem[], query: string): SlashItem[] =>
  filterBlocks(items, query);

/**
 * Picking a row with names lists them: its word and a space go after the "/" at `slashAt`, in
 * place of what was typed, and the menu follows what is typed as it does any query.
 */
export function openNames(editor: Editor, slashAt: number, item: SlashItem) {
  const to = Math.max(slashAt + 1, editor.state.selection.from);
  editor
    .chain()
    .command(({ tr }) => {
      tr.insertText(`${item.label} `, slashAt + 1, to);
      return true;
    })
    .run();
}

/** A notebook row's hint as a key or a tip, as a page row has them. */
function drawn(item: SlashItem): SlashItem {
  if (item.hint === undefined || item.kbd !== undefined || item.tip !== undefined) return item;
  return item.action.type === 'style' ? { ...item, kbd: item.hint } : { ...item, tip: item.hint };
}

/** The caret, in viewport pixels. */
export interface CaretBox {
  left: number;
  top: number;
  bottom: number;
}

const WIDTH = 248;
const MAX_HEIGHT = 360;

export function SlashMenu({
  id = 'page-slash',
  items,
  query,
  active,
  anchor,
  onActive,
  onPick,
}: {
  /** The listbox's id, which the editor names in aria-controls. */
  id?: string;
  items: readonly SlashItem[];
  query: string;
  active: number;
  anchor: CaretBox;
  onActive(index: number): void;
  onPick(item: SlashItem): void;
}) {
  const reduce = useReducedMotion();
  const [above, setAbove] = useState(false);
  // The editor keeps the focus while the menu is open: its page gives the menu its colors.
  const [theme] = useState(() => pageTheme(document.activeElement));
  const rows = useMemo(() => items.map(drawn), [items]);
  // Nothing typed: under the group headings. Typed (a row's word too): one list.
  const grouped = !query.trim();

  // Opens under the caret, or over it when there is no room below.
  useLayoutEffect(() => {
    const room = window.innerHeight - anchor.bottom;
    setAbove(room < Math.min(MAX_HEIGHT, 220) + 16 && anchor.top > room);
  }, [anchor.bottom, anchor.top]);

  // On whole pixels, so its edges and text are not resampled at a caret's fractional place.
  const left = Math.round(Math.max(12, Math.min(anchor.left - 14, window.innerWidth - WIDTH - 12)));
  const position = above
    ? { left, bottom: Math.round(window.innerHeight - anchor.top + 8) }
    : { left, top: Math.round(anchor.bottom + 8) };

  const { style: themeVars, ...themeAttrs } = theme ?? { style: {} };
  return createPortal(
    <motion.div
      className="page-slash"
      {...themeAttrs}
      style={{ ...themeVars, ...position, width: WIDTH, maxHeight: MAX_HEIGHT }}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: above ? 6 : -6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 520, damping: 34, mass: 0.7 }}
      data-above={above ? '' : undefined}
      // The editor keeps the focus: the menu is driven from its keys.
      onMouseDown={(e) => e.preventDefault()}
    >
      <BlockOptions
        id={id}
        label={t('page.slash.label')}
        items={rows}
        grouped={grouped}
        active={active}
        onActive={onActive}
        onPick={(row) => onPick(items[rows.indexOf(row)] ?? row)}
        style={{ maxHeight: MAX_HEIGHT }}
      />
    </motion.div>,
    document.body,
  );
}

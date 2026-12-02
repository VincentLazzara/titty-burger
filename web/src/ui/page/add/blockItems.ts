// The one catalog of blocks a collection page adds (a1-catalog, round 3; the user, 2026-12-01: "If
// we select add block, we expect all elements to be opened... Notion opens up this context options
// when we click add"). The "+" menus and "/" read it, so their lists can't drift apart: four
// catalogs had grown behind nine ways in, each in its own order (theme 5 of
// docs/quality/2026-12-01-feedback.md). Each preset of ../inspector/inserts.ts appears once, with
// an icon and one word, in groups:
//   Basic     Text, Heading, Notebook, Row, Links, Divider, Whiteboard (the old rail's seven)
//   Text      Title, Subtitle, Strong, Caption, Quote, Callout
//   Lists     To-do, Bullets, Numbers
//   Rows      Two rows, Gallery, Bento, Film, Masonry, List, Pile
//   Dividers  Dots, Wave, Ornament, Space
//   More      Tab, Subcollection ›, Card ›
// "Subcollection ›" and "Card ›" open a second level of names and show only when there are names,
// so a card is never offered without its collection (A1c: "Collection card" carried none). Card
// waits for the page editor (CARDS). A word that could mean two things has a tip of a few words; a
// text style shows its Markdown key. "/" adds the text colors (editor/SlashMenu.tsx slashItems).
import { FolderOpen, SquareStack, type LucideIcon } from 'lucide-react';
import type { RowLayout } from '@/core/page/layouts';
import type { Separator } from '@/core/page/style';
import { t } from '@/messages/t';
import { insertPreset, type TextStyle } from '../inspector/inserts';

export type BlockGroup = 'basic' | 'text' | 'lists' | 'rows' | 'dividers' | 'more';
/** The groups a block list shows, with "/"'s colors and the notebook's quote (ui/notebook/blocks.ts). */
export type OptionGroup = BlockGroup | 'color' | 'decorations';

export type BlockAction =
  /** A text style: "/" turns its line into it, a menu adds a text block in it (insertOf). */
  | { type: 'style'; style: TextStyle }
  | { type: 'insert'; preset: string; props?: Record<string, unknown> }
  | { type: 'color'; hex: string | null }
  /** Lists the row's `children`: it adds nothing itself. */
  | { type: 'open' };

export interface BlockItem {
  id: string;
  group: OptionGroup;
  /** One word, or two short ones. */
  label: string;
  /** What it is, in a few words: shown on hover and read as the row's description. */
  tip?: string;
  /** Words it is found by, besides its label. */
  keywords: string[];
  /** The Markdown that does the same, shown muted. */
  kbd?: string;
  icon: LucideIcon | null;
  /** A color's tone, drawn as its swatch. */
  tone?: string;
  /** The preset it adds (inserts.ts), which the menus name in data-insert. */
  preset?: string;
  action: BlockAction;
  /** The names an 'open' row lists. */
  children?: BlockItem[];
  /** Filtered, what the row is when its group doesn't say: a name's row ("Subcollection"). */
  tag?: string;
}

/** A collection a row can name. */
export interface Named {
  id: string;
  name: string;
}

/** The Markdown shortcut of each style (editor/markdown.ts), shown beside it. */
export const STYLE_SHORTCUTS: Partial<Record<TextStyle, string>> = {
  title: '#',
  subtitle: '##',
  heading: '###',
  strong: '####',
  bullet: '-',
  number: '1.',
  todo: '[]',
  quote: '>',
  callout: '!',
};

/** A row of the catalog: its preset, the message keys of its words, its Markdown. */
interface Spec {
  preset: string;
  label: string;
  tip?: string;
  keywords: string;
  kbd?: string;
  style?: TextStyle;
}

const text = (style: TextStyle, label = `page.text.${style}`, tip?: string): Spec => ({
  preset: `text-${style}`,
  label,
  tip,
  keywords: `page.slash.keywords.${style}`,
  kbd: STYLE_SHORTCUTS[style],
  style,
});
/** A row of items; its tip is the layout's (page.layoutHint.<layout>.tip). */
const row = (
  layout: RowLayout,
  label = `page.layout.${layout}`,
  tip: string | undefined = `page.layoutHint.${layout}.tip`,
): Spec => ({
  preset: `row-${layout}`,
  label,
  tip,
  keywords: 'page.slash.keywords.row',
});
const divider = (style: Separator, label = `page.separator.${style}`, tip?: string): Spec => ({
  preset: `divider-${style}`,
  label,
  tip,
  keywords: 'page.slash.keywords.divider',
  kbd: style === 'line' ? '---' : undefined,
});

const CATALOG: readonly (readonly [BlockGroup, readonly Spec[]])[] = [
  [
    'basic',
    [
      text('body'),
      text('heading'),
      {
        preset: 'notebook',
        label: 'page.add.notebook',
        tip: 'page.add.notebook.tip',
        keywords: 'page.slash.keywords.notebook',
      },
      row('row', 'page.add.row'),
      {
        ...row('links', 'page.add.links'),
        keywords: 'page.slash.keywords.links',
      },
      divider('line', 'page.add.divider'),
      {
        preset: 'board',
        label: 'page.add.board',
        tip: 'page.add.board.tip',
        keywords: 'page.slash.keywords.board',
      },
    ],
  ],
  [
    'text',
    [
      text('title'),
      text('subtitle'),
      text('strong', undefined, 'page.add.strong.tip'),
      text('caption', undefined, 'page.add.caption.tip'),
      text('quote'),
      text('callout', undefined, 'page.add.callout.tip'),
    ],
  ],
  ['lists', [text('todo'), text('bullet', 'page.add.bullet'), text('number', 'page.add.number')]],
  [
    'rows',
    [
      row('rows2'),
      row('grid'),
      row('bento'),
      row('film', 'page.add.film', 'page.add.film.tip'),
      row('masonry'),
      row('list'),
      row('stack'),
    ],
  ],
  [
    'dividers',
    [
      divider('dots'),
      divider('wave'),
      divider('ornament'),
      divider('space', undefined, 'page.add.space.tip'),
    ],
  ],
];

/** The words of a phrase, as keywords. */
const words = (phrase: string) =>
  phrase
    .toLowerCase()
    .split(/[\s,;:·()’']+/)
    .filter(Boolean);
/** A tip's words worth finding a row by ("tiles", not "of"). */
const tipWords = (tip: string) => words(tip).filter((w) => w.length > 2);

function item(group: BlockGroup, spec: Spec): BlockItem {
  const preset = insertPreset(spec.preset);
  if (!preset) throw new Error(`no preset ${spec.preset}`);
  const tip = spec.tip ? t(spec.tip) : undefined;
  return {
    id: spec.preset,
    group,
    label: t(spec.label),
    tip,
    // A row is also found by its tip's words ("tiles" finds Gallery).
    keywords: [...words(t(spec.keywords)), ...(tip ? tipWords(tip) : [])],
    kbd: spec.kbd,
    icon: preset.icon,
    preset: spec.preset,
    action: spec.style
      ? { type: 'style', style: spec.style }
      : { type: 'insert', preset: spec.preset },
  };
}

/** A row that lists names, each adding `preset` with that collection in `props`. */
function names(
  id: 'link' | 'collection',
  list: readonly Named[],
  icon: LucideIcon,
  props: (c: Named) => Record<string, unknown>,
): BlockItem {
  const key = id === 'link' ? 'link' : 'card';
  const word = t(`page.add.${key}`);
  const tip = t(`page.add.${key}.tip`);
  return {
    id,
    group: 'more',
    label: word,
    tip,
    keywords: [...words(t(`page.slash.keywords.${key}`)), ...tipWords(tip)],
    icon: insertPreset(id)?.icon ?? icon,
    preset: id,
    action: { type: 'open' },
    children: list.map((c) => ({
      id: `${key}-${c.id}`,
      group: 'more',
      label: c.name || t('page.add.untitled'),
      keywords: [],
      icon,
      preset: id,
      action: { type: 'insert', preset: id, props: props(c) },
      tag: word,
    })),
  };
}

/**
 * Whether the menus offer "Card ›". Not yet: the page editor refuses a `collection` block
 * (core/page/editor.ts ADDABLE never took the kind when WP-10.31 added it), so a card pick ended in
 * "That can't go there". vitest:block_items checks this against the editor, and fails once the
 * editor takes the kind: then this turns true.
 */
export const CARDS = false;

/**
 * Every block a page can add, in the menus' order. `subs` are the page's subcollections (a link
 * opens one); `below` is every collection under the page (a card shows one), subs by default.
 */
export function blockItems(subs: readonly Named[], below: readonly Named[] = subs): BlockItem[] {
  const out = CATALOG.flatMap(([group, specs]) => specs.map((spec) => item(group, spec)));
  out.push(
    item('more', { preset: 'tab', label: 'page.add.tab', keywords: 'page.slash.keywords.tab' }),
  );
  if (subs.length) out.push(names('link', subs, FolderOpen, (c) => ({ collection: c.id })));
  const card = CARDS ? cardRow(below) : null;
  if (card) out.push(card);
  return out;
}

/** "Card ›": the card of each collection under the page (ADR-0018 §4), or null for none. */
export function cardRow(below: readonly Named[]): BlockItem | null {
  if (!below.length) return null;
  return names('collection', below, SquareStack, (c) => ({ size: 'm', collection_id: c.id }));
}

/** What a pick adds: a preset and the props over its own, or null for a color or a row of names. */
export function insertOf(
  item: BlockItem,
): { preset: string; props?: Record<string, unknown> } | null {
  const { action } = item;
  if (action.type === 'style') return { preset: `text-${action.style}` };
  if (action.type !== 'insert') return null;
  return action.props ? { preset: action.preset, props: action.props } : { preset: action.preset };
}

/** How well an item matches `q` (lower is better), or null when it does not. */
function rank(item: BlockItem, q: string): number | null {
  const label = item.label.toLowerCase();
  // "todo" finds "To-do".
  const squashed = label.replace(/[^\p{L}\p{N}\s]/gu, '');
  if (label.startsWith(q) || squashed.startsWith(q)) return 0;
  if (label.split(/[\s-]+/).some((w) => w.startsWith(q))) return 1;
  if (item.keywords.some((k) => k === q)) return 2;
  if (item.keywords.some((k) => k.startsWith(q))) return 3;
  if (label.includes(q)) return 4;
  return null;
}

function ranked(items: readonly BlockItem[], q: string): BlockItem[] {
  if (!q) return [...items];
  return items
    .map((item, i) => ({ item, i, r: rank(item, q) }))
    .filter((x): x is { item: BlockItem; i: number; r: number } => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}

/**
 * The items that match what is typed, best first (all of them, for nothing). A row's word and a
 * space list its names ("Subcollection caf" filters them); otherwise a name is found as any row
 * is, after the rows themselves.
 */
export function filterBlocks(items: readonly BlockItem[], query: string): BlockItem[] {
  const typed = query.toLowerCase().replace(/^\s+/, '');
  for (const item of items) {
    const head = `${item.label.toLowerCase()} `;
    if (item.children?.length && typed.startsWith(head))
      return ranked(item.children, typed.slice(head.length).trim());
  }
  const q = typed.trim();
  if (!q) return [...items];
  return ranked([...items, ...items.flatMap((i) => i.children ?? [])], q);
}

/**
 * The page's subcollections, and every collection below it (children first, then theirs, in
 * the sidebar's order). What it is handed may loop; a collection is named once.
 */
export function pageCollections(
  index: { children(id: string | null): readonly { id: string; name?: unknown }[] },
  collectionId: string,
): { subs: Named[]; below: Named[] } {
  const named = (c: { id: string; name?: unknown }): Named => ({
    id: c.id,
    name: String(c.name ?? ''),
  });
  const below: Named[] = [];
  const seen = new Set([collectionId]);
  const walk = (id: string) => {
    for (const c of index.children(id)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      below.push(named(c));
      walk(c.id);
    }
  };
  walk(collectionId);
  return { subs: index.children(collectionId).map(named), below };
}

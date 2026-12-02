// The blocks a page can add (WP-10.15, ADR-0013 §3; the user, 2026-11-07: "change their layout
// from 1 row, 2 rows, gallery, bento, film strip, etc."; Craft's Insert rail). Each preset is a
// block kind with its first props; a subcollection link takes its collection when it is picked. A
// notebook (2026-11-29) is a row of note pages (core/page/notebook.ts); its block makes its first
// page when it shows. The menus show them through one catalog, ../add/blockItems.ts (round 3).
import {
  Asterisk,
  BookOpen,
  CaseSensitive,
  Clapperboard,
  Columns3,
  Ellipsis,
  Film,
  FolderOpen,
  GalleryHorizontal,
  Heading1,
  Heading2,
  Heading3,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  LayoutList,
  LetterText,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  PanelTop,
  Pilcrow,
  Presentation,
  Quote,
  Rows2,
  Space,
  Spline,
  SquareStack,
  Type,
  type LucideIcon,
} from 'lucide-react';
import type { BlockKind } from '@/core/page/model';
import { NOTEBOOK_LAYOUT } from '@/core/page/notebook';
import type { RowLayout } from '@/core/page/layouts';
import type { Separator } from '@/core/page/style';

export type InsertGroup = 'rows' | 'text' | 'dividers' | 'more';
export const INSERT_GROUPS: readonly InsertGroup[] = ['rows', 'text', 'dividers', 'more'];

export interface InsertPreset {
  id: string;
  group: InsertGroup;
  kind: BlockKind;
  props: Record<string, unknown>;
  icon: LucideIcon;
  /** Message key of its name. */
  label: string;
  /** Message key of its line under the name, in the Insert panel. */
  hint?: string;
}

/** An empty one-paragraph text document (ProseMirror JSON of one block). */
export const EMPTY_DOC = { type: 'paragraph', content: [] } as const;

export const LAYOUT_ICONS: Record<RowLayout, LucideIcon> = {
  row: GalleryHorizontal,
  rows2: Rows2,
  grid: LayoutGrid,
  bento: LayoutDashboard,
  film: Film,
  masonry: Columns3,
  // Not List: that is the bulleted list's, and both show in one menu.
  list: LayoutList,
  stack: Layers,
  filmstrip: Clapperboard,
  links: Link2,
};

export const SEPARATOR_ICONS: Record<Separator, LucideIcon> = {
  line: Minus,
  dots: Ellipsis,
  wave: Spline,
  ornament: Asterisk,
  space: Space,
};

const row = (layout: RowLayout): InsertPreset => ({
  id: `row-${layout}`,
  group: 'rows',
  kind: 'row',
  props: { layout },
  icon: LAYOUT_ICONS[layout],
  // No line under the name: a layout's few words are a tip (page.layoutHint.<layout>.tip).
  label: `page.layout.${layout}`,
});

const TEXT_ICONS: Record<string, LucideIcon> = {
  title: Heading1,
  subtitle: Heading2,
  heading: Heading3,
  strong: CaseSensitive,
  body: Pilcrow,
  caption: LetterText,
  quote: Quote,
  callout: Lightbulb,
  todo: ListTodo,
  bullet: List,
  number: ListOrdered,
};

/** Text styles (ADR-0013 §3 `text.style`), in the order menus show them. */
export const TEXT_STYLES = [
  'title',
  'subtitle',
  'heading',
  'strong',
  'body',
  'caption',
  'quote',
  'callout',
  'todo',
  'bullet',
  'number',
] as const;
export type TextStyle = (typeof TEXT_STYLES)[number];

export const textIcon = (style: string): LucideIcon => TEXT_ICONS[style] ?? Type;

const text = (style: TextStyle): InsertPreset => ({
  id: `text-${style}`,
  group: 'text',
  kind: 'text',
  props: {
    style,
    doc: EMPTY_DOC,
    ...(style === 'todo' ? { checked: false } : {}),
    ...(style === 'callout' ? { emoji: '💡' } : {}),
  },
  icon: textIcon(style),
  label: `page.text.${style}`,
});

const divider = (style: Separator): InsertPreset => ({
  id: `divider-${style}`,
  group: 'dividers',
  kind: 'divider',
  props: { style },
  icon: SEPARATOR_ICONS[style],
  label: `page.separator.${style}`,
});

export const INSERT_PRESETS: readonly InsertPreset[] = [
  row('row'),
  row('rows2'),
  row('grid'),
  row('bento'),
  row('film'),
  row('masonry'),
  row('list'),
  row('stack'),
  // A list of links (icon, name and site on a line): the dock's "Links" tile, now in the catalog.
  row('links'),
  ...TEXT_STYLES.map(text),
  divider('line'),
  divider('dots'),
  divider('wave'),
  divider('ornament'),
  divider('space'),
  {
    id: 'notebook',
    group: 'more',
    kind: 'row',
    props: { layout: NOTEBOOK_LAYOUT },
    icon: BookOpen,
    label: 'page.insert.notebook',
    hint: 'page.insert.notebookHint',
  },
  {
    id: 'tab',
    group: 'more',
    kind: 'tab',
    props: { name: '' },
    icon: PanelTop,
    label: 'page.insert.tab',
    hint: 'page.insert.tabHint',
  },
  {
    id: 'link',
    group: 'more',
    kind: 'link',
    props: {},
    icon: FolderOpen,
    label: 'page.insert.link',
    hint: 'page.insert.linkHint',
  },
  {
    id: 'board',
    group: 'more',
    kind: 'board',
    props: { title: '', height: 480 },
    icon: Presentation,
    label: 'page.insert.board',
    hint: 'page.insert.boardHint',
  },
  {
    // A child collection's card (ADR-0018 §4); the Insert panel offers one per subcollection.
    id: 'collection',
    group: 'more',
    kind: 'collection',
    props: { size: 'm' },
    icon: SquareStack,
    label: 'page.insert.collection',
  },
];

const BY_ID = new Map(INSERT_PRESETS.map((p) => [p.id, p]));

export function insertPreset(id: string): InsertPreset | null {
  return BY_ID.get(id) ?? null;
}

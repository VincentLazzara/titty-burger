// What the notebook's slash menu and "Turn into" offer (WP-10.25, R-30): the page editor's text
// styles that Markdown holds, Title to Strong as headings 1 to 4, to-dos, bullets, numbers and
// quotes, then a code block, a divider, a picture and a sketch. No captions, callouts, colors, rows,
// boards or tabs: notes are Markdown.
import { Brush, Code2, ImagePlus, Minus } from 'lucide-react';
import type { Editor } from '@tiptap/react';
import { t } from '@/messages/t';
import { textIcon, type TextStyle } from '@/ui/page/inspector/inserts';
import { STYLE_SHORTCUTS, type SlashItem } from '@/ui/page/editor/SlashMenu';
import { toggleTaskList } from './extensions';

/** The text styles a note holds, in the menu's order. */
export const NOTEBOOK_STYLES: readonly TextStyle[] = [
  'title',
  'subtitle',
  'heading',
  'strong',
  'body',
  'todo',
  'bullet',
  'number',
  'quote',
];

export const NOTEBOOK_INSERTS = ['code', 'divider', 'image', 'sketch'] as const;
export type NotebookInsert = (typeof NOTEBOOK_INSERTS)[number];

const LEVEL: Partial<Record<TextStyle, number>> = { title: 1, subtitle: 2, heading: 3, strong: 4 };

const GROUP: Record<string, SlashItem['group']> = {
  title: 'text',
  subtitle: 'text',
  heading: 'text',
  strong: 'text',
  body: 'text',
  todo: 'lists',
  bullet: 'lists',
  number: 'lists',
  quote: 'decorations',
};

const INSERT_ICON = { code: Code2, divider: Minus, image: ImagePlus, sketch: Brush } as const;
const words = (key: string) =>
  t(key)
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && w !== key.toLowerCase());

/** Everything the notebook's slash menu offers, in order. */
export function notebookSlashItems(): SlashItem[] {
  const styles: SlashItem[] = NOTEBOOK_STYLES.map((style) => ({
    id: `style-${style}`,
    group: GROUP[style],
    label: t(`page.text.${style}`),
    hint: STYLE_SHORTCUTS[style],
    keywords: words(`page.slash.keywords.${style}`),
    icon: textIcon(style),
    action: { type: 'style', style },
  }));
  const inserts: SlashItem[] = NOTEBOOK_INSERTS.map((id) => ({
    id: `insert-${id}`,
    group: 'more',
    label: t(`notebook.insert.${id}`),
    hint: t(`notebook.insert.${id}Hint`),
    keywords: words(`notebook.insert.${id}Keywords`),
    icon: INSERT_ICON[id],
    action: { type: 'insert', preset: id },
  }));
  return [...styles, ...inserts];
}

/** The style of the line at the selection, as the toolbar and the menu name it. */
export function currentStyle(editor: Editor): TextStyle {
  const $from = editor.state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    switch (node.type.name) {
      case 'taskItem':
        return 'todo';
      case 'listItem':
        return $from.node(d - 1).type.name === 'orderedList' ? 'number' : 'bullet';
      case 'blockquote':
        return 'quote';
      case 'heading': {
        const level = Number(node.attrs.level);
        return level === 1
          ? 'title'
          : level === 2
            ? 'subtitle'
            : level === 3
              ? 'heading'
              : 'strong';
      }
    }
  }
  return 'body';
}

/** Turns the line at the selection into `style` (a line already in it stays). */
export function applyStyle(editor: Editor, style: TextStyle): boolean {
  const now = currentStyle(editor);
  if (now === style) return true;
  const chain = () => editor.chain().focus();
  const inList = now === 'todo' || now === 'bullet' || now === 'number';
  const level = LEVEL[style];
  if (level) return chain().clearNodes().setNode('heading', { level }).run();
  switch (style) {
    case 'body':
      return chain().clearNodes().run();
    case 'bullet':
      return inList
        ? chain().toggleBulletList().run()
        : chain().clearNodes().toggleBulletList().run();
    case 'number':
      return inList
        ? chain().toggleOrderedList().run()
        : chain().clearNodes().toggleOrderedList().run();
    case 'todo':
      if (!inList) editor.chain().focus().clearNodes().run();
      return toggleTaskList(editor);
    case 'quote':
      return chain().clearNodes().setBlockquote().run();
    default:
      return false;
  }
}

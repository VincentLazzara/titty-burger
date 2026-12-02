// The notebook's Tiptap setup (WP-10.25, R-29 to R-33, ADR-0017): one document over the whole note,
// limited to what Markdown holds. StarterKit gives paragraphs, headings, bullet and numbered lists,
// quotes, code blocks, dividers, bold, italic, strike, inline code, links (the page editor's link
// rules, LINK_OPTIONS) and its Markdown shortcuts ("# ", "- ", "1. ", "> ", "```", "---", **,
// _, ~~, `). Here: to-dos ("[] " or "[ ] "), list items that hold one paragraph and nested lists
// (one Markdown line each), pictures and sketches as blocks of their own at the top level, and the
// notebook's keys: the slash menu, ⌘K for a link, ⌘⇧↑ and ⌘⇧↓ to move a block, pasted or dropped
// pictures and pasted Markdown. No underline, colors or highlights: they have no Markdown (R-30).
import { Placeholder, Selection } from '@tiptap/extensions';
import { Fragment, type Node as PMNode, type Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import {
  Extension,
  mergeAttributes,
  Node,
  ReactNodeViewRenderer,
  wrappingInputRule,
  type AnyExtension,
  type Editor,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { t } from '@/messages/t';
import { LINK_OPTIONS } from '@/ui/page/editor/extensions';
import { NoteImageView, SketchView } from './media';
import { pasteText, pasteTooLarge, tablesAsText } from './paste';

/** What the notebook does for the keys and input its editor hands it. */
export interface NotebookHandlers {
  /** "/" typed at `pos`, where a block starts or after a space. */
  slash(pos: number): void;
  /** A key while the slash menu is open; true when the menu took it. */
  slashKey(key: string): boolean;
  /** ⌘K. */
  link(): boolean;
  /** Escape not taken by a menu. */
  escape(): boolean;
  /** Pictures pasted or dropped, at `pos` (null: at the selection). */
  files(files: File[], pos: number | null): void;
  /** A line for the toast (a paste too large to format). */
  notice(message: string): void;
}

export interface HandlersRef {
  current: NotebookHandlers | null;
}

/** The whole note: blocks, and pictures and sketches between them. */
const NotebookDoc = Node.create({ name: 'doc', topNode: true, content: '(block | media)+' });

/** A list item is one line of Markdown: a paragraph, then the lists nested under it. */
const ListItem = Node.create({
  name: 'listItem',
  content: 'paragraph list*',
  defining: true,
  parseHTML() {
    return [{ tag: 'li', priority: 40 }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['li', HTMLAttributes, 0];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
      Tab: () => this.editor.commands.sinkListItem(this.name),
      'Shift-Tab': () => this.editor.commands.liftListItem(this.name),
    };
  },
});

const TaskList = Node.create({
  name: 'taskList',
  group: 'block list',
  content: 'taskItem+',
  parseHTML() {
    return [{ tag: 'ul[data-type="taskList"]', priority: 51 }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['ul', mergeAttributes(HTMLAttributes, { 'data-type': 'taskList' }), 0];
  },
  addKeyboardShortcuts() {
    return { 'Mod-Shift-9': () => toggleTaskList(this.editor) };
  },
});

/** Turns the selected lines into to-dos, or to-dos back into text. */
export function toggleTaskList(editor: Editor): boolean {
  return editor.chain().focus().toggleList('taskList', 'taskItem').run();
}

/** A to-do: "- [ ] " in Markdown, a checkbox here. */
const TaskItem = Node.create({
  name: 'taskItem',
  content: 'paragraph list*',
  defining: true,
  addAttributes() {
    return {
      checked: {
        default: false,
        keepOnSplit: false,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-checked') === 'true',
        renderHTML: (attrs: Record<string, unknown>) => ({
          'data-checked': attrs.checked === true ? 'true' : 'false',
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'li[data-type="taskItem"]', priority: 51 }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['li', mergeAttributes(HTMLAttributes, { 'data-type': 'taskItem' }), 0];
  },
  addInputRules() {
    return [
      wrappingInputRule({
        find: /^\s*(\[([( |x])?\])\s$/,
        type: this.type,
        getAttributes: (match) => ({ checked: match[match.length - 1] === 'x' }),
      }),
    ];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
      Tab: () => this.editor.commands.sinkListItem(this.name),
      'Shift-Tab': () => this.editor.commands.liftListItem(this.name),
    };
  },
  addNodeView() {
    return ({ node: first, getPos, editor }) => {
      let node = first;
      const li = document.createElement('li');
      li.dataset.type = 'taskItem';
      const label = document.createElement('label');
      label.contentEditable = 'false';
      label.className = 'nb-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label', t('notebook.todo'));
      const content = document.createElement('div');
      const show = () => {
        li.dataset.checked = String(node.attrs.checked === true);
        box.checked = node.attrs.checked === true;
      };
      show();
      box.addEventListener('mousedown', (e) => e.preventDefault());
      box.addEventListener('change', () => {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (!editor.isEditable || typeof pos !== 'number') {
          show();
          return;
        }
        editor
          .chain()
          .focus(undefined, { scrollIntoView: false })
          .command(({ tr }) => {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: box.checked });
            return true;
          })
          .run();
      });
      label.append(box);
      li.append(label, content);
      return {
        dom: li,
        contentDOM: content,
        update: (next: PMNode) => {
          if (next.type !== node.type) return false;
          node = next;
          show();
          return true;
        },
      };
    };
  },
});

/** Events a picture's or sketch's own controls handle (the drawing pad, its buttons). */
const ownEvent = ({ event }: { event: Event }) =>
  event.target instanceof Element && event.target.closest('[data-nb-own]') !== null;

/** A picture of the note: `![Photo](saver-asset:<id>)`. */
export const NoteImage = Node.create({
  name: 'noteImage',
  group: 'media',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      asset: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-asset') },
      alt: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('alt') ?? '' },
    };
  },
  parseHTML() {
    return [{ tag: 'img[data-asset]' }];
  },
  renderHTML({ node }) {
    return ['img', { 'data-asset': node.attrs.asset, alt: node.attrs.alt }];
  },
  renderText({ node }) {
    return `![${node.attrs.alt}](saver-asset:${node.attrs.asset})`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(NoteImageView, {
      as: 'figure',
      className: 'nb-figure',
      stopEvent: ownEvent,
    });
  },
});

/** A sketch: its PNG and its strokes, `![Sketch](saver-asset:<png> "saver-sketch:<json>")`. */
export const Sketch = Node.create({
  name: 'sketch',
  group: 'media',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      png: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-png') },
      data: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-sketch') },
      alt: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('alt') ?? '' },
    };
  },
  parseHTML() {
    return [{ tag: 'img[data-sketch]' }];
  },
  renderHTML({ node }) {
    return [
      'img',
      { 'data-png': node.attrs.png, 'data-sketch': node.attrs.data, alt: node.attrs.alt },
    ];
  },
  renderText({ node }) {
    return node.attrs.png
      ? `![${node.attrs.alt}](saver-asset:${node.attrs.png} "saver-sketch:${node.attrs.data}")`
      : '';
  },
  addNodeView() {
    return ReactNodeViewRenderer(SketchView, {
      as: 'figure',
      className: 'nb-figure',
      stopEvent: ownEvent,
    });
  },
});

/** The top-level block at the selection: its position and node. */
export function topBlock(editor: Editor): { pos: number; node: PMNode } | null {
  const { selection, doc } = editor.state;
  const $from = selection.$from;
  const pos = $from.depth === 0 ? selection.from : $from.before(1);
  const node = doc.nodeAt(pos);
  return node ? { pos, node } : null;
}

/** Moves the top-level block at the selection up or down past its neighbour (⌘⇧↑, ⌘⇧↓). */
export function moveBlock(editor: Editor, dir: 'up' | 'down'): boolean {
  const { state } = editor;
  const { selection, doc } = state;
  const $from = selection.$from;
  const pos = $from.depth === 0 ? selection.from : $from.before(1);
  const node = doc.nodeAt(pos);
  if (!node) return false;
  const index = doc.resolve(pos).index(0);
  const other = dir === 'up' ? index - 1 : index + 1;
  if (other < 0 || other >= doc.childCount) return false;
  const neighbour = doc.child(other);
  const offset = selection.from - pos;
  const tr = state.tr;
  if (dir === 'up') {
    const start = pos - neighbour.nodeSize;
    tr.replaceWith(start, pos + node.nodeSize, Fragment.from([node, neighbour]));
    tr.setSelection(TextSelection.near(tr.doc.resolve(start + offset)));
  } else {
    tr.replaceWith(pos, pos + node.nodeSize + neighbour.nodeSize, Fragment.from([neighbour, node]));
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos + neighbour.nodeSize + offset)));
  }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

const imagesOf = (data: DataTransfer | null) =>
  [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));

// The handlers are read through a function: options are deep-merged, which would copy a ref.
const NotebookKeys = Extension.create<{ handlers: () => NotebookHandlers | null }>({
  name: 'notebookKeys',
  priority: 1000,
  addOptions() {
    return { handlers: () => null };
  },
  addKeyboardShortcuts() {
    const h = () => this.options.handlers();
    const menu = (key: string) => () => h()?.slashKey(key) ?? false;
    return {
      ArrowDown: menu('ArrowDown'),
      ArrowUp: menu('ArrowUp'),
      Enter: menu('Enter'),
      Tab: menu('Tab'),
      Escape: () => h()?.slashKey('Escape') || (h()?.escape() ?? false),
      'Mod-k': () => h()?.link() ?? false,
      'Mod-Shift-ArrowUp': () => moveBlock(this.editor, 'up'),
      'Mod-Shift-ArrowDown': () => moveBlock(this.editor, 'down'),
      // No underline in notes.
      'Mod-u': () => true,
    };
  },
  addProseMirrorPlugins() {
    const h = () => this.options.handlers();
    return [
      new Plugin({
        key: new PluginKey('notebookInput'),
        props: {
          handleTextInput(view: EditorView, from: number, _to: number, text: string) {
            if (text !== '/' || view.state.selection.$from.parent.type.spec.code) return false;
            const $from = view.state.doc.resolve(from);
            const before = $from.parent.textBetween(
              Math.max(0, $from.parentOffset - 1),
              $from.parentOffset,
              '\n',
              '\n',
            );
            if ($from.parentOffset === 0 || /\s/.test(before)) h()?.slash(from);
            return false;
          },
          // A pasted table is readable text: the note has no tables (paste.ts).
          transformPastedHTML: tablesAsText,
          handlePaste(view: EditorView, event: ClipboardEvent, slice: Slice) {
            const files = imagesOf(event.clipboardData);
            if (!files.length && pasteTooLarge(event)) {
              h()?.notice(t('notebook.paste.large'));
              return false;
            }
            // Text and HTML: formatted, and placed among the blocks, not merged (paste.ts).
            if (!files.length) return pasteText(view, event, slice);
            h()?.files(files, null);
            return true;
          },
          handleDrop(view: EditorView, event: DragEvent, _slice: Slice, moved: boolean) {
            const files = moved ? [] : imagesOf(event.dataTransfer);
            if (!files.length) return false;
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
            h()?.files(files, at ? at.pos : null);
            return true;
          },
        },
      }),
    ];
  },
});

export interface NotebookOptions {
  /** The placeholder of an empty line. */
  placeholder(node: PMNode, empty: boolean): string;
}

/** The notebook's extensions; `handlers` is read on every key. */
export function notebookExtensions(
  handlers: HandlersRef,
  options: NotebookOptions,
): AnyExtension[] {
  return [
    NotebookDoc,
    StarterKit.configure({
      document: false,
      listItem: false,
      underline: false,
      trailingNode: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      code: { HTMLAttributes: { class: 'nb-code' } },
      codeBlock: { HTMLAttributes: { class: 'nb-code-block' } },
      horizontalRule: { HTMLAttributes: { class: 'nb-rule' } },
      dropcursor: { color: 'var(--accent)', width: 2, class: 'nb-dropcursor' },
      link: LINK_OPTIONS,
    }),
    ListItem,
    TaskList,
    TaskItem,
    NoteImage,
    Sketch,
    Placeholder.configure({
      placeholder: ({ node, editor }) => options.placeholder(node, editor.isEmpty),
      showOnlyCurrent: true,
      includeChildren: true,
      emptyNodeClass: 'nb-empty',
    }),
    Selection.configure({ className: 'page-selection' }),
    NotebookKeys.configure({ handlers: () => handlers.current }),
  ];
}

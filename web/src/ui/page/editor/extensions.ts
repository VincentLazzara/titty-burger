// The Tiptap setup of a page's text block (WP-10.15, ADR-0013 §3 `text.doc`: "ProseMirror JSON
// of one block: text with marks bold, italic, strike, code, link, highlight, color"). One small
// editor per block: its document is exactly one paragraph, Enter and Backspace at the edges are
// the page's (split and merge blocks), and undo is the page's too, so ⌘Z steps back through
// typing and block changes alike. Styles live in styles.css ("Page text"); `injectCSS` is off.
//
// Colors are a palette of tones: the stored value is the tone's hex (so other clients and the
// read-only renderer still show a color) and the editor draws a tone with a data attribute, so it
// follows the page's light or dark colors. Any other hex is drawn as it is.
import Highlight from '@tiptap/extension-highlight';
import { Color } from '@tiptap/extension-text-style';
import { TextStyle } from '@tiptap/extension-text-style';
import { Placeholder, Selection } from '@tiptap/extensions';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { Extension, InputRule, Node, type AnyExtension, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { shortcutFor, type Shortcut } from './markdown';

// -- tones ----------------------------------------------------------------------------------------

export interface Tone {
  id: string;
  /** The stored color: the tone on a light page. */
  hex: string;
}

/** Text colors, in the order the swatches show them (Default is no color). */
export const TEXT_TONES: readonly Tone[] = [
  { id: 'gray', hex: '#787774' },
  { id: 'brown', hex: '#9f6b53' },
  { id: 'orange', hex: '#d9730d' },
  { id: 'yellow', hex: '#b7891a' },
  { id: 'green', hex: '#448361' },
  { id: 'teal', hex: '#2b8a86' },
  { id: 'blue', hex: '#337ea9' },
  { id: 'indigo', hex: '#5b5bd6' },
  { id: 'purple', hex: '#9065b0' },
  { id: 'pink', hex: '#c14c8a' },
  { id: 'red', hex: '#d44c47' },
];

/** Highlight colors (marker washes); a highlight with no color is the yellow marker. */
export const HIGHLIGHT_TONES: readonly Tone[] = [
  { id: 'yellow', hex: '#fbe89a' },
  { id: 'orange', hex: '#fbd3b0' },
  { id: 'red', hex: '#f9c9c6' },
  { id: 'pink', hex: '#f6cde3' },
  { id: 'purple', hex: '#e3d3f3' },
  { id: 'blue', hex: '#cfe2f6' },
  { id: 'teal', hex: '#c7ebe6' },
  { id: 'green', hex: '#d3ecd9' },
  { id: 'gray', hex: '#e6e5e2' },
];

export const HEX = /^#[0-9a-f]{6}$/i;
export const SAFE_HREF = /^(https?:|mailto:)/i;

const byHex = (tones: readonly Tone[]) => new Map(tones.map((t) => [t.hex.toLowerCase(), t.id]));
const TEXT_BY_HEX = byHex(TEXT_TONES);
const WASH_BY_HEX = byHex(HIGHLIGHT_TONES);

/** The text tone a stored color is, or null for another color. */
export function textTone(hex: unknown): string | null {
  return typeof hex === 'string' ? (TEXT_BY_HEX.get(hex.toLowerCase()) ?? null) : null;
}

/** The highlight tone a stored color is, or null for another color. */
export function washTone(hex: unknown): string | null {
  return typeof hex === 'string' ? (WASH_BY_HEX.get(hex.toLowerCase()) ?? null) : null;
}

/** A stored text color as CSS: a tone's variable (it follows dark pages), another hex itself. */
export function toneColor(hex: unknown): string | null {
  const tone = textTone(hex);
  if (tone) return `var(--tone-${tone})`;
  return typeof hex === 'string' && HEX.test(hex) ? hex : null;
}

const hexOf = (tones: readonly Tone[], id: string | undefined) =>
  id ? (tones.find((t) => t.id === id)?.hex ?? null) : null;

/** A text color mark drawn as its tone (data-tone), or as itself when it is not one. */
const ToneColor = Color.extend({
  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          color: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const tone = hexOf(TEXT_TONES, el.dataset.tone);
              if (tone) return tone;
              const value = el.style.color;
              return HEX.test(value) ? value.toLowerCase() : null;
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              const tone = textTone(attrs.color);
              if (tone) return { 'data-tone': tone };
              return typeof attrs.color === 'string' && HEX.test(attrs.color)
                ? { style: `color: ${attrs.color}` }
                : {};
            },
          },
        },
      },
    ];
  },
});

/** Highlight in several colors, a tone drawn as a wash that follows the page's colors. */
const ToneHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el: HTMLElement) =>
          hexOf(HIGHLIGHT_TONES, el.dataset.wash) ??
          (HEX.test(el.dataset.color ?? '') ? el.dataset.color : null),
        renderHTML: (attrs: Record<string, unknown>) => {
          const tone = washTone(attrs.color);
          if (tone) return { 'data-wash': tone };
          return typeof attrs.color === 'string' && HEX.test(attrs.color)
            ? { style: `background-color: ${attrs.color}` }
            : {};
        },
      },
    };
  },
}).configure({ multicolor: true, HTMLAttributes: { class: 'page-highlight' } });

// -- the document ---------------------------------------------------------------------------------

/** The editor's document: one paragraph, the text block's only node. */
const OneParagraph = Node.create({ name: 'doc', topNode: true, content: 'paragraph' });

const MARKS = new Set(['bold', 'italic', 'strike', 'code', 'link', 'highlight', 'textStyle']);

type Json = { type?: unknown; text?: unknown; marks?: unknown; content?: unknown; attrs?: unknown };

type MarkJson = { type: string; attrs?: Record<string, unknown> };

function cleanMark(mark: Json): MarkJson | null {
  if (typeof mark.type !== 'string' || !MARKS.has(mark.type)) return null;
  const attrs = (mark.attrs && typeof mark.attrs === 'object' ? mark.attrs : {}) as Record<
    string,
    unknown
  >;
  switch (mark.type) {
    case 'link':
      return typeof attrs.href === 'string' && SAFE_HREF.test(attrs.href)
        ? { type: 'link', attrs: { href: attrs.href } }
        : null;
    case 'textStyle':
      return typeof attrs.color === 'string' && HEX.test(attrs.color)
        ? { type: 'textStyle', attrs: { color: attrs.color.toLowerCase() } }
        : null;
    case 'highlight':
      return typeof attrs.color === 'string' && HEX.test(attrs.color)
        ? { type: 'highlight', attrs: { color: attrs.color.toLowerCase() } }
        : { type: 'highlight' };
    default:
      return { type: mark.type };
  }
}

/**
 * A stored doc as the editor's paragraph: text and line breaks with the known marks; anything
 * else (another client's node, a bad mark) is left out, so the editor never refuses a block.
 */
export function cleanDoc(doc: unknown): JSONContent {
  const node = (doc && typeof doc === 'object' ? doc : {}) as Json;
  const content: JSONContent[] = [];
  for (const raw of Array.isArray(node.content) ? (node.content as Json[]) : []) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.type === 'hardBreak') {
      content.push({ type: 'hardBreak' });
      continue;
    }
    if (raw.type !== 'text' || typeof raw.text !== 'string' || !raw.text) continue;
    const marks = (Array.isArray(raw.marks) ? (raw.marks as Json[]) : [])
      .map(cleanMark)
      .filter((m): m is MarkJson => m !== null);
    content.push(
      marks.length ? { type: 'text', text: raw.text, marks } : { type: 'text', text: raw.text },
    );
  }
  return { type: 'paragraph', content };
}

/** The editor's content for a stored doc. */
export function editorContent(doc: unknown): JSONContent {
  return { type: 'doc', content: [cleanDoc(doc)] };
}

/** The paragraph a ProseMirror node (the editor's doc or its paragraph) stores as. */
export function storedDoc(node: PMNode): JSONContent {
  const paragraph = node.type.name === 'doc' ? node.firstChild : node;
  return cleanDoc(paragraph?.toJSON() ?? null);
}

/** True when two docs store the same. */
export function sameDoc(a: unknown, b: unknown): boolean {
  return JSON.stringify(cleanDoc(a)) === JSON.stringify(cleanDoc(b));
}

/** The paragraph's content from `from` to `to` (offsets inside it), as a stored doc. */
export function sliceDoc(doc: PMNode, from: number, to?: number): JSONContent {
  const paragraph = doc.type.name === 'doc' ? doc.firstChild : doc;
  if (!paragraph) return cleanDoc(null);
  return storedDoc(paragraph.cut(from, to ?? paragraph.content.size));
}

/** A stored doc of plain text. */
export function textDoc(text: string): JSONContent {
  return cleanDoc({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
}

// -- the page's keys ------------------------------------------------------------------------------

/** What a text block does for the keys and input its editor hands to the page. */
export interface BlockKeyHandlers {
  enter(): boolean;
  backspace(): boolean;
  deleteForward(): boolean;
  arrow(dir: 'up' | 'down' | 'left' | 'right'): boolean;
  /** Shift-↑/↓: at the block's first or last line, the selection grows into whole blocks. */
  extend(dir: 'up' | 'down'): boolean;
  /** ⌘A: once the whole block's text is selected (or it is empty), every block is. */
  selectAll(): boolean;
  escape(): boolean;
  tab(shift: boolean): boolean;
  undo(): boolean;
  redo(): boolean;
  link(): boolean;
  /** "/" typed at `pos`; true when it opens the slash menu (the "/" is still typed). */
  slash(pos: number): void;
  /** A Markdown marker typed at the start; the marker is already removed. */
  shortcut(shortcut: Shortcut): void;
  /** A paste's plain text and HTML; true when the block took it (else the editor pastes). */
  paste(data: { text: string; html: string }): boolean;
  /** The placeholder an empty block shows now. */
  placeholder(): string;
}

export interface HandlersRef {
  current: BlockKeyHandlers | null;
}

// The handlers are read through a function: options are deep-merged, which would copy a ref.
const PageKeys = Extension.create<{ handlers: () => BlockKeyHandlers | null }>({
  name: 'pageKeys',
  priority: 1000,
  addOptions() {
    return { handlers: () => null };
  },
  addKeyboardShortcuts() {
    const h = () => this.options.handlers();
    const key = (fn: (x: BlockKeyHandlers) => boolean) => () => {
      const x = h();
      return x ? fn(x) : false;
    };
    return {
      Enter: key((x) => x.enter()),
      Backspace: key((x) => x.backspace()),
      Delete: key((x) => x.deleteForward()),
      ArrowUp: key((x) => x.arrow('up')),
      ArrowDown: key((x) => x.arrow('down')),
      ArrowLeft: key((x) => x.arrow('left')),
      ArrowRight: key((x) => x.arrow('right')),
      'Shift-ArrowUp': key((x) => x.extend('up')),
      'Shift-ArrowDown': key((x) => x.extend('down')),
      'Mod-a': key((x) => x.selectAll()),
      Escape: key((x) => x.escape()),
      Tab: key((x) => x.tab(false)),
      'Shift-Tab': key((x) => x.tab(true)),
      'Mod-z': key((x) => x.undo()),
      'Shift-Mod-z': key((x) => x.redo()),
      'Mod-y': key((x) => x.redo()),
      'Mod-k': key((x) => x.link()),
      // No underline in a page's marks.
      'Mod-u': () => true,
    };
  },
  addInputRules() {
    const h = () => this.options.handlers();
    const rule = (find: RegExp) =>
      new InputRule({
        find,
        handler: ({ state, range, match }) => {
          const shortcut = shortcutFor(match[0]);
          const x = h();
          if (!shortcut || !x) return null;
          state.tr.delete(range.from, range.to);
          // After this transaction, so the block's doc no longer has the marker.
          queueMicrotask(() => x.shortcut(shortcut));
        },
      });
    return [
      rule(/^(?:#{1,4}|[-*+•]|\d{1,3}[.)]|\[[ xX]?\]|\[ \]|>|!) $/),
      rule(/^(?:-{3}|\*{3}|_{3})$/),
    ];
  },
  addProseMirrorPlugins() {
    const h = () => this.options.handlers();
    return [
      new Plugin({
        key: new PluginKey('pageInput'),
        props: {
          handleTextInput(view: EditorView, from: number, _to: number, text: string) {
            if (text !== '/') return false;
            const before = view.state.doc.textBetween(Math.max(1, from - 1), from, '\n', '\n');
            if (from <= 1 || /\s/.test(before) || before === '') h()?.slash(from);
            return false;
          },
          // Every paste with text goes to the page (paste.ts reads its structure and marks), not
          // only one with line breaks: the HTML of a chat app's answer, or one line of Markdown
          // into an empty line, has structure too (E2, 2026-11-29).
          handlePaste(_view: EditorView, event: ClipboardEvent) {
            const data = event.clipboardData;
            const text = data?.getData('text/plain') ?? '';
            const html = data?.getData('text/html') ?? '';
            if (!text.trim() && !html.trim()) return false;
            return h()?.paste({ text, html }) ?? false;
          },
        },
      }),
    ];
  },
});

/**
 * The link mark of every editor of the app's text (a page's text blocks, a note's notebook): web
 * and mail addresses only, opened by ⌘-click, typed and pasted addresses made links.
 */
export const LINK_OPTIONS = {
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  defaultProtocol: 'https',
  protocols: ['mailto'],
  isAllowedUri: (url: string, ctx: { defaultValidate(url: string): boolean }) =>
    ctx.defaultValidate(url) && SAFE_HREF.test(url),
  HTMLAttributes: {
    class: 'page-link-text',
    rel: 'noopener noreferrer',
    target: '_blank',
  },
};

/** The extensions of a text block's editor; `handlers` is read on every key. */
export function textExtensions(handlers: HandlersRef): AnyExtension[] {
  return [
    OneParagraph,
    StarterKit.configure({
      document: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      codeBlock: false,
      heading: false,
      horizontalRule: false,
      undoRedo: false,
      dropcursor: false,
      gapcursor: false,
      trailingNode: false,
      underline: false,
      code: { HTMLAttributes: { class: 'page-code' } },
      link: LINK_OPTIONS,
    }),
    TextStyle,
    ToneColor,
    ToneHighlight,
    Placeholder.configure({
      placeholder: () => handlers.current?.placeholder() ?? '',
      showOnlyCurrent: false,
      emptyNodeClass: 'page-empty',
    }),
    Selection.configure({ className: 'page-selection' }),
    PageKeys.configure({ handlers: () => handlers.current }),
  ];
}

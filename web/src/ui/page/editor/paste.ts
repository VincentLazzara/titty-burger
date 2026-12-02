// What a paste into a page's text block becomes (E2, docs/quality/2026-11-29-first-use.md; the
// user, 2026-11-29: "Can't paste notes without the whole thing borking", "WHY IS EVERY LINE A NEW
// LINE"). Notes copied from a chat app, a doc or a Markdown file keep their structure: headings,
// lists with their nesting, numbered lists, to-dos, quotes, code, dividers, and the inline marks
// (**bold**, _italic_, ~~strike~~, `code`, ==highlight==, [links](url) and bare web addresses).
// Rich clipboard HTML (Google Docs, Notion, chat apps, web pages) is read when it carries
// structure; otherwise the plain text is read as Markdown. A short line right above a list is that
// list's heading, so it never joins the list. Pure: the clipboard's strings in, blocks out.
import type { JSONContent } from '@tiptap/react';
import type { TextStyle } from '../inspector/inserts';
import { LIST_STYLES, MAX_INDENT, stylePatch } from './actions';
import { SAFE_HREF } from './extensions';

export type PastedBlock =
  | {
      kind: 'text';
      style: TextStyle;
      /** The stored doc: one paragraph with its inline content. */
      doc: JSONContent;
      checked?: boolean;
      /** How deep a list item nests; absent at the top. */
      indent?: number;
    }
  | { kind: 'divider' };

type Mark = { type: string; attrs?: Record<string, unknown> };
type Inline = JSONContent;

const HEADINGS: Record<number, TextStyle> = {
  1: 'title',
  2: 'subtitle',
  3: 'heading',
  4: 'strong',
};
const LIST: ReadonlySet<string> = new Set(['bullet', 'number', 'todo']);
const DIVIDER = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

const paragraph = (content: Inline[]): JSONContent => ({ type: 'paragraph', content });

// -- inline Markdown ------------------------------------------------------------------------------

const sameMarks = (a: Inline, b: Inline) =>
  JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? []);

function text(value: string, marks: readonly Mark[]): Inline {
  // Code takes no other mark (Tiptap's code mark excludes the others); a link around it stays.
  const code = marks.some((m) => m.type === 'code');
  const kept = code ? marks.filter((m) => m.type === 'code' || m.type === 'link') : marks;
  return kept.length
    ? { type: 'text', text: value, marks: [...kept] }
    : { type: 'text', text: value };
}

/** Joins touching text with the same marks; drops empty text. */
function tidy(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    if (n.type === 'text' && !n.text) continue;
    const last = out.at(-1);
    if (last && last.type === 'text' && n.type === 'text' && sameMarks(last, n)) {
      out[out.length - 1] = { ...last, text: `${last.text}${n.text}` };
    } else {
      out.push(n);
    }
  }
  return out;
}

const DELIMS: readonly [string, string][] = [
  ['**', 'bold'],
  ['__', 'bold'],
  ['~~', 'strike'],
  ['==', 'highlight'],
  ['*', 'italic'],
  ['_', 'italic'],
];
const WORD = /[\p{L}\p{N}]/u;
// Sticky: matched at a position, never on a slice of the rest (a long line stays linear).
const URL_AT = /https?:\/\/[^\s<>"]+/iy;
const BACKTICKS = /`+/y;
const MD_LINK = /\[((?:[^[\]\\]|\\.)+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/y;
const AUTOLINK = /<((?:https?:|mailto:)[^\s>]+)>/iy;
const at = (re: RegExp, s: string, i: number) => {
  re.lastIndex = i;
  return re.exec(s);
};

/** Where `delim` closes in `s` after `from`: not doubled into a longer run, not after a space. */
function closing(s: string, from: number, delim: string): number {
  for (let j = s.indexOf(delim, from); j >= 0; j = s.indexOf(delim, j + 1)) {
    if (j === from) continue;
    if (s[j - 1] === ' ' || s[j - 1] === '\\') continue;
    if (delim.length === 1 && (s[j + 1] === delim || s[j - 1] === delim)) continue;
    if (delim === '_' && WORD.test(s[j + 1] ?? '')) continue;
    return j;
  }
  return -1;
}

/** Inline Markdown as text nodes with marks. */
export function inlineMarkdown(s: string, marks: readonly Mark[] = []): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  // Where a delimiter (or a run of backticks) was last found to have no close: none after that
  // either, so a line of unmatched stars is searched once, not once per star (review,
  // 2026-11-29: a huge paste).
  const open = new Map<string, number>();
  const find = (key: string, from: number, search: () => number) => {
    const none = open.get(key);
    if (none !== undefined && from >= none) return -1;
    const j = search();
    if (j < 0) open.set(key, Math.min(none ?? from, from));
    return j;
  };
  const flush = () => {
    if (buf) out.push(text(buf, marks));
    buf = '';
  };
  let i = 0;
  outer: while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && /[\\`*_~=[\]()#>!+.-]/.test(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = at(BACKTICKS, s, i)![0];
      const end = find(run, i + run.length, () => s.indexOf(run, i + run.length));
      if (end > i + run.length) {
        flush();
        out.push(
          text(s.slice(i + run.length, end).replace(/^ (.+) $/, '$1'), [
            ...marks,
            { type: 'code' },
          ]),
        );
        i = end + run.length;
        continue;
      }
    }
    if (ch === '[') {
      const m = at(MD_LINK, s, i);
      if (m && SAFE_HREF.test(m[2])) {
        flush();
        out.push(...inlineMarkdown(m[1], [...marks, { type: 'link', attrs: { href: m[2] } }]));
        i += m[0].length;
        continue;
      }
    }
    if (ch === '<') {
      const m = at(AUTOLINK, s, i);
      if (m) {
        flush();
        out.push(text(m[1], [...marks, { type: 'link', attrs: { href: m[1] } }]));
        i += m[0].length;
        continue;
      }
    }
    if (
      (ch === 'h' || ch === 'H') &&
      !WORD.test(s[i - 1] ?? '') &&
      !marks.some((m) => m.type === 'link')
    ) {
      const m = at(URL_AT, s, i);
      if (m) {
        // Trailing punctuation ends the sentence, not the address.
        let url = m[0].replace(/[.,;:!?'"]+$/, '');
        if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
        flush();
        out.push(text(url, [...marks, { type: 'link', attrs: { href: url } }]));
        i += url.length;
        continue;
      }
    }
    for (const [delim, type] of DELIMS) {
      if (!s.startsWith(delim, i)) continue;
      const after = s[i + delim.length];
      if (!after || after === ' ') continue;
      if (delim[0] === '_' && WORD.test(s[i - 1] ?? '')) continue;
      const end = find(delim, i + delim.length, () => closing(s, i + delim.length, delim));
      if (end < 0) continue;
      flush();
      out.push(...inlineMarkdown(s.slice(i + delim.length, end), [...marks, { type }]));
      i = end + delim.length;
      continue outer;
    }
    buf += ch;
    i += 1;
  }
  flush();
  return tidy(out);
}

/** A stored doc of a line of inline Markdown. */
export function inlineDoc(s: string): JSONContent {
  return paragraph(inlineMarkdown(s));
}

// -- plain text as Markdown -----------------------------------------------------------------------

type Line =
  | { kind: 'item'; style: TextStyle; text: string; checked?: boolean; width: number }
  | { kind: 'heading'; style: TextStyle; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'plain'; text: string; width: number }
  | { kind: 'divider' }
  | { kind: 'blank' };

const width = (lead: string) => [...lead].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);

function readLine(raw: string): Line {
  const line = raw.replace(/\s+$/, '');
  if (!line.trim()) return { kind: 'blank' };
  if (DIVIDER.test(line)) return { kind: 'divider' };
  const lead = /^[ \t]*/.exec(line)![0];
  const body = line.slice(lead.length);
  const heading = /^(#{1,6})\s+(.*?)(?:\s+#+)?$/.exec(body);
  if (heading && heading[2]) {
    return { kind: 'heading', style: HEADINGS[Math.min(heading[1].length, 4)], text: heading[2] };
  }
  const quote = /^>\s?(.*)$/.exec(body);
  if (quote) return { kind: 'quote', text: quote[1] };
  const task = /^(?:[-*+•]\s+)?\[([ xX]?)\]\s+(.*)$/.exec(body);
  if (task && task[2]) {
    return {
      kind: 'item',
      style: 'todo',
      text: task[2],
      checked: task[1].toLowerCase() === 'x',
      width: width(lead),
    };
  }
  // Ballot boxes only: a ✅ at the start of a chat app's line is a decoration, not a to-do.
  const box = /^([☐☑☒])\s*(.*)$/u.exec(body);
  if (box && box[2]) {
    return {
      kind: 'item',
      style: 'todo',
      text: box[2],
      checked: box[1] !== '☐',
      width: width(lead),
    };
  }
  const bullet = /^[-*+•◦▪‣–]\s+(.*)$/u.exec(body);
  if (bullet && bullet[1].trim()) {
    return { kind: 'item', style: 'bullet', text: bullet[1], width: width(lead) };
  }
  const number = /^\d{1,3}[.)]\s+(.*)$/.exec(body);
  if (number && number[1].trim()) {
    return { kind: 'item', style: 'number', text: number[1], width: width(lead) };
  }
  return { kind: 'plain', text: body, width: width(lead) };
}

const textBlock = (
  style: TextStyle,
  content: Inline[],
  extra: { checked?: boolean; indent?: number } = {},
): PastedBlock => ({
  kind: 'text',
  style,
  doc: paragraph(content),
  ...(extra.checked !== undefined ? { checked: extra.checked } : {}),
  ...(extra.indent ? { indent: Math.min(extra.indent, MAX_INDENT) } : {}),
});

/** Lines joined by line breaks in one block (a quote's lines, a fenced block of code). */
function withBreaks(parts: Inline[][]): Inline[] {
  const out: Inline[] = [];
  parts.forEach((p, n) => {
    if (n) out.push({ type: 'hardBreak' });
    out.push(...p);
  });
  return tidy(out);
}

/** Pasted plain text read as Markdown: one block per paragraph, list item or heading. */
export function pastedBlocks(input: string): PastedBlock[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const out: PastedBlock[] = [];
  // The widths of the list levels open now, outermost first.
  let levels: number[] = [];
  let quote: Inline[][] | null = null;
  const endQuote = () => {
    if (quote) out.push(textBlock('quote', withBreaks(quote)));
    quote = null;
  };
  for (let n = 0; n < lines.length; n += 1) {
    const fence = FENCE.exec(lines[n]);
    if (fence) {
      endQuote();
      levels = [];
      const code: string[] = [];
      let m = n + 1;
      while (m < lines.length && !lines[m].trimStart().startsWith(fence[1])) code.push(lines[m++]);
      n = m;
      while (code.length && !code.at(-1)!.trim()) code.pop();
      if (code.length) {
        const parts = code.map((c) => (c ? [text(c, [{ type: 'code' }])] : []));
        out.push(textBlock('body', withBreaks(parts)));
      }
      continue;
    }
    const line = readLine(lines[n]);
    if (line.kind !== 'quote') endQuote();
    switch (line.kind) {
      case 'blank':
        continue;
      case 'divider':
        levels = [];
        out.push({ kind: 'divider' });
        continue;
      case 'heading':
        levels = [];
        out.push(textBlock(line.style, inlineMarkdown(line.text)));
        continue;
      case 'quote':
        levels = [];
        if (!line.text.trim()) {
          endQuote();
          continue;
        }
        (quote ??= []).push(inlineMarkdown(line.text));
        continue;
      case 'item': {
        while (levels.length && levels.at(-1)! > line.width) levels.pop();
        if (!levels.length || levels.at(-1)! < line.width) levels.push(line.width);
        const indent = levels.length - 1;
        out.push(
          textBlock(line.style, inlineMarkdown(line.text), { checked: line.checked, indent }),
        );
        continue;
      }
      case 'plain': {
        // An indented line right under a list item goes on with that item, on a line of its own.
        const last = out.at(-1);
        if (
          line.width > 0 &&
          levels.length &&
          last?.kind === 'text' &&
          LIST.has(last.style) &&
          readLine(lines[n - 1] ?? '').kind !== 'blank'
        ) {
          last.doc = paragraph(
            withBreaks([last.doc.content ?? [], inlineMarkdown(line.text.trim())]),
          );
          continue;
        }
        levels = [];
        out.push(textBlock('body', inlineMarkdown(line.text)));
        continue;
      }
    }
  }
  endQuote();
  return headingsAboveLists(out);
}

// -- headings above lists -------------------------------------------------------------------------

const plainText = (doc: JSONContent) =>
  (doc.content ?? []).map((n) => (n.type === 'text' ? (n.text ?? '') : '\n')).join('');

/**
 * A short label right above a list is the list's heading ("Closet" above its eight items, the
 * user's paste, 2026-11-29, with no blank line between them): a body line without a marker, at
 * most 40 characters and six words, that ends in no punctuation but a colon, followed by two
 * list items or more (or by one when it ends in a colon). A line that is all bold reads the same
 * way, without the bold. Anything else stays body text (review, 2026-11-29: "Buy milk" above
 * one item, or a sentence above a list, is not a heading).
 */
function headingsAboveLists(blocks: PastedBlock[]): PastedBlock[] {
  const isItem = (x: PastedBlock | undefined) => x?.kind === 'text' && LIST.has(x.style);
  return blocks.map((b, n) => {
    if (b.kind !== 'text' || b.style !== 'body' || b.indent) return b;
    if (!isItem(blocks[n + 1])) return b;
    const content = b.doc.content ?? [];
    if (content.some((x) => x.type !== 'text')) return b;
    const value = plainText(b.doc).trim();
    const words = value.split(/\s+/).length;
    if (!value || value.length > 40 || words > 6 || /[.!?,;…)\]"'”’]$/u.test(value)) return b;
    if (!value.endsWith(':') && !isItem(blocks[n + 2])) return b;
    const marks = content.map((x) => (x.marks ?? []).map((m) => m.type).join());
    const allBold = marks.every((m) => m === 'bold');
    if (!allBold && marks.some((m) => m)) return b;
    const plain = allBold ? [{ type: 'text', text: plainText(b.doc) }] : content;
    return { ...b, style: 'heading', doc: paragraph(tidy(plain)) };
  });
}

// -- clipboard HTML -------------------------------------------------------------------------------

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'UL',
  'OL',
  'BLOCKQUOTE',
  'PRE',
  'HR',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'MAIN',
  'ASIDE',
  'FIGURE',
  'DL',
  'DT',
  'DD',
  'DETAILS',
  'SUMMARY',
  'NAV',
  'ADDRESS',
  'CENTER',
]);
/** Tags that say the HTML carries structure or marks worth more than its plain text. */
const RICH =
  'h1,h2,h3,h4,h5,h6,ul,ol,li,blockquote,pre,hr,strong,b,em,i,s,del,strike,code,mark,a[href],table,span[style]';
const SKIP = new Set([
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'NOSCRIPT',
  'IFRAME',
  'OBJECT',
  'SVG',
  'MATH',
  'HEAD',
  'TITLE',
  'META',
  'LINK',
  'BUTTON',
  'SELECT',
  'TEXTAREA',
]);

interface Where {
  style: TextStyle;
  checked?: boolean;
  indent: number;
  /** Inside <pre>: whitespace and line breaks are kept. */
  pre: boolean;
  /** The lists open, innermost last. */
  lists: ('UL' | 'OL')[];
}

function marksOf(el: Element, marks: readonly Mark[]): Mark[] {
  let out = [...marks];
  const add = (type: string, attrs?: Record<string, unknown>) => {
    if (!out.some((m) => m.type === type)) out.push(attrs ? { type, attrs } : { type });
  };
  const drop = (type: string) => {
    out = out.filter((m) => m.type !== type);
  };
  const tag = el.tagName;
  if (tag === 'B' || tag === 'STRONG') add('bold');
  if (tag === 'I' || tag === 'EM' || tag === 'CITE' || tag === 'DFN') add('italic');
  if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') add('strike');
  if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP' || tag === 'TT') add('code');
  if (tag === 'MARK') add('highlight');
  if (tag === 'A') {
    const href = el.getAttribute('href') ?? '';
    if (SAFE_HREF.test(href)) add('link', { href });
  }
  // Inline styles, as Google Docs writes every mark (its wrapper <b> says font-weight: normal).
  const style = (el as HTMLElement).style;
  if (style) {
    const weight = style.fontWeight;
    if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) add('bold');
    else if (weight === 'normal' || (weight && Number(weight) < 600)) drop('bold');
    if (style.fontStyle === 'italic') add('italic');
    else if (style.fontStyle === 'normal') drop('italic');
    if (/line-through/.test(style.textDecoration || style.textDecorationLine || '')) add('strike');
  }
  return out;
}

const isTodoBox = (el: Element) =>
  (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox') ||
  el.getAttribute('role') === 'checkbox';

function todoOf(li: Element): boolean | null {
  const box = li.querySelector(
    ':scope > input[type=checkbox], :scope > * > input[type=checkbox], [role=checkbox]',
  );
  if (box) {
    return (
      (box as HTMLInputElement).checked ||
      box.hasAttribute('checked') ||
      box.getAttribute('aria-checked') === 'true'
    );
  }
  const cls = `${li.className} ${li.parentElement?.className ?? ''}`;
  if (/\b(task-list-item|to-?do|checklist)\b/i.test(cls)) {
    return (
      /\b(checked|done|complete)\b/i.test(li.className) ||
      li.getAttribute('data-checked') === 'true'
    );
  }
  const checked = li.getAttribute('data-checked') ?? li.getAttribute('aria-checked');
  if (checked === 'true' || checked === 'false') return checked === 'true';
  return null;
}

function styleOfHeading(tag: string): TextStyle {
  return HEADINGS[Math.min(Number(tag.slice(1)), 4)];
}

/**
 * Clipboard HTML as blocks, or null when it carries nothing the plain text does not (a code
 * editor's colored lines, a page's bare text): then the plain text is read as Markdown.
 */
export function htmlBlocks(html: string): PastedBlock[] | null {
  if (typeof DOMParser === 'undefined' || !html.trim()) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = doc.body;
  if (!root || !root.querySelector(RICH)) return null;
  // Only spans that set a weight, a slant or a strike count as marks (Google Docs).
  const spans = [...root.querySelectorAll('span[style]')] as HTMLElement[];
  const marked = spans.some(
    (s) => s.style.fontWeight || s.style.fontStyle || /line-through/.test(s.style.textDecoration),
  );
  const structured = root.querySelector(RICH.replace(',span[style]', ''));
  if (!structured && !marked) return null;

  const out: PastedBlock[] = [];
  let inline: Inline[] = [];
  let where: Where = { style: 'body', indent: 0, pre: false, lists: [] };

  const flush = () => {
    const content = tidy(trimBreaks(inline));
    inline = [];
    if (!content.some((n) => n.type === 'text' && n.text!.trim())) return;
    // Leading and trailing spaces of a paragraph do not show in HTML.
    const first = content[0];
    if (first.type === 'text' && !where.pre) first.text = first.text!.replace(/^\s+/, '');
    const last = content.at(-1)!;
    if (last.type === 'text' && !where.pre) last.text = last.text!.replace(/\s+$/, '');
    out.push(
      textBlock(where.style, tidy(content), {
        checked: where.style === 'todo' ? (where.checked ?? false) : undefined,
        indent: LIST.has(where.style) ? where.indent : 0,
      }),
    );
  };

  const walk = (node: Node, marks: Mark[]) => {
    if (node.nodeType === 3) {
      let value = node.nodeValue ?? '';
      if (where.pre) {
        value.split('\n').forEach((part, n) => {
          if (n) inline.push({ type: 'hardBreak' });
          if (part)
            inline.push(text(part, [...marks.filter((m) => m.type === 'link'), { type: 'code' }]));
        });
        return;
      }
      value = value.replace(/[\t\n\r ]+/g, ' ');
      const prev = inline.at(-1);
      if (value === ' ' && (!prev || prev.type === 'hardBreak' || / $/.test(prev.text ?? '')))
        return;
      if (value) inline.push(text(value, marks));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName;
    if (SKIP.has(tag) || el.getAttribute('aria-hidden') === 'true' || isTodoBox(el)) return;
    if (tag === 'BR') {
      // Google Docs and chat apps mark an empty paragraph with a lone <br>.
      if (inline.length) inline.push({ type: 'hardBreak' });
      return;
    }
    if (tag === 'IMG') return;
    if (!BLOCK_TAGS.has(tag)) {
      const next = marksOf(el, marks);
      for (const child of el.childNodes) walk(child, next);
      return;
    }
    if (tag === 'HR') {
      flush();
      out.push({ kind: 'divider' });
      return;
    }
    flush();
    const saved = where;
    if (/^H[1-6]$/.test(tag)) where = { ...where, style: styleOfHeading(tag), indent: 0 };
    else if (tag === 'BLOCKQUOTE') where = { ...where, style: 'quote', indent: 0 };
    else if (tag === 'PRE') where = { ...where, style: 'body', pre: true, indent: 0 };
    else if (tag === 'UL' || tag === 'OL') where = { ...where, lists: [...where.lists, tag] };
    else if (tag === 'LI') {
      const level = Number(el.getAttribute('aria-level'));
      const todo = todoOf(el);
      const list = where.lists.at(-1) ?? 'UL';
      where = {
        ...where,
        style: todo !== null ? 'todo' : list === 'OL' ? 'number' : 'bullet',
        checked: todo ?? undefined,
        indent: Math.max(
          0,
          Number.isFinite(level) && level > 0 ? level - 1 : where.lists.length - 1,
        ),
      };
    } else if (tag === 'TR') {
      where = { ...where, style: 'body', indent: 0 };
    }
    const next = marksOf(el, marks);
    for (const child of el.childNodes) {
      // Table cells side by side on one line.
      if (
        tag === 'TR' &&
        child !== el.firstElementChild &&
        (child as Element).tagName?.match(/^T[DH]$/)
      ) {
        inline.push(text('  ·  ', []));
      }
      walk(child, next);
    }
    flush();
    where = saved;
  };
  for (const child of root.childNodes) walk(child, []);
  flush();
  // A list item's own text may still carry a Markdown to-do box ("[ ] call").
  for (const b of out) {
    if (b.kind !== 'text' || (b.style !== 'bullet' && b.style !== 'body')) continue;
    const first = b.doc.content?.[0];
    const m = first?.type === 'text' ? /^\[([ xX]?)\]\s+/.exec(first.text ?? '') : null;
    if (!m || !first) continue;
    first.text = first.text!.slice(m[0].length);
    Object.assign(b, { style: 'todo', checked: m[1].toLowerCase() === 'x' });
  }
  return out.length ? headingsAboveLists(out) : null;
}

/** Line breaks at a block's edges do not show. */
function trimBreaks(nodes: Inline[]): Inline[] {
  let a = 0;
  let b = nodes.length;
  while (a < b && nodes[a].type === 'hardBreak') a += 1;
  while (b > a && nodes[b - 1].type === 'hardBreak') b -= 1;
  return nodes.slice(a, b);
}

/**
 * The most blocks one paste makes; the rest is left out and the user is told (review,
 * 2026-11-29: a huge paste should not lock the page). Thousands of lines belong in a notebook.
 */
export const MAX_PASTE_BLOCKS = 2000;

/** What the clipboard's text and HTML paste as: the HTML when it carries structure. */
export function clipboardBlocks(data: { text: string; html: string }): PastedBlock[] {
  const fromHtml = data.html ? htmlBlocks(data.html) : null;
  return fromHtml ?? pastedBlocks(data.text);
}

/** True when the blocks are one body line without marks: the editor pastes it as it is. */
export function isPlainLine(blocks: readonly PastedBlock[]): boolean {
  if (blocks.length !== 1) return false;
  const [b] = blocks;
  if (b.kind !== 'text' || b.style !== 'body') return false;
  return (b.doc.content ?? []).every((n) => n.type === 'text' && !n.marks?.length);
}

/** The props of a new block for a pasted text block: its doc, style, box and nesting. */
export function newBlockProps(x: Extract<PastedBlock, { kind: 'text' }>): Record<string, unknown> {
  const props: Record<string, unknown> = {
    doc: x.doc,
    ...stylePatch(x.style, {}, x.checked),
    indent: LIST_STYLES.has(x.style) && x.indent ? x.indent : null,
  };
  return Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null));
}

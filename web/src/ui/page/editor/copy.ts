// Blocks selected together, as the clipboard holds them (E4, docs/quality/2026-11-29-first-use.md;
// the user, 2026-11-29: "Would like to drag select text, edit all of them together"): Markdown
// for plain text (headings, nested lists, numbers, to-dos, quotes, marks, links, dividers) and
// HTML for apps that paste rich text. paste.ts reads both back as the same blocks. Pure.
import type { Block } from '@/core/page/model';
import { indentOf } from './actions';

type Json = { type?: unknown; text?: unknown; marks?: unknown; content?: unknown; attrs?: unknown };
type MarkJson = { type?: unknown; attrs?: { href?: unknown } };

const inline = (doc: unknown): Json[] => {
  const node = doc as Json | null;
  return node && Array.isArray(node.content) ? (node.content as Json[]) : [];
};
const marks = (n: Json): MarkJson[] => (Array.isArray(n.marks) ? (n.marks as MarkJson[]) : []);
const href = (n: Json) => {
  const link = marks(n).find((m) => m.type === 'link');
  return typeof link?.attrs?.href === 'string' ? link.attrs.href : null;
};

/** Characters Markdown would read as marks or markers, escaped. */
const escapeMd = (s: string) => s.replace(/([\\`*_~=[\]])/g, '\\$1');

function markdownInline(doc: unknown, breakPad: string): string {
  let out = '';
  for (const n of inline(doc)) {
    if (n.type === 'hardBreak') {
      out += `\n${breakPad}`;
      continue;
    }
    if (n.type !== 'text' || typeof n.text !== 'string') continue;
    const types = new Set(marks(n).map((m) => m.type));
    let s = types.has('code') ? `\`${n.text}\`` : escapeMd(n.text);
    if (!types.has('code')) {
      // Spaces at a mark's edge stay outside it, or Markdown would not read it as a mark.
      const [, lead, core, trail] = /^(\s*)(.*?)(\s*)$/s.exec(s)!;
      let wrapped = core;
      if (core) {
        if (types.has('highlight')) wrapped = `==${wrapped}==`;
        if (types.has('strike')) wrapped = `~~${wrapped}~~`;
        if (types.has('italic')) wrapped = `_${wrapped}_`;
        if (types.has('bold')) wrapped = `**${wrapped}**`;
      }
      s = `${lead}${wrapped}${trail}`;
    }
    const link = href(n);
    out += link ? `[${s}](${link})` : s;
  }
  return out;
}

const HEADING_MD: Record<string, string> = {
  title: '# ',
  subtitle: '## ',
  heading: '### ',
  strong: '#### ',
};

/**
 * The blocks as Markdown, one line each and no blank lines between (pasted into a note or a chat
 * they read as the page does); `numbers` are the page's numbers for numbered items.
 */
export function blocksToMarkdown(blocks: readonly Block[], numbers: ReadonlyMap<string, number>) {
  const lines: string[] = [];
  blocks.forEach((b) => {
    if (b.kind === 'divider') {
      lines.push('---');
      return;
    }
    if (b.kind !== 'text') {
      const title = typeof b.props.title === 'string' ? b.props.title.trim() : '';
      if (title) lines.push(escapeMd(title));
      return;
    }
    const style = typeof b.props.style === 'string' ? b.props.style : 'body';
    const pad = '  '.repeat(indentOf(b.props));
    let prefix = HEADING_MD[style] ?? '';
    if (style === 'bullet') prefix = '- ';
    if (style === 'number') prefix = `${numbers.get(b.id) ?? 1}. `;
    if (style === 'todo') prefix = b.props.checked === true ? '- [x] ' : '- [ ] ';
    if (style === 'quote' || style === 'callout') prefix = '> ';
    const body = markdownInline(
      b.props.doc,
      style === 'quote' || style === 'callout' ? '> ' : `${pad}  `,
    );
    lines.push(
      `${pad}${prefix}${style === 'callout' && typeof b.props.emoji === 'string' ? `${b.props.emoji} ` : ''}${body}`,
    );
  });
  return lines.join('\n');
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function htmlInline(doc: unknown): string {
  let out = '';
  for (const n of inline(doc)) {
    if (n.type === 'hardBreak') {
      out += '<br>';
      continue;
    }
    if (n.type !== 'text' || typeof n.text !== 'string') continue;
    const types = new Set(marks(n).map((m) => m.type));
    let s = escapeHtml(n.text);
    if (types.has('code')) s = `<code>${s}</code>`;
    if (types.has('highlight')) s = `<mark>${s}</mark>`;
    if (types.has('strike')) s = `<s>${s}</s>`;
    if (types.has('italic')) s = `<em>${s}</em>`;
    if (types.has('bold')) s = `<strong>${s}</strong>`;
    const link = href(n);
    if (link) s = `<a href="${escapeHtml(link)}">${s}</a>`;
    out += s;
  }
  return out;
}

const HEADING_TAG: Record<string, string> = {
  title: 'h1',
  subtitle: 'h2',
  heading: 'h3',
  strong: 'h4',
};

/** The blocks as HTML: headings, paragraphs, nested lists, quotes and rules. */
export function blocksToHtml(blocks: readonly Block[]): string {
  let out = '';
  // The lists open now, outermost first.
  const open: ('ul' | 'ol')[] = [];
  const closeTo = (depth: number) => {
    while (open.length > depth) out += `</li></${open.pop()}>`;
  };
  for (const b of blocks) {
    const style = b.kind === 'text' && typeof b.props.style === 'string' ? b.props.style : 'body';
    const list =
      b.kind === 'text' && (style === 'bullet' || style === 'number' || style === 'todo');
    if (!list) {
      closeTo(0);
      if (b.kind === 'divider') out += '<hr>';
      else if (b.kind === 'text') {
        const tag =
          HEADING_TAG[style] ?? (style === 'quote' || style === 'callout' ? 'blockquote' : 'p');
        out += `<${tag}>${htmlInline(b.props.doc)}</${tag}>`;
      } else if (typeof b.props.title === 'string' && b.props.title.trim()) {
        out += `<p>${escapeHtml(b.props.title.trim())}</p>`;
      }
      continue;
    }
    const tag = style === 'number' ? 'ol' : 'ul';
    const depth = Math.min(indentOf(b.props), open.length) + 1;
    if (open.length >= depth) {
      closeTo(depth);
      if (open[depth - 1] !== tag) {
        out += `</li></${open.pop()}><${tag}>`;
        open.push(tag);
      } else {
        out += '</li>';
      }
    }
    while (open.length < depth) {
      out += `<${tag}>`;
      open.push(tag);
    }
    const box =
      style === 'todo'
        ? `<input type="checkbox"${b.props.checked === true ? ' checked' : ''}> `
        : '';
    out += `<li${style === 'todo' ? ' class="task-list-item"' : ''}>${box}${htmlInline(b.props.doc)}`;
  }
  closeTo(0);
  return out;
}

/** A doc with `mark` on all its text, or off all of it when every bit has it already. */
export function toggleMark(docs: readonly unknown[], mark: string): unknown[] {
  const texts = docs.flatMap((d) => inline(d).filter((n) => n.type === 'text'));
  const on = !texts.length || !texts.every((n) => marks(n).some((m) => m.type === mark));
  return docs.map((d) => {
    const node = (d && typeof d === 'object' ? d : { type: 'paragraph' }) as Json;
    const content = inline(d).map((n) => {
      if (n.type !== 'text') return n;
      const rest = marks(n).filter((m) => m.type !== mark);
      // Code takes no other mark; another mark on code text is left off.
      if (on && rest.some((m) => m.type === 'code')) return n;
      const next = on ? [...rest, { type: mark }] : rest;
      const plain: Json = { ...n };
      delete plain.marks;
      return next.length ? { ...plain, marks: next } : plain;
    });
    return { ...node, type: 'paragraph', content };
  });
}

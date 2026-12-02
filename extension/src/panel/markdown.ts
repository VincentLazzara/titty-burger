// The quick-note formatting bar (CAP-05): headings, bold, italic, lists, links and code blocks as
// Markdown text. Each format takes the editor text and selection and returns the new text and
// selection. Applying a format a second time removes it, except for links.

export interface TextState {
  text: string;
  start: number;
  end: number;
}

export type Format = 'heading' | 'bold' | 'italic' | 'bullets' | 'numbers' | 'link' | 'code';

const FENCE = '```';
const LINK_TARGET = 'https://';

/** The full lines that the selection touches: [from, to) without the last newline. */
function lineRange(text: string, start: number, end: number): { from: number; to: number } {
  const from = text.lastIndexOf('\n', start - 1) + 1;
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const next = text.indexOf('\n', last);
  return { from, to: Math.max(from, next === -1 ? text.length : next) };
}

const LINE_FORMATS = {
  heading: { pattern: /^#{1,6} /, prefix: () => '# ' },
  bullets: { pattern: /^[-*+] /, prefix: () => '- ' },
  numbers: { pattern: /^\d+\. /, prefix: (n: number) => `${n}. ` },
};

function prefixLines(s: TextState, kind: keyof typeof LINE_FORMATS): TextState {
  const { pattern, prefix } = LINE_FORMATS[kind];
  const { from, to } = lineRange(s.text, s.start, s.end);
  const lines = s.text.slice(from, to).split('\n');
  const filled = lines.filter((l) => l.trim() !== '');
  const remove = filled.length > 0 && filled.every((l) => pattern.test(l));
  let n = 0;
  const out = lines.map((line) => {
    if (remove) return line.replace(pattern, '');
    if (line.trim() === '' && lines.length > 1) return line;
    n += 1;
    return prefix(n) + line.replace(pattern, '');
  });
  const block = out.join('\n');
  const text = s.text.slice(0, from) + block + s.text.slice(to);
  if (s.start === s.end && lines.length === 1) {
    const cursor = Math.max(from, s.start + block.length - (to - from));
    return { text, start: cursor, end: cursor };
  }
  return { text, start: from, end: from + block.length };
}

function wrap(s: TextState, marker: string): TextState {
  let { start, end } = s;
  const { text } = s;
  // "**word **" is not bold in Markdown, so spaces at the edges stay outside the markers.
  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  const m = marker.length;
  const inner = text.slice(start, end);
  if (inner && text.slice(start - m, start) === marker && text.slice(end, end + m) === marker) {
    return {
      text: text.slice(0, start - m) + inner + text.slice(end + m),
      start: start - m,
      end: end - m,
    };
  }
  if (inner.length >= 2 * m && inner.startsWith(marker) && inner.endsWith(marker)) {
    const bare = inner.slice(m, inner.length - m);
    return {
      text: text.slice(0, start) + bare + text.slice(end),
      start,
      end: start + bare.length,
    };
  }
  return {
    text: text.slice(0, start) + marker + inner + marker + text.slice(end),
    start: start + m,
    end: end + m,
  };
}

function link(s: TextState): TextState {
  const selected = s.text.slice(s.start, s.end);
  const before = s.text.slice(0, s.start);
  const after = s.text.slice(s.end);
  if (/^https?:\/\/\S+$/.test(selected)) {
    return { text: `${before}[](${selected})${after}`, start: s.start + 1, end: s.start + 1 };
  }
  const target = s.start + selected.length + 3;
  return {
    text: `${before}[${selected}](${LINK_TARGET})${after}`,
    start: target,
    end: target + LINK_TARGET.length,
  };
}

function code(s: TextState): TextState {
  const { from, to } = lineRange(s.text, s.start, s.end);
  const { text } = s;
  const prevStart = text.lastIndexOf('\n', from - 2) + 1;
  const nextEnd = text.indexOf('\n', to + 1);
  const prev = from > 0 ? text.slice(prevStart, from - 1) : null;
  const next = to < text.length ? text.slice(to + 1, nextEnd === -1 ? text.length : nextEnd) : null;
  if (prev === FENCE && next === FENCE) {
    const inner = text.slice(from, to);
    const tail = nextEnd === -1 ? '' : text.slice(nextEnd);
    return {
      text: text.slice(0, prevStart) + inner + tail,
      start: prevStart,
      end: prevStart + inner.length,
    };
  }
  const inner = text.slice(from, to);
  const block = `${FENCE}\n${inner}\n${FENCE}`;
  const innerStart = from + FENCE.length + 1;
  return {
    text: text.slice(0, from) + block + text.slice(to),
    start: innerStart,
    end: innerStart + inner.length,
  };
}

export function applyFormat(s: TextState, format: Format): TextState {
  switch (format) {
    case 'heading':
    case 'bullets':
    case 'numbers':
      return prefixLines(s, format);
    case 'bold':
      return wrap(s, '**');
    case 'italic':
      return wrap(s, '_');
    case 'link':
      return link(s);
    case 'code':
      return code(s);
  }
}

/** The smallest replacement that turns `before` into `after`: [from, to) of `before` → insert. */
export function diff(before: string, after: string): { from: number; to: number; insert: string } {
  let p = 0;
  const max = Math.min(before.length, after.length);
  while (p < max && before[p] === after[p]) p += 1;
  let q = 0;
  while (q < max - p && before[before.length - 1 - q] === after[after.length - 1 - q]) q += 1;
  return { from: p, to: before.length - q, insert: after.slice(p, after.length - q) };
}

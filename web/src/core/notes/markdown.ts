// A note's body_md as the notebook's blocks and back (WP-10.25, ADR-0017, R-30 to R-32).
//
// The note stays Markdown: SaverCore edits the same text as source (NoteFormatting, NoteStyling)
// and the extension's quick note writes it. So the notebook reads the note line by line into
// units (a paragraph, a heading, one list item, a quote, a code block, a divider, a picture, a
// sketch), each with its source text, and writes back only what the user changed:
//   - a unit whose content is unchanged is copied byte for byte, with the separators around it;
//     opening and closing a note writes nothing;
//   - a changed or new unit is written with SaverCore's markers: **bold**, _italic_, ~~strike~~,
//     `code`, "- " bullets, "1. " numbers, "- [ ] " to-dos, "#" headings, "> " quotes, "---",
//     fenced code, [text](url);
//   - a single newline inside a paragraph is a line break and is written back as one newline, so
//     Mac notes keep their lines;
//   - pictures are `![Photo](saver-asset:<asset id>)` and sketches
//     `![Sketch](saver-asset:<png id> "saver-sketch:<json id>")`, each on its own line;
//   - anything else (tables, HTML, footnotes, a remote picture) stays text.
// Not a full CommonMark parser: lists do not need blank lines, a list item is one line plus its
// indented continuation lines, and inline marks do not span lines (as NoteStyling reads them).
// Every function here is pure; `DocJSON` is ProseMirror's JSON, the shape Tiptap reads and writes.

export const ASSET_SCHEME = 'saver-asset:';
export const SKETCH_SCHEME = 'saver-sketch:';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_HREF = /^(https?:|mailto:)/i;
const PUNCT = /^[!-/:-@[-`{-~]$/;
const ALNUM = /^[\p{L}\p{N}]$/u;

export type MarkType = 'link' | 'bold' | 'italic' | 'strike' | 'code';
/** Outer marks first: a link holds emphasis, code holds nothing. */
const MARK_ORDER: readonly MarkType[] = ['link', 'bold', 'italic', 'strike', 'code'];

export interface MdMark {
  type: MarkType;
  attrs?: { href: string };
}
export type MdInline = { type: 'text'; text: string; marks?: MdMark[] } | { type: 'hardBreak' };
export type ListKind = 'bullet' | 'ordered' | 'task';

export type NoteUnit =
  | { kind: 'paragraph'; content: MdInline[] }
  | { kind: 'heading'; level: number; content: MdInline[] }
  | {
      kind: 'item';
      list: ListKind;
      /** Nesting: 0 for a top-level item. */
      depth: number;
      /** Spaces before the marker when written. */
      indent: number;
      /** An ordered item's number (0 for other lists). */
      number: number;
      checked: boolean;
      content: MdInline[];
    }
  | { kind: 'quote'; units: NoteUnit[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'divider' }
  | { kind: 'image'; asset: string; alt: string }
  | { kind: 'sketch'; png: string; data: string; alt: string };

/** ProseMirror JSON (Tiptap's getJSON and setContent). */
export interface DocJSON {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocJSON[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

interface UnitMeta {
  /** A list item's marker as written: "-", "*", "+", "3.", "4)". */
  marker: string;
  /** The list the item is in (one Tiptap list), or -1. */
  group: number;
}

/** A note as read: its units with their source text and what lies between them. */
export interface NoteSource {
  units: NoteUnit[];
  sources: string[];
  /** seps[i] lies between unit i and unit i + 1. */
  seps: string[];
  /** Blank lines before the first unit and after the last, kept as they are. */
  lead: string;
  trail: string;
  keys: string[];
  meta: UnitMeta[];
  /** Each list's units, by group. */
  groups: number[][];
  /** A numbered list written with one number for every item ("1." each time), else null. */
  lazy: (number | null)[];
}

// -- reading ----------------------------------------------------------------------------------

interface Line {
  text: string;
  start: number;
  end: number;
}

function splitLines(md: string): Line[] {
  const out: Line[] = [];
  let start = 0;
  for (;;) {
    const nl = md.indexOf('\n', start);
    if (nl < 0) {
      out.push({ text: md.slice(start), start, end: md.length });
      return out;
    }
    out.push({ text: md.slice(start, nl), start, end: nl });
    start = nl + 1;
  }
}

const clean = (s: string) => (s.endsWith('\r') ? s.slice(0, -1) : s);
const isBlank = (s: string) => /^[ \t\r\f\v]*$/.test(s);
const width = (ws: string) => [...ws].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const DIVIDER = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const TASK = /^\[([ xX])\](?:[ \t]+(.*))?$/;

function isFence(text: string): RegExpExecArray | null {
  const m = FENCE.exec(text);
  // An info string with a backtick is not a fence (CommonMark).
  return m && !(m[2][0] === '`' && m[3].includes('`')) ? m : null;
}

interface LinkMatch {
  text: string;
  href: string;
  title: string | null;
  end: number;
}

/** A code span's closing run of exactly `n` backticks at or after `from`, or -1. */
function codeClose(s: string, from: number, n: number): number {
  let j = from;
  while (j < s.length) {
    if (s[j] !== '`') {
      j++;
      continue;
    }
    let r = 0;
    while (s[j + r] === '`') r++;
    if (r === n) return j;
    j += r;
  }
  return -1;
}

/** `[text](dest "title")` starting at the "[" at `i`. */
function matchLink(s: string, i: number): LinkMatch | null {
  if (s[i] !== '[') return null;
  let depth = 0;
  let j = i;
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') {
      j++;
      continue;
    }
    if (c === '`') {
      let r = 0;
      while (s[j + r] === '`') r++;
      const close = codeClose(s, j + r, r);
      if (close >= 0) j = close + r - 1;
      else j += r - 1;
      continue;
    }
    if (c === '[') depth++;
    else if (c === ']' && --depth === 0) break;
  }
  if (j >= s.length || s[j + 1] !== '(') return null;
  let k = j + 2;
  let href: string;
  if (s[k] === '<') {
    const close = s.indexOf('>', k);
    if (close < 0) return null;
    href = s.slice(k + 1, close);
    k = close + 1;
  } else {
    const start = k;
    while (k < s.length && !/[\s)]/.test(s[k])) {
      if (s[k] === '\\') k++;
      k++;
    }
    href = unescape(s.slice(start, k));
  }
  let title: string | null = null;
  const t = /^[ \t]+"((?:\\.|[^"\\])*)"/.exec(s.slice(k));
  if (t) {
    title = unescape(t[1]);
    k += t[0].length;
  }
  if (s[k] !== ')') return null;
  return { text: s.slice(i + 1, j), href, title, end: k + 1 };
}

function unescape(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

type Picture = Extract<NoteUnit, { kind: 'image' } | { kind: 'sketch' }>;

/** A line that is only a picture or a sketch of the note. */
function pictureLine(text: string): Picture | null {
  const line = text.trim();
  if (!line.startsWith('![')) return null;
  const m = matchLink(line, 1);
  if (!m || m.end !== line.length || !m.href.startsWith(ASSET_SCHEME)) return null;
  const asset = m.href.slice(ASSET_SCHEME.length);
  if (!UUID.test(asset)) return null;
  const alt = unescape(m.text);
  if (m.title === null) return { kind: 'image', asset, alt };
  const data = m.title.startsWith(SKETCH_SCHEME) ? m.title.slice(SKETCH_SCHEME.length) : '';
  return UUID.test(data) ? { kind: 'sketch', png: asset, data, alt } : null;
}

function startsBlock(text: string): boolean {
  return (
    isFence(text) !== null ||
    HEADING.test(text) ||
    DIVIDER.test(text) ||
    QUOTE.test(text) ||
    ITEM.test(text) ||
    pictureLine(text) !== null
  );
}

// -- inline -----------------------------------------------------------------------------------

/** The delimiter run at `i` opens `marks` up to the returned closer, or null. */
function matchEmphasis(
  s: string,
  i: number,
): { inner: string; end: number; marks: MdMark[] } | null {
  const c = s[i];
  let run = 0;
  while (s[i + run] === c) run++;
  // Only the start of a run opens.
  if (i > 0 && s[i - 1] === c) return null;
  let len: number;
  let marks: MdMark[];
  if (c === '~') {
    if (run !== 2) return null;
    len = 2;
    marks = [{ type: 'strike' }];
  } else if (run >= 3) {
    len = 3;
    marks = [{ type: 'bold' }, { type: 'italic' }];
  } else if (run === 2) {
    len = 2;
    marks = [{ type: 'bold' }];
  } else {
    len = 1;
    marks = [{ type: 'italic' }];
  }
  if (run !== len) return null;
  const after = s[i + len];
  if (after === undefined || /\s/.test(after)) return null;
  if (c === '_' && i > 0 && ALNUM.test(s[i - 1])) return null;
  let j = i + len;
  while (j < s.length) {
    const ch = s[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '`') {
      let r = 0;
      while (s[j + r] === '`') r++;
      const close = codeClose(s, j + r, r);
      j = close >= 0 ? close + r : j + r;
      continue;
    }
    if (ch !== c) {
      j++;
      continue;
    }
    let r = 0;
    while (s[j + r] === c) r++;
    const before = s[j - 1];
    const next = s[j + r];
    const closes =
      r === len &&
      j > i + len &&
      !/\s/.test(before) &&
      !(c === '_' && next !== undefined && ALNUM.test(next));
    if (closes) return { inner: s.slice(i + len, j), end: j + len, marks };
    j += r;
  }
  return null;
}

function pushText(out: MdInline[], text: string, marks: MdMark[]): void {
  if (!text) return;
  out.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
}

/** One line of inline Markdown as text runs. */
function parseInline(s: string, outer: MdMark[] = [], inLink = false): MdInline[] {
  const out: MdInline[] = [];
  let buf = '';
  const flush = () => {
    pushText(out, buf, outer);
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && PUNCT.test(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      let run = 0;
      while (s[i + run] === '`') run++;
      const close = codeClose(s, i + run, run);
      if (close >= 0) {
        flush();
        let code = s.slice(i + run, close);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
          code = code.slice(1, -1);
        }
        pushText(out, code, [...outer, { type: 'code' }]);
        i = close + run;
        continue;
      }
      buf += s.slice(i, i + run);
      i += run;
      continue;
    }
    if (c === '!' && s[i + 1] === '[') {
      // A picture that is not the note's own stays text, link and all.
      const m = matchLink(s, i + 1);
      if (m) {
        buf += s.slice(i, m.end);
        i = m.end;
        continue;
      }
    }
    if (c === '[' && !inLink) {
      const m = matchLink(s, i);
      if (m && SAFE_HREF.test(m.href) && m.title === null) {
        flush();
        out.push(
          ...parseInline(m.text, [...outer, { type: 'link', attrs: { href: m.href } }], true),
        );
        i = m.end;
        continue;
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      const em = matchEmphasis(s, i);
      if (em) {
        flush();
        out.push(...parseInline(em.inner, [...outer, ...em.marks], inLink));
        i = em.end;
        continue;
      }
      // The rest of an unmatched run is text too.
      let run = 0;
      while (s[i + run] === c) run++;
      buf += s.slice(i, i + run);
      i += run;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Lines of a paragraph as inline content with line breaks. */
function inlineLines(lines: string[]): MdInline[] {
  const out: MdInline[] = [];
  lines.forEach((line, k) => {
    if (k) out.push({ type: 'hardBreak' });
    out.push(...parseInline(line));
  });
  return norm(out);
}

function markKey(m: MdMark): string {
  return m.type === 'link' ? `link:${m.attrs?.href ?? ''}` : m.type;
}

function cleanMarks(marks: unknown): MdMark[] {
  if (!Array.isArray(marks)) return [];
  const out = new Map<MarkType, MdMark>();
  for (const raw of marks as { type?: unknown; attrs?: Record<string, unknown> }[]) {
    const type = raw?.type;
    if (typeof type !== 'string' || !(MARK_ORDER as readonly string[]).includes(type)) continue;
    if (type === 'link') {
      const href = raw.attrs?.href;
      if (typeof href === 'string' && SAFE_HREF.test(href))
        out.set('link', { type, attrs: { href } });
      continue;
    }
    out.set(type as MarkType, { type: type as MarkType });
  }
  return MARK_ORDER.flatMap((t) => (out.has(t) ? [out.get(t)!] : []));
}

/** Text runs merged where their marks agree, marks in a fixed order, empty runs dropped. */
function norm(content: MdInline[]): MdInline[] {
  const out: MdInline[] = [];
  for (const node of content) {
    if (node.type === 'hardBreak') {
      out.push({ type: 'hardBreak' });
      continue;
    }
    if (!node.text) continue;
    const marks = cleanMarks(node.marks);
    const prev = out.at(-1);
    if (
      prev?.type === 'text' &&
      (prev.marks ?? []).map(markKey).join() === marks.map(markKey).join()
    ) {
      prev.text += node.text;
      continue;
    }
    pushText(out, node.text, marks);
  }
  return out;
}

// -- the parser -------------------------------------------------------------------------------

interface Parsed {
  unit: NoteUnit;
  start: number;
  end: number;
  marker: string;
}

function parseUnits(md: string): Parsed[] {
  const lines = splitLines(md);
  const out: Parsed[] = [];
  // Open list items: the column their content starts at.
  let stack: number[] = [];
  let i = 0;
  const push = (unit: NoteUnit, first: number, last: number, marker = '') => {
    const start = lines[first].start;
    // Blank lines beyond one, in pairs, are empty paragraphs (written back as they were).
    const prev = out.at(-1);
    if (prev) {
      const gap = md.slice(prev.end, start);
      const breaks: number[] = [];
      for (let k = 0; k < gap.length; k++) if (gap[k] === '\n') breaks.push(prev.end + k);
      const empties = Math.floor((breaks.length - 2) / 2);
      for (let k = 1; k <= empties; k++) {
        const at = breaks[2 * k - 1] + 1;
        out.push({ unit: { kind: 'paragraph', content: [] }, start: at, end: at, marker: '' });
      }
      if (empties > 0 && unit.kind === 'item' && unit.depth > 0) {
        // An empty paragraph ends the list: the item starts a new one.
        unit.depth = 0;
        stack = [stack.at(-1)!];
      }
    }
    out.push({ unit, start, end: lines[last].end, marker });
  };
  while (i < lines.length) {
    const text = clean(lines[i].text);
    if (isBlank(text)) {
      i++;
      continue;
    }
    const fence = isFence(text);
    if (fence) {
      const ch = fence[2][0];
      const body: string[] = [];
      let j = i + 1;
      let closed = false;
      for (; j < lines.length; j++) {
        const close = FENCE_CLOSE.exec(clean(lines[j].text));
        if (close && close[1][0] === ch && close[1].length >= fence[2].length) {
          closed = true;
          break;
        }
        body.push(clean(lines[j].text));
      }
      const last = closed ? j : lines.length - 1;
      push({ kind: 'code', lang: fence[3].trim(), text: body.join('\n') }, i, last);
      stack = [];
      i = last + 1;
      continue;
    }
    const heading = HEADING.exec(text);
    if (heading) {
      push(
        { kind: 'heading', level: heading[1].length, content: inlineLines([heading[2] ?? '']) },
        i,
        i,
      );
      stack = [];
      i++;
      continue;
    }
    if (DIVIDER.test(text)) {
      push({ kind: 'divider' }, i, i);
      stack = [];
      i++;
      continue;
    }
    const picture = pictureLine(text);
    if (picture) {
      push(picture, i, i);
      stack = [];
      i++;
      continue;
    }
    if (QUOTE.test(text)) {
      const inner: string[] = [];
      let j = i;
      while (j < lines.length && QUOTE.test(clean(lines[j].text))) {
        inner.push(clean(lines[j].text).replace(/^ {0,3}> ?/, ''));
        j++;
      }
      push({ kind: 'quote', units: parseUnits(inner.join('\n')).map((p) => p.unit) }, i, j - 1);
      stack = [];
      i = j;
      continue;
    }
    const item = ITEM.exec(text);
    if (item) {
      const indent = width(item[1]);
      const marker = item[2];
      let content = item[3] ?? '';
      let list: ListKind = /\d/.test(marker) ? 'ordered' : 'bullet';
      let checked = false;
      if (list === 'bullet') {
        const task = TASK.exec(content);
        if (task) {
          list = 'task';
          checked = task[1] !== ' ';
          content = task[2] ?? '';
        }
      }
      while (stack.length && indent < stack.at(-1)!) stack.pop();
      const depth = stack.length;
      const contentIndent = indent + marker.length + 1;
      stack.push(contentIndent);
      const texts = [content];
      let j = i + 1;
      while (j < lines.length) {
        const next = clean(lines[j].text);
        const lead = /^[ \t]*/.exec(next)![0];
        if (isBlank(next) || startsBlock(next) || width(lead) < contentIndent) break;
        texts.push(next.slice(lead.length));
        j++;
      }
      push(
        {
          kind: 'item',
          list,
          depth,
          indent,
          number: list === 'ordered' ? parseInt(marker, 10) : 0,
          checked,
          content: inlineLines(texts),
        },
        i,
        j - 1,
        marker,
      );
      i = j;
      continue;
    }
    const texts = [text];
    let j = i + 1;
    while (j < lines.length) {
      const next = clean(lines[j].text);
      if (isBlank(next) || startsBlock(next)) break;
      texts.push(next);
      j++;
    }
    push({ kind: 'paragraph', content: inlineLines(texts) }, i, j - 1);
    stack = [];
    i = j;
  }
  return out;
}

/** Reads a note. */
export function parseNote(md: string): NoteSource {
  const parsed = parseUnits(md);
  const units = parsed.map((p) => p.unit);
  const { groups: groupOf } = layout(units);
  const groups: number[][] = [];
  groupOf.forEach((g, i) => {
    if (g >= 0) (groups[g] ??= []).push(i);
  });
  const lazy = groups.map((members) => {
    const numbers = members
      .map((i) => units[i])
      .filter((u) => u.kind === 'item' && u.list === 'ordered');
    if (numbers.length < 2) return null;
    const n = (numbers[0] as { number: number }).number;
    return numbers.every((u) => (u as { number: number }).number === n) ? n : null;
  });
  const empty = parsed.length === 0;
  return {
    units,
    sources: parsed.map((p) => md.slice(p.start, p.end)),
    seps: parsed.slice(1).map((p, k) => md.slice(parsed[k].end, p.start)),
    lead: empty ? '' : md.slice(0, parsed[0].start),
    trail: empty ? md : md.slice(parsed.at(-1)!.end),
    keys: units.map(keyOf),
    meta: parsed.map((p, i) => ({ marker: p.marker, group: groupOf[i] })),
    groups,
    lazy,
  };
}

/** The asset ids a note's pictures and sketches name, in order (a sketch: PNG, then strokes). */
export function noteAssets(md: string): string[] {
  const out: string[] = [];
  const walk = (units: NoteUnit[]) => {
    for (const u of units) {
      if (u.kind === 'image') out.push(u.asset);
      else if (u.kind === 'sketch') out.push(u.png, u.data);
      else if (u.kind === 'quote') walk(u.units);
    }
  };
  walk(parseNote(md).units);
  return out;
}

// -- units and the editor's document ----------------------------------------------------------

const LIST_TYPE: Record<ListKind, string> = {
  bullet: 'bulletList',
  ordered: 'orderedList',
  task: 'taskList',
};

function paragraphNode(content: MdInline[]): DocJSON {
  return content.length
    ? { type: 'paragraph', content: content as DocJSON[] }
    : { type: 'paragraph' };
}

/** The editor's nodes for units, and each unit's list (the index of its list node, or -1). */
function layout(units: NoteUnit[]): { nodes: DocJSON[]; groups: number[] } {
  const groups: number[] = units.map(() => -1);
  let next = 0;
  const list = (i: number, depth: number): [DocJSON, number] => {
    const first = units[i] as Extract<NoteUnit, { kind: 'item' }>;
    const g = next++;
    const items: DocJSON[] = [];
    while (i < units.length) {
      const u = units[i];
      if (u.kind !== 'item' || u.depth !== depth || u.list !== first.list) break;
      groups[i] = g;
      const node: DocJSON = {
        type: first.list === 'task' ? 'taskItem' : 'listItem',
        ...(first.list === 'task' ? { attrs: { checked: u.checked } } : {}),
        content: [paragraphNode(u.content)],
      };
      i++;
      while (i < units.length) {
        const child = units[i];
        if (child.kind !== 'item' || child.depth <= depth) break;
        const [nested, after] = list(i, child.depth);
        node.content!.push(nested);
        i = after;
      }
      items.push(node);
    }
    return [
      {
        type: LIST_TYPE[first.list],
        ...(first.list === 'ordered' ? { attrs: { start: first.number } } : {}),
        content: items,
      },
      i,
    ];
  };
  const nodes: DocJSON[] = [];
  let i = 0;
  while (i < units.length) {
    const u = units[i];
    if (u.kind === 'item') {
      const [node, after] = list(i, u.depth);
      nodes.push(node);
      i = after;
      continue;
    }
    nodes.push(unitNode(u));
    i++;
  }
  return { nodes, groups };
}

function unitNode(u: Exclude<NoteUnit, { kind: 'item' }>): DocJSON {
  switch (u.kind) {
    case 'paragraph':
      return paragraphNode(u.content);
    case 'heading':
      return {
        type: 'heading',
        attrs: { level: u.level },
        ...(u.content.length ? { content: u.content as DocJSON[] } : {}),
      };
    case 'quote': {
      const inner = layout(u.units).nodes;
      return { type: 'blockquote', content: inner.length ? inner : [{ type: 'paragraph' }] };
    }
    case 'code':
      return {
        type: 'codeBlock',
        attrs: { language: u.lang || null },
        ...(u.text ? { content: [{ type: 'text', text: u.text }] } : {}),
      };
    case 'divider':
      return { type: 'horizontalRule' };
    case 'image':
      return { type: 'noteImage', attrs: { asset: u.asset, alt: u.alt } };
    case 'sketch':
      return { type: 'sketch', attrs: { png: u.png, data: u.data, alt: u.alt } };
  }
}

/** The editor's document for a note. */
export function noteDoc(source: NoteSource | string): DocJSON {
  const units = typeof source === 'string' ? parseNote(source).units : source.units;
  const nodes = layout(units).nodes;
  return { type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] };
}

function inlineOf(node: DocJSON): MdInline[] {
  const out: MdInline[] = [];
  for (const c of node.content ?? []) {
    if (c.type === 'text' && typeof c.text === 'string') {
      out.push({ type: 'text', text: c.text, marks: cleanMarks(c.marks) });
    } else if (c.type === 'hardBreak') out.push({ type: 'hardBreak' });
  }
  return norm(out);
}

const plain = (node: DocJSON): string =>
  node.text ?? (node.content ?? []).map((c) => (c.type === 'hardBreak' ? '\n' : plain(c))).join('');

const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

interface Flat {
  units: NoteUnit[];
  groups: number[];
  next: number;
}

function flatten(nodes: DocJSON[], acc: Flat, depth = 0, indent = 0): void {
  const push = (u: NoteUnit, g = -1) => {
    acc.units.push(u);
    acc.groups.push(g);
  };
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph':
        push({ kind: 'paragraph', content: inlineOf(n) });
        break;
      case 'heading': {
        const level = Number(n.attrs?.level);
        push({
          kind: 'heading',
          level: Number.isInteger(level) ? Math.min(6, Math.max(1, level)) : 1,
          content: inlineOf(n),
        });
        break;
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        const list: ListKind =
          n.type === 'orderedList' ? 'ordered' : n.type === 'taskList' ? 'task' : 'bullet';
        const g = acc.next++;
        const raw = Number(n.attrs?.start);
        const start = list === 'ordered' && Number.isInteger(raw) && raw >= 0 ? raw : 1;
        (n.content ?? []).forEach((li, k) => {
          const number = list === 'ordered' ? start + k : 0;
          let content: MdInline[] = [];
          const nested: DocJSON[] = [];
          (li.content ?? []).forEach((c, ci) => {
            if (c.type.endsWith('List')) nested.push(c);
            else if (ci === 0) content = inlineOf(c);
            else content = norm([...content, { type: 'hardBreak' }, ...inlineOf(c)]);
          });
          push(
            {
              kind: 'item',
              list,
              depth,
              indent,
              number,
              checked: list === 'task' && li.attrs?.checked === true,
              content,
            },
            g,
          );
          const markerWidth = list === 'ordered' ? String(number).length + 1 : 1;
          flatten(nested, acc, depth + 1, indent + markerWidth + 1);
        });
        break;
      }
      case 'blockquote': {
        const inner: Flat = { units: [], groups: [], next: 0 };
        flatten(n.content ?? [], inner);
        push({ kind: 'quote', units: inner.units });
        break;
      }
      case 'codeBlock': {
        const lang = n.attrs?.language;
        push({ kind: 'code', lang: typeof lang === 'string' ? lang : '', text: plain(n) });
        break;
      }
      case 'horizontalRule':
        push({ kind: 'divider' });
        break;
      case 'noteImage': {
        const asset = n.attrs?.asset;
        if (isId(asset)) push({ kind: 'image', asset, alt: String(n.attrs?.alt ?? '') });
        break;
      }
      case 'sketch': {
        // A sketch not yet saved has no assets and no line.
        const png = n.attrs?.png;
        const data = n.attrs?.data;
        if (isId(png) && isId(data)) {
          push({ kind: 'sketch', png, data, alt: String(n.attrs?.alt ?? '') });
        }
        break;
      }
      default:
        if (n.content) flatten(n.content, acc, depth, indent);
    }
  }
}

function units(doc: DocJSON): Flat {
  const acc: Flat = { units: [], groups: [], next: 0 };
  flatten(doc.content ?? [], acc);
  // The empty line an editor keeps at the end is not part of the note.
  while (acc.units.length) {
    const last = acc.units.at(-1)!;
    if (last.kind !== 'paragraph' || last.content.length) break;
    acc.units.pop();
    acc.groups.pop();
  }
  return acc;
}

/** The units of an editor document. */
export function docUnits(doc: DocJSON): NoteUnit[] {
  return units(doc).units;
}

/** What a unit says, without how it was written (markers, numbers, indentation). */
function keyOf(u: NoteUnit): string {
  switch (u.kind) {
    case 'item':
      return JSON.stringify(['i', u.list, u.depth, u.list === 'task' && u.checked, u.content]);
    case 'paragraph':
      return JSON.stringify(['p', u.content]);
    case 'heading':
      return JSON.stringify(['h', u.level, u.content]);
    case 'quote':
      return JSON.stringify(['q', u.units.map(keyOf)]);
    case 'code':
      return JSON.stringify(['c', u.lang, u.text]);
    case 'divider':
      return '["d"]';
    case 'image':
      return JSON.stringify(['img', u.asset, u.alt]);
    case 'sketch':
      return JSON.stringify(['s', u.png, u.data, u.alt]);
  }
}

// -- writing ----------------------------------------------------------------------------------

type Run = Extract<MdInline, { type: 'text' }>;

const has = (run: Run, type: MarkType) => (run.marks ?? []).some((m) => m.type === type);
const hrefOf = (run: Run) => run.marks?.find((m) => m.type === 'link')?.attrs?.href ?? null;

function escapeText(s: string, prev: string, next: string, inLink: boolean): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const before = i ? s[i - 1] : prev;
    const after = i < s.length - 1 ? s[i + 1] : next;
    if (c === '*' || c === '`' || c === '[') out += `\\${c}`;
    else if (c === '\\') out += PUNCT.test(after) || after === '' ? '\\\\' : c;
    else if (c === ']' && inLink) out += '\\]';
    else if (c === '~') out += before === '~' || after === '~' ? '\\~' : c;
    else if (c === '_') out += ALNUM.test(before) && ALNUM.test(after) ? c : '\\_';
    else out += c;
  }
  return out;
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad =
    text.startsWith('`') ||
    text.endsWith('`') ||
    (text.length >= 2 && text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '')
      ? ' '
      : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

const DELIM: Record<'bold' | 'strike', string> = { bold: '**', strike: '~~' };

/** Runs with no link, written with emphasis markers; `prev` and `next` are the characters around. */
function emphasis(runs: Run[], prevOut: string, next: string, inLink: boolean): string {
  let out = '';
  const last = () => out.at(-1) ?? prevOut;
  let active: { type: MarkType; d: string }[] = [];
  let pendingWs = '';
  const kinds = (run: Run) =>
    (['bold', 'italic', 'strike'] as MarkType[]).filter((t) => has(run, t));
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    const want = kinds(run);
    let keep = 0;
    while (keep < active.length && want.includes(active[keep].type)) keep++;
    for (let q = active.length - 1; q >= keep; q--) out += active[q].d;
    active = active.slice(0, keep);
    out += pendingWs;
    pendingWs = '';
    let text = run.text;
    const code = has(run, 'code');
    const opening = want.filter((t) => !active.some((a) => a.type === t));
    if (opening.length && !code) {
      const lead = /^\s*/.exec(text)![0];
      out += lead;
      text = text.slice(lead.length);
      if (!text) continue;
    }
    for (const type of opening) {
      let d: string;
      if (type === 'italic') {
        // "_" does not open or close inside a word: such a span uses "*".
        let end = r;
        while (end + 1 < runs.length && has(runs[end + 1], 'italic')) end++;
        const after = runs[end + 1]?.text[0] ?? next;
        d = ALNUM.test(last()) || ALNUM.test(after) ? '*' : '_';
      } else d = DELIM[type as 'bold' | 'strike'];
      out += d;
      active.push({ type, d });
    }
    if (code) {
      out += codeSpan(text);
      continue;
    }
    const trail = /\s*$/.exec(text)![0];
    const body = text.slice(0, text.length - trail.length);
    const following = runs[r + 1];
    const same = following && kinds(following).join() === want.join() && !has(following, 'code');
    const after = trail
      ? ' '
      : same
        ? (following.text[0] ?? '')
        : r === runs.length - 1 && !active.length
          ? next
          : '*';
    out += escapeText(body, last(), after, inLink);
    pendingWs = trail;
  }
  for (let q = active.length - 1; q >= 0; q--) out += active[q].d;
  return out + pendingWs;
}

function destination(href: string): string {
  if (/[\s<>]/.test(href)) return `<${href.replace(/[<>]/g, encodeURIComponent)}>`;
  return href.replace(/[()\\]/g, (c) => `\\${c}`);
}

/** One line of runs as inline Markdown. */
function inlineText(runs: Run[], prevOut = '', inLink = false): string {
  let out = '';
  let k = 0;
  while (k < runs.length) {
    const href = inLink ? null : hrefOf(runs[k]);
    let e = k;
    if (href !== null) {
      while (e < runs.length && hrefOf(runs[e]) === href) e++;
      const inner = runs
        .slice(k, e)
        .map((run) => ({ ...run, marks: run.marks?.filter((m) => m.type !== 'link') }));
      out += `[${inlineText(inner, '[', true)}](${destination(href)})`;
    } else {
      while (e < runs.length && (inLink || hrefOf(runs[e]) === null)) e++;
      out += emphasis(runs.slice(k, e), out.at(-1) ?? prevOut, e < runs.length ? '[' : '', inLink);
    }
    k = e;
  }
  return out;
}

/** Inline content as lines (split at line breaks). */
function lines(content: MdInline[]): string[] {
  const out: Run[][] = [[]];
  for (const node of content) {
    if (node.type === 'hardBreak') out.push([]);
    else out.at(-1)!.push(node);
  }
  return out.map((runs) => inlineText(runs));
}

/** A line that would read as a block's start gets a backslash before its marker. */
function escapeLineStart(line: string): string {
  const [, ws, rest] = /^([ \t]*)([\s\S]*)$/.exec(line)!;
  if (
    /^#{1,6}(?:[ \t]|$)/.test(rest) ||
    /^[-+](?:[ \t]|$)/.test(rest) ||
    /^-[ \t]*-[ \t]*-[- \t]*$/.test(rest) ||
    rest.startsWith('>')
  ) {
    return `${ws}\\${rest}`;
  }
  const n = /^(\d{1,9})([.)])(?:[ \t]|$)/.exec(rest);
  return n ? `${ws}${n[1]}\\${rest.slice(n[1].length)}` : line;
}

const escapeAlt = (alt: string) => alt.replace(/[\\[\]]/g, (c) => `\\${c}`);

interface ItemStyle {
  /** "-", "*" or "+" for bullets and to-dos; "." or ")" after a number. */
  marker?: string;
  number?: number;
}

function unitText(u: NoteUnit, style: ItemStyle = {}): string {
  switch (u.kind) {
    case 'paragraph':
      return u.content.length ? lines(u.content).map(escapeLineStart).join('\n') : '';
    case 'heading': {
      const text = lines(u.content).join(' ');
      return `${'#'.repeat(u.level)}${text ? ` ${text}` : ''}`;
    }
    case 'item': {
      const marker =
        u.list === 'ordered'
          ? `${style.number ?? u.number}${style.marker ?? '.'}`
          : (style.marker ?? '-');
      const box = u.list === 'task' ? (u.checked ? '[x]' : '[ ]') : '';
      const [first = '', ...rest] = u.content.length ? lines(u.content) : [''];
      const head = [marker, box, first ? escapeLineStart(first) : ''].filter(Boolean).join(' ');
      const cont = ' '.repeat(u.indent + marker.length + 1);
      return [' '.repeat(u.indent) + head, ...rest.map((l) => cont + escapeLineStart(l))].join(
        '\n',
      );
    }
    case 'quote':
      return writeUnits(u.units)
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
    case 'code': {
      const longest = Math.max(
        2,
        ...(u.text.match(/^ {0,3}`{3,}/gm) ?? []).map((r) => r.trim().length),
      );
      const fence = '`'.repeat(longest + 1);
      return `${fence}${u.lang}\n${u.text ? `${u.text}\n` : ''}${fence}`;
    }
    case 'divider':
      return '---';
    case 'image':
      return `![${escapeAlt(u.alt)}](${ASSET_SCHEME}${u.asset})`;
    case 'sketch':
      return `![${escapeAlt(u.alt)}](${ASSET_SCHEME}${u.png} "${SKETCH_SCHEME}${u.data}")`;
  }
}

const canonicalSep = (a: NoteUnit, b: NoteUnit) =>
  a.kind === 'item' && b.kind === 'item' ? '\n' : '\n\n';

/** Units written from nothing, one after the other. */
function writeUnits(list: NoteUnit[]): string {
  return list.map((u, i) => (i ? canonicalSep(list[i - 1], u) : '') + unitText(u)).join('');
}

/** True when `a`, `sep` and `b` read back as the units of `a` and then those of `b`. */
function joins(a: string, sep: string, b: string): boolean {
  const kinds = (md: string) => parseUnits(md).map((p) => p.unit.kind);
  const both = kinds(a + sep + b);
  const apart = [...kinds(a), ...kinds(b)];
  return both.length === apart.length && both.every((k, i) => k === apart[i]);
}

interface Match {
  orig: number;
  /** Unchanged: the source is copied. Otherwise the unit took this one's place. */
  same: boolean;
}

/** Which old unit each new unit is: the longest common run of unchanged units, then the units
 * in between paired in order. */
function align(old: string[], neu: string[]): (Match | null)[] {
  const out: (Match | null)[] = neu.map(() => null);
  let p = 0;
  while (p < old.length && p < neu.length && old[p] === neu[p]) {
    out[p] = { orig: p, same: true };
    p++;
  }
  let s = 0;
  while (s < old.length - p && s < neu.length - p && old.at(-1 - s) === neu.at(-1 - s)) {
    out[neu.length - 1 - s] = { orig: old.length - 1 - s, same: true };
    s++;
  }
  const a = old.slice(p, old.length - s);
  const b = neu.slice(p, neu.length - s);
  const anchors: [number, number][] = [];
  if (a.length && b.length && a.length * b.length <= 1_000_000) {
    const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        anchors.push([i, j]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
  }
  for (const [i, j] of anchors) out[p + j] = { orig: p + i, same: true };
  // Between anchors, a changed unit takes the place of the old one there.
  let oi = 0;
  let nj = 0;
  for (const [i, j] of [...anchors, [a.length, b.length] as [number, number]]) {
    const n = Math.min(i - oi, j - nj);
    for (let k = 0; k < n; k++) out[p + nj + k] = { orig: p + oi + k, same: false };
    oi = i + 1;
    nj = j + 1;
  }
  return out;
}

/**
 * The note for an editor document: unchanged units as they were written in `base`, changed and
 * new ones in the notebook's Markdown. A document that shows `base` unchanged writes `base`.
 */
export function writeNote(doc: DocJSON, base: NoteSource): string {
  const flat = units(doc);
  const list = flat.units;
  if (!list.length) return base.lead + base.trail;
  const keys = list.map(keyOf);
  const match = align(base.keys, keys);

  // A numbered list is renumbered only when its items changed.
  const groupInfo = new Map<number, { changed: boolean; lazy: number | null }>();
  flat.groups.forEach((g) => {
    if (g < 0 || groupInfo.has(g)) return;
    const members = flat.groups.flatMap((x, k) => (x === g ? [k] : []));
    const origs = members.map((k) => match[k]);
    const baseGroup = origs.find((m) => m)?.orig;
    const group = baseGroup === undefined ? -1 : base.meta[baseGroup].group;
    const old = group >= 0 ? base.groups[group] : [];
    const changed =
      origs.some((m) => !m?.same) ||
      old.length !== members.length ||
      origs.some((m, k) => m!.orig !== old[k]);
    groupInfo.set(g, { changed, lazy: group >= 0 ? base.lazy[group] : null });
  });

  const texts = list.map((u, j) => {
    const m = match[j];
    const info = groupInfo.get(flat.groups[j]);
    if (m?.same) {
      const source = base.sources[m.orig];
      if (u.kind !== 'item' || u.list !== 'ordered' || !info?.changed) return source;
      const was = base.units[m.orig] as { number: number };
      const want = info.lazy ?? u.number;
      return was.number === want ? source : source.replace(/^(\s*)\d+/, `$1${want}`);
    }
    const style: ItemStyle = {};
    if (u.kind === 'item') {
      const was = m ? base.units[m.orig] : null;
      const marker = m ? base.meta[m.orig].marker : '';
      if (was?.kind === 'item' && (was.list === 'ordered') === (u.list === 'ordered') && marker) {
        style.marker = u.list === 'ordered' ? marker.slice(-1) : marker;
      }
      if (u.list === 'ordered') style.number = info?.lazy ?? u.number;
    }
    return unitText(u, style);
  });

  let out = texts[0];
  for (let j = 1; j < list.length; j++) {
    const a = match[j - 1];
    const b = match[j];
    let sep =
      a && b && b.orig === a.orig + 1 ? base.seps[a.orig] : canonicalSep(list[j - 1], list[j]);
    const checked = !(a?.same && b?.same) && texts[j - 1] && texts[j];
    if (checked && !joins(texts[j - 1], sep, texts[j])) sep = '\n\n';
    out += sep + texts[j];
  }
  return base.lead + out + base.trail;
}

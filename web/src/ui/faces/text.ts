// The words a face shows, and how many lines they take before anything renders (07 §7: card
// heights are known before images load). Lines are counted from characters at a width per
// character set a little wide for each type, so a line is never counted short; every block then
// gets that many lines' height and clamps to it, so what renders is exactly what was counted.
import type { Row } from '@saver/extension/sync/merge';
import { excerpt } from '@/ui/library/format';
import { faceKind } from './ids';

/** Average character widths in px for the faces' type (a little wide on purpose). */
export const CHAR = {
  /** Newsreader italic 13 px: note snippets. */
  note: 6.5,
  /** Newsreader 15 px: notepad lines. */
  paper: 7.4,
  /** Newsreader 17 px medium: a notepad's heading. */
  heading: 8.6,
  /** Newsreader italic 16 px: placard titles. */
  placardTitle: 7.7,
  /** Instrument Sans 11.5 px: placard descriptions. */
  desc: 6.2,
  /** Instrument Sans 13 px medium: glass and plain captions. */
  caption: 7.1,
  /** Newsreader 18 px: editorial text. */
  editorial: 8.8,
  /** Newsreader 14 px: journal lines. */
  journal: 7,
  /** The cursive stack at 16 px: sticky notes. */
  cursive: 8.4,
  /** Newsreader italic 12.5 px: postcards. */
  postcard: 6.4,
  /** Instrument Sans 14 px semibold: ticket titles. */
  ticket: 7.8,
} as const;

/** Lines `text` takes in `px` at `char` px a character, between 1 and `max`. */
export function lineCount(text: string, px: number, char: number, max: number, lead = 0): number {
  if (max <= 0) return 0;
  const perLine = Math.max(4, Math.floor(Math.max(24, px) / char));
  const chars = text.length + Math.ceil(lead / char);
  return Math.max(1, Math.min(max, Math.ceil(chars / perLine)));
}

/** The note's Markdown, or null when there is none. */
export function noteOf(item: Row): string | null {
  return typeof item.body_md === 'string' && item.body_md.trim() ? item.body_md : null;
}

/**
 * The note's first words for a card (R-20): every item with a note, except notes and ideas,
 * whose face is their text already (they never repeat it).
 */
export function noteSnippet(item: Row): string | null {
  const kind = faceKind(item);
  if (kind === 'note' || kind === 'text') return null;
  const body = noteOf(item);
  if (!body) return null;
  return excerpt(body, 160) || null;
}

/** The pen glyph's room at the head of a snippet's first line, in px. */
export const PEN = 17;

/** A note line as a notepad, journal or sticky shows it: text or a to-do. */
export interface NoteLine {
  kind: 'text' | 'todo';
  done: boolean;
  text: string;
}

const INLINE = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * A note's Markdown as the lines a paper face shows: to-dos keep their box, list items their
 * bullet, headings and quotes their words; code and blank lines go. At most `max` lines.
 */
export function noteLines(md: string, max = 40): NoteLine[] {
  const out: NoteLine[] = [];
  let fence = false;
  for (const raw of md.split('\n')) {
    if (/^\s*```/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const todo = /^\s*[-*+]\s+\[([ xX])\]\s*(.*)$/.exec(raw);
    if (todo) {
      const text = INLINE(todo[2]);
      if (text) out.push({ kind: 'todo', done: todo[1] !== ' ', text });
    } else {
      const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(raw);
      const body = bullet ? `• ${bullet[1]}` : raw.replace(/^\s*(?:#{1,6}|>)\s*/, '');
      const text = INLINE(body);
      if (text && !/^[-*_]{3,}$/.test(text)) out.push({ kind: 'text', done: false, text });
    }
    if (out.length >= max) break;
  }
  return out;
}

/** The room a to-do's box takes at the head of its line, in px. */
export const TODO_BOX = 18;

/** Lines of `lines` at `px`, at most `max` in all; with each block's own count. */
export function paperLines(
  lines: NoteLine[],
  px: number,
  char: number,
  max: number,
): { blocks: { line: NoteLine; lines: number }[]; total: number; cut: boolean } {
  const blocks: { line: NoteLine; lines: number }[] = [];
  let total = 0;
  let cut = false;
  for (const line of lines) {
    const room = max - total;
    if (room <= 0) {
      cut = true;
      break;
    }
    const want = lineCount(line.text, px - (line.kind === 'todo' ? TODO_BOX : 0), char, 99);
    const n = Math.min(want, room);
    if (n < want) cut = true;
    blocks.push({ line, lines: n });
    total += n;
  }
  return { blocks, total, cut };
}

/** A steady hash of an id, for a sticky's color and tilt (the same everywhere). */
export function idHash(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export const STICKY_COLORS = ['lemon', 'lime', 'peach', 'sky'] as const;
export type StickyColor = (typeof STICKY_COLORS)[number];

/** A sticky note's color, from its item's id. */
export const stickyColor = (id: string): StickyColor =>
  STICKY_COLORS[idHash(id) % STICKY_COLORS.length];

/** A sticky note's tilt in degrees, −1.5 to 1.5, from its item's id. */
export function stickyTilt(id: string): number {
  const step = (idHash(`${id}:tilt`) % 7) - 3; // −3…3
  return step * 0.5;
}

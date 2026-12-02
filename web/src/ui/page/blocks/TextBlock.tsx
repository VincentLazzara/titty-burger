// A text block on a collection page (WP-10.15, ADR-0013 §3 `text`; the user, 2026-11-07: "a
// Notion editor inside it"): one paragraph edited in place (editor/RichText.tsx: "/" menu,
// Markdown shortcuts, floating toolbar, Enter and Backspace across blocks) in its style: title,
// subtitle, heading, strong, body, caption, quote, callout (with its emoji), to-do (its box ticks
// `checked`), bulleted or numbered item (numbers count each run). The block's own color and
// alignment are props; colors that are tones follow the page's light or dark colors. A list item
// nests by its `indent` (E2, 2026-11-29: pasted notes keep their nesting; Tab nests an item).
// `renderDoc` draws a doc read-only, for places that show text without editing it.
import { Check } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/kit/popover';
import { usePage } from '../context';
import { HEX, SAFE_HREF, textTone, washTone } from '../editor/extensions';
import { indentOf } from '../editor/actions';
import { RichText } from '../editor/RichText';
import { TEXT_STYLES, type TextStyle } from '../inspector/inserts';
import type { BlockProps } from './registry';
import { Tip } from '@/ui/kit/popover';
import '@/styles/page_text.css';

type PMNode = {
  type?: unknown;
  text?: unknown;
  marks?: unknown;
  content?: unknown;
  attrs?: unknown;
};

export function textStyle(props: Record<string, unknown>): TextStyle {
  return (TEXT_STYLES as readonly unknown[]).includes(props.style)
    ? (props.style as TextStyle)
    : 'body';
}

/** The plain text of a one-block document. */
export function docText(doc: unknown): string {
  const node = doc as PMNode | null;
  if (!node || typeof node !== 'object') return '';
  if (typeof node.text === 'string') return node.text;
  return Array.isArray(node.content) ? node.content.map(docText).join('') : '';
}

function attr(mark: PMNode, key: string): unknown {
  const attrs = mark.attrs as Record<string, unknown> | undefined;
  return attrs && typeof attrs === 'object' ? attrs[key] : undefined;
}

function inline(node: PMNode, key: number): ReactNode {
  if (node.type === 'hardBreak') return <br key={key} />;
  if (typeof node.text !== 'string') return null;
  let out: ReactNode = node.text;
  const marks = Array.isArray(node.marks) ? (node.marks as PMNode[]) : [];
  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
        out = <strong>{out}</strong>;
        break;
      case 'italic':
        out = <em>{out}</em>;
        break;
      case 'strike':
        out = <s>{out}</s>;
        break;
      case 'code':
        out = <code className="page-code">{out}</code>;
        break;
      case 'highlight': {
        const color = attr(mark, 'color');
        const wash = washTone(color);
        out = (
          <mark
            className="page-highlight"
            data-wash={wash ?? undefined}
            style={
              !wash && typeof color === 'string' && HEX.test(color)
                ? { background: color }
                : undefined
            }
          >
            {out}
          </mark>
        );
        break;
      }
      case 'textStyle': {
        const color = attr(mark, 'color');
        const tone = textTone(color);
        if (tone) out = <span data-tone={tone}>{out}</span>;
        else if (typeof color === 'string' && HEX.test(color))
          out = <span style={{ color }}>{out}</span>;
        break;
      }
      case 'link': {
        const href = attr(mark, 'href');
        if (typeof href === 'string' && SAFE_HREF.test(href)) {
          out = (
            <a href={href} target="_blank" rel="noopener noreferrer" className="page-link-text">
              {out}
            </a>
          );
        }
        break;
      }
    }
  }
  return <span key={key}>{out}</span>;
}

/** A one-block document's inline content, as React (read-only). */
export function renderDoc(doc: unknown): ReactNode[] {
  const node = doc as PMNode | null;
  const content = node && Array.isArray(node.content) ? (node.content as PMNode[]) : [];
  return content.map((n, i) => inline(n, i));
}

/** Callout emojis to pick from: signposts for notes, plans and places. */
const EMOJIS = [
  '💡',
  '📌',
  '⭐',
  '✨',
  '🔥',
  '❤️',
  '✅',
  '⚠️',
  '❗',
  '❓',
  '📝',
  '📎',
  '🧭',
  '🗺️',
  '✈️',
  '🏠',
  '🛒',
  '🎨',
  '📷',
  '🎁',
  '☕',
  '🍽️',
  '🌿',
  '🌙',
];

function EmojiButton({ value, onPick }: { value: string; onPick(emoji: string): void }) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label={t('page.text.emoji')}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="page-callout-emoji pressable"
            aria-label={t('page.text.emoji')}
          >
            <motion.span
              key={value}
              className="block"
              initial={reduce ? false : { scale: 0.6, rotate: -12 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 520, damping: 18 }}
              aria-hidden
            >
              {value}
            </motion.span>
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="start" className="w-[244px] p-2">
        <div className="grid grid-cols-6 gap-0.5" role="group" aria-label={t('page.text.emoji')}>
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              className="page-emoji-choice"
              aria-pressed={e === value}
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function TextBlock({ block, page, index, parent }: BlockProps) {
  const { run } = usePage();
  const style = textStyle(block.props);
  const props = block.props;
  const align = props.align === 'center' || props.align === 'right' ? props.align : undefined;
  const hex = typeof props.color === 'string' && HEX.test(props.color) ? props.color : undefined;
  const tone = textTone(hex);
  const indent = indentOf(props);
  const css: CSSProperties = {
    textAlign: align,
    color: tone ? undefined : hex,
    ...(indent ? ({ '--indent': indent } as CSSProperties) : {}),
  };
  const editor = (
    <RichText
      block={block}
      style={style}
      index={index}
      parent={parent}
      className={cn(
        'page-text-edit min-w-0 flex-1',
        style === 'todo' && props.checked === true && 'page-todo-done',
      )}
    />
  );
  // The editor keeps its place in the tree whatever the style, so turning a block into another
  // style never remounts it (the caret stays).
  let lead: ReactNode = null;
  let gap = 'gap-2.5';
  switch (style) {
    case 'todo': {
      const checked = props.checked === true;
      lead = (
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={t('page.text.todo')}
          onClick={() => void run((ed) => ed.updateBlock(block.id, { checked: !checked }))}
          className="page-todo-box"
        >
          <Check className="size-3" strokeWidth={3.2} aria-hidden />
        </button>
      );
      break;
    }
    case 'bullet':
      lead = <span className="page-bullet" aria-hidden />;
      break;
    case 'number':
      gap = 'gap-2';
      lead = (
        <span className="page-number tabular-nums" aria-hidden>
          {`${page.numbers.get(block.id) ?? 1}.`}
        </span>
      );
      break;
    case 'callout':
      gap = 'gap-3';
      lead = (
        <EmojiButton
          value={typeof props.emoji === 'string' && props.emoji ? props.emoji : '💡'}
          onPick={(emoji) => void run((ed) => ed.updateBlock(block.id, { emoji }))}
        />
      );
      break;
  }
  const inner = (
    <div className={cn('flex items-start', lead !== null && gap)}>
      {lead}
      {editor}
    </div>
  );
  return (
    <div
      data-block-kind="text"
      data-style={style}
      data-text-block={block.id}
      data-tone={tone ?? undefined}
      data-align={align}
      data-indent={indent || undefined}
      className={cn('page-text', `page-text-${style}`)}
      style={css}
    >
      {inner}
    </div>
  );
}

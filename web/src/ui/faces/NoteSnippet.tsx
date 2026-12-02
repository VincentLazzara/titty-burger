// The first words of the user's note on a card (R-20, F7): a pen glyph and Newsreader italic in
// the ink color, never the page description's place or style (LIB-15). Its lines are counted
// before it renders (layout.ts), and it holds exactly that many.
import { PenLine } from 'lucide-react';
import type { CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { SNIPPET, type Snippet } from './layout';

export function NoteSnippet({
  snippet,
  tone = 'inherit',
  className,
  style,
}: {
  snippet: Snippet;
  /** `inherit`: the face's ink; `light`: white words on glass; `paper`: the paper's ink. */
  tone?: 'inherit' | 'light' | 'paper';
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <p
      data-note-snippet=""
      aria-label={t('face.note', { text: snippet.text })}
      className={cn(
        'note-snippet font-display text-[13px] leading-[18px] break-words italic',
        tone !== 'inherit' && `note-snippet--${tone}`,
        className,
      )}
      style={{
        height: snippet.lines * SNIPPET.line,
        display: '-webkit-box',
        WebkitBoxOrient: 'vertical',
        WebkitLineClamp: snippet.lines,
        overflow: 'hidden',
        ...style,
      }}
    >
      <PenLine
        aria-hidden
        className="mr-[5px] mb-[2px] inline size-3 align-middle opacity-70"
        strokeWidth={2}
      />
      <span aria-hidden>{snippet.text}</span>
    </p>
  );
}

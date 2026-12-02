// Text edited where it is shown (WP-10.15): the page title, row titles and subtitles, tab names.
// A textarea over an invisible copy of its text, so it grows with what is typed and wraps like a
// heading. Return or leaving it saves; Escape puts the old text back. Saving the same text, or
// nothing where a value is required, does nothing.
//
// `overlay` draws something in the same cell over the text (the page title's styled copy,
// TitleDisplay.tsx); `style` reaches both the text and its copy, so they wrap alike.
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';

export interface InlineTextProps {
  value: string;
  onCommit(value: string): void;
  placeholder?: string;
  /** Empty text is not saved (a collection needs a name). */
  required?: boolean;
  maxLength?: number;
  autoFocus?: boolean;
  className?: string;
  /** Classes of the wrapper (layout). */
  wrapClassName?: string;
  'aria-label': string;
  onFocus?(): void;
  onBlur?(): void;
  /** Stops at this many lines in view (tab names: 1). */
  singleLine?: boolean;
  /** Inline style of the text (and its sizing copy). */
  style?: CSSProperties;
  /** Drawn over the text in the same grid cell, from the text as it stands. */
  overlay?: (text: string) => ReactNode;
}

export const InlineText = forwardRef<HTMLTextAreaElement, InlineTextProps>(function InlineText(
  {
    value,
    onCommit,
    placeholder,
    required,
    maxLength = 200,
    autoFocus,
    className,
    wrapClassName,
    onFocus,
    onBlur,
    singleLine,
    style,
    overlay,
    ...aria
  },
  ref,
) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => area.current!, []);
  // A new value from elsewhere (a sync, an undo) shows unless the user is typing.
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  useEffect(() => {
    if (!autoFocus) return;
    const el = area.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  }, [autoFocus]);

  const commit = () => {
    const next = draft.replace(/\s+/g, ' ').trim();
    if (required && !next) {
      setDraft(value);
      return;
    }
    if (next !== value.trim()) onCommit(next);
    else setDraft(value);
  };

  return (
    <span className={cn('inline-text relative inline-grid max-w-full align-top', wrapClassName)}>
      <span
        aria-hidden
        className={cn(
          'invisible col-start-1 row-start-1 break-words whitespace-pre-wrap',
          singleLine && 'whitespace-pre',
          className,
        )}
        style={style}
      >
        {(draft || placeholder || ' ') + ' '}
      </span>
      <textarea
        ref={area}
        rows={1}
        cols={1}
        value={draft}
        maxLength={maxLength}
        placeholder={placeholder}
        spellCheck={false}
        aria-label={aria['aria-label']}
        onChange={(e) => setDraft(e.target.value.replace(/\n/g, ' '))}
        onFocus={() => {
          editing.current = true;
          onFocus?.();
        }}
        onBlur={() => {
          editing.current = false;
          commit();
          onBlur?.();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(value);
            editing.current = false;
            // Blur after the old text is back, so nothing is saved.
            const el = e.currentTarget;
            requestAnimationFrame(() => el.blur());
          }
        }}
        className={cn(
          'col-start-1 row-start-1 m-0 block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-inherit outline-none placeholder:text-muted/70',
          'rounded-md transition-[background-color,box-shadow] duration-(--dur-fast) hover:bg-ink/[0.035] focus:bg-ink/[0.045] focus:shadow-[0_0_0_4px_color-mix(in_srgb,var(--ink)_4.5%,transparent)]',
          className,
        )}
        style={style}
      />
      {overlay?.(draft)}
    </span>
  );
});

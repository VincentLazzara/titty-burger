// One segmented control (R-58, C2): a radio group whose checked option sits on a pill that slides
// to the next choice (Motion `layoutId`, --dur on --ease-out). Arrow keys move and choose, Home and
// End jump to the ends; only the checked option is in the Tab order. Under reduced motion the pill
// jumps instead of sliding. An option with an icon shows the icon alone, its label in a Tip.
import { LayoutGroup, motion, useReducedMotionConfig } from 'motion/react';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { DUR, EASE_OUT } from './motion';
import { Tip } from './popover';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  /** Shown instead of the label, which becomes its name and tooltip. */
  icon?: ReactNode;
}

const NEXT: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** The option a key moves to from `at` among `n`, or null for a key the group ignores. */
export function segmentedTarget(key: string, at: number, n: number): number | null {
  if (n === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  const step = NEXT[key];
  return step ? (at + step + n) % n : null;
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  size = 'md',
  className,
}: {
  value: T;
  onChange(value: T): void;
  options: SegmentedOption<T>[];
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const id = useId();
  const reduce = useReducedMotionConfig();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const checked = options.findIndex((o) => o.value === value);
  const at = Math.max(0, checked);
  const onKey = (e: KeyboardEvent) => {
    const next = segmentedTarget(e.key, at, options.length);
    if (next === null) return;
    e.preventDefault();
    if (next !== checked) onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <LayoutGroup id={id}>
      <div
        role="radiogroup"
        aria-label={label}
        onKeyDown={onKey}
        className={cn(
          'relative inline-flex max-w-full items-center gap-0.5 rounded-full bg-ink/[0.055] p-[3px]',
          className,
        )}
      >
        {options.map((o, i) => {
          const on = i === checked;
          const button = (
            <button
              key={o.value}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on || (checked < 0 && i === 0) ? 0 : -1}
              onClick={() => {
                if (!on) onChange(o.value);
              }}
              className={cn(
                'relative isolate inline-flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium text-muted outline-none transition-[color,transform] duration-(--dur-fast) ease-(--ease-out) hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/70 active:scale-[0.97] motion-reduce:active:scale-100',
                size === 'sm' ? 'h-6 px-2.5 text-[12px]' : 'h-7 px-3 text-[12.5px]',
                o.icon !== undefined && (size === 'sm' ? 'px-1.5' : 'px-2'),
                on && 'text-ink',
              )}
            >
              {on && (
                <motion.span
                  aria-hidden
                  data-seg-pill={reduce ? 'still' : 'slide'}
                  layoutId={reduce ? undefined : 'seg-pill'}
                  transition={{ duration: DUR, ease: EASE_OUT }}
                  className="absolute inset-0 -z-10 rounded-full bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.05)]"
                />
              )}
              {o.icon !== undefined ? (
                <>
                  {o.icon}
                  <span className="sr-only">{o.label}</span>
                </>
              ) : (
                <span className="truncate">{o.label}</span>
              )}
              {o.count !== undefined && (
                <span className="font-mono text-[10.5px] tabular-nums text-muted">{o.count}</span>
              )}
            </button>
          );
          return o.icon !== undefined ? (
            <Tip key={o.value} label={o.label}>
              {button}
            </Tip>
          ) : (
            button
          );
        })}
      </div>
    </LayoutGroup>
  );
}

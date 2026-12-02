import { Popover as P, Tooltip as T } from 'radix-ui';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';
import { TIP_WORDS, words } from '@/messages/copy_rules';

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;

interface PanelLabels {
  titleId: string;
  descriptionId: string;
  setTitle: (on: boolean) => void;
  setDescription: (on: boolean) => void;
}
const Labels = createContext<PanelLabels | null>(null);

/**
 * A compact panel, as the Base UI / coss-ui Popover the user pointed at (2026-12-01): a title,
 * one short line, then labelled fields. A PopoverTitle names it and a PopoverDescription
 * describes it for a screen reader; a caller's own aria-label or className wins.
 */
export function PopoverContent({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof P.Content>) {
  const titleId = useId();
  const descriptionId = useId();
  const [hasTitle, setTitle] = useState(false);
  const [hasDescription, setDescription] = useState(false);
  const labels = useMemo(
    () => ({ titleId, descriptionId, setTitle, setDescription }),
    [titleId, descriptionId],
  );
  return (
    <P.Portal>
      <P.Content
        sideOffset={8}
        aria-labelledby={hasTitle && !props['aria-label'] ? titleId : undefined}
        aria-describedby={hasDescription ? descriptionId : undefined}
        className={cn(
          'pop-in z-[60] w-64 rounded-xl border border-line/70 bg-surface p-3 text-[13px] text-ink shadow-(--panel-shadow) outline-none',
          className,
        )}
        {...props}
      >
        <Labels.Provider value={labels}>{children}</Labels.Provider>
      </P.Content>
    </P.Portal>
  );
}

/** The panel's name: a few words. */
export function PopoverTitle({ className, ...props }: ComponentPropsWithoutRef<'h2'>) {
  const labels = useContext(Labels);
  useLayoutEffect(() => {
    labels?.setTitle(true);
    return () => labels?.setTitle(false);
  }, [labels]);
  return (
    <h2
      id={labels?.titleId}
      className={cn('text-[13px] leading-5 font-semibold text-ink', className)}
      {...props}
    />
  );
}

/** One short line under the title (copy rule: one sentence, ten words at most). */
export function PopoverDescription({ className, ...props }: ComponentPropsWithoutRef<'p'>) {
  const labels = useContext(Labels);
  useLayoutEffect(() => {
    labels?.setDescription(true);
    return () => labels?.setDescription(false);
  }, [labels]);
  return (
    <p
      id={labels?.descriptionId}
      className={cn('text-[12.5px] leading-[18px] text-muted', className)}
      {...props}
    />
  );
}

/** Radix sizes the arrow with a ResizeObserver; jsdom has none, so a test without one gets none. */
const canPlaceArrow = () => typeof ResizeObserver !== 'undefined';

const warned = new Set<string>();

/** In dev, a label over TIP_WORDS warns once (copy rule; vitest:copy_length checks the catalog). */
function checkLength(label: ReactNode) {
  if (!import.meta.env?.DEV || typeof label !== 'string' || warned.has(label)) return;
  if (words(label) <= TIP_WORDS) return;
  warned.add(label);
  console.warn(`Tip label over ${TIP_WORDS} words: "${label}"`);
}

/**
 * The one tooltip (R-57): 400 ms, one style, and an optional key hint after the label ("⌘K").
 * Use it instead of `title=` on anything interactive. As the user's reference (2026-12-01): a
 * small pill with an arrow and a few words, on one line, cut at 240 px; inverse colours, so it is
 * light in the dark theme.
 */
export function Tip({
  label,
  children,
  side = 'bottom',
  shortcut,
  container,
}: {
  label: ReactNode;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  shortcut?: string;
  /** Where the tip is drawn, when not on the body: inside a modal dialog, which hides the rest. */
  container?: HTMLElement | null;
}) {
  checkLength(label);
  return (
    <T.Root delayDuration={400}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal container={container ?? undefined}>
        <T.Content
          side={side}
          sideOffset={4}
          collisionPadding={8}
          arrowPadding={10}
          data-tip=""
          className="pop-in z-[60] flex max-w-[240px] items-center gap-1.5 rounded-full bg-(--tip-bg) px-2.5 py-[3px] text-[11.5px] leading-4 font-medium whitespace-nowrap text-(--tip-ink) shadow-[0_1px_2px_rgb(0_0_0/0.06),0_3px_10px_-2px_rgb(0_0_0/0.14)]"
        >
          <span data-tip-label="" className="min-w-0 truncate">
            {label}
          </span>
          {shortcut && (
            <kbd className="shrink-0 rounded-[5px] bg-(--tip-ink)/12 px-1 font-mono text-[10px] leading-[14px] font-medium tracking-[0.04em] text-(--tip-ink)/75">
              {shortcut}
            </kbd>
          )}
          {canPlaceArrow() && <T.Arrow width={10} height={5} className="fill-(--tip-bg)" />}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

/** Tips open after 400 ms; moving on to the next within 200 ms of a close opens it at once. */
export function TipProvider({
  delayDuration = 400,
  skipDelayDuration = 200,
  ...props
}: ComponentPropsWithoutRef<typeof T.Provider>) {
  return (
    <T.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration} {...props} />
  );
}

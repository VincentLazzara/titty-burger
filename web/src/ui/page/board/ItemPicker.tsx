// "Add from collection" on a whiteboard (WP-10.16, ADR-0013 §3: images come only from the
// library). A popover of every item of the collection (phase-6 QA 4: not only the rows of the tab
// on show), in page order, with a filter: a click pins the
// item in the middle of the board's view and the picker stays open for more; items already on the
// board carry a check. The arrows move between items. The popover lives inside the board, so it
// also works when the board is full screen (a modal dialog: anything outside it is inert). It opens
// over the tile of the board's dock that asked (`anchor`), or under its trigger when it has one.
// That cards can be dragged from the page onto the board is the title's tip, not a line of text
// under the grid (round 3, 2026-12-01: "Utilize less text, more tooltips on hover").
import type { Row } from '@saver/extension/sync/merge';
import { Check, ImagePlus, Search, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { Popover as P } from 'radix-ui';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { Page } from '@/core/page/model';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { usePage } from '../context';
import type { Container } from '../controller';
import { TileFace, tileTitle } from '../items/Tile';
import { easeLayout } from '@/ui/kit/motion';
import { Tip } from '@/ui/kit/popover';

const COLUMNS = 3;

/**
 * Every member of the collection, each once: the containers of the tab on show in their order,
 * then the rows of the other tabs, then "Everything else".
 */
export function pickerItems(containers: readonly Container[], page: Pick<Page, 'rows' | 'rest'>) {
  const seen = new Set<string>();
  const out: Row[] = [];
  const add = (list: Iterable<Row>) => {
    for (const i of list) {
      if (seen.has(i.id)) continue;
      seen.add(i.id);
      out.push(i);
    }
  };
  for (const c of containers) add(c.items);
  for (const items of page.rows.values()) add(items);
  add(page.rest);
  return out;
}

export function ItemPicker({
  open,
  onOpenChange,
  container,
  onBoard,
  onPick,
  inline,
  anchor = null,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Where the popover is drawn: the board's own element. */
  container: HTMLElement | null;
  /** Items the board shows now. */
  onBoard: ReadonlySet<string>;
  onPick(itemId: string): void;
  /** The board is on the page (not full screen): cards can also be dragged onto it. */
  inline: boolean;
  /** Another element the picker opens under (the dock's tile), in place of the trigger. */
  anchor?: HTMLElement | null;
  /** The trigger, when it has one (the dock's tile is an anchor, not a trigger). */
  children?: ReactNode;
}) {
  const at = useMemo(() => (anchor ? { current: anchor } : null), [anchor]);
  // A press outside closes the picker and leaves the focus where it went; Escape gives it back.
  const outside = useRef(false);
  return (
    <P.Root open={open} onOpenChange={onOpenChange}>
      {children && <P.Trigger asChild>{children}</P.Trigger>}
      {at && <P.Anchor virtualRef={at} />}
      <P.Portal container={container}>
        <P.Content
          // The dock sits at the board's bottom: the picker opens above it.
          side={at ? 'top' : 'bottom'}
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="pop-in board-picker z-[60] flex w-[min(360px,calc(100vw-24px))] flex-col rounded-2xl border border-line/70 bg-surface text-ink shadow-(--panel-shadow) outline-none"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLInputElement>('input')?.focus();
          }}
          onInteractOutside={(e) => {
            // The tile that opened it toggles it (its click closes it), as the trigger does.
            if (anchor?.contains(e.target as Node)) e.preventDefault();
            else outside.current = true;
          }}
          onCloseAutoFocus={(e) => {
            // Opened from the dock: the focus goes back to its tile, not to the bar's button.
            if (anchor) {
              e.preventDefault();
              if (!outside.current) anchor.focus({ preventScroll: true });
            }
            outside.current = false;
          }}
        >
          <PickerBody onBoard={onBoard} onPick={onPick} inline={inline} container={container} />
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

function PickerBody({
  onBoard,
  onPick,
  inline,
  container,
}: {
  onBoard: ReadonlySet<string>;
  onPick(itemId: string): void;
  inline: boolean;
  /** Where the title's tip is drawn: the board's own element. */
  container: HTMLElement | null;
}) {
  const { containers, page } = usePage();
  const reduce = useReducedMotion();
  const [query, setQuery] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const items = useMemo(() => pickerItems(containers, page), [containers, page]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) =>
      [tileTitle(i), i.url, i.source_title].some(
        (v) => typeof v === 'string' && v.toLowerCase().includes(q),
      ),
    );
  }, [items, query]);

  const pick = (id: string) => {
    onPick(id);
    setFlash(id);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 900);
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    const step =
      e.key === 'ArrowRight'
        ? 1
        : e.key === 'ArrowLeft'
          ? -1
          : e.key === 'ArrowDown'
            ? COLUMNS
            : e.key === 'ArrowUp'
              ? -COLUMNS
              : 0;
    if (!step) return;
    const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, at + step))];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line/70 px-3.5 pt-3 pb-2.5">
        <ImagePlus className="size-4 text-muted" aria-hidden />
        {inline && items.length > 0 ? (
          <Tip label={t('page.board.dragTip')} side="top" container={container}>
            <span className="flex-1 text-[13.5px] font-semibold">{t('page.board.addItems')}</span>
          </Tip>
        ) : (
          <span className="flex-1 text-[13.5px] font-semibold">{t('page.board.addItems')}</span>
        )}
        <span className="text-[12px] text-muted tabular-nums">
          {t('page.board.itemCount', { count: items.length })}
        </span>
      </div>
      {items.length > 0 && (
        <label className="mx-3 mt-2.5 flex h-8 items-center gap-2 rounded-lg bg-ink/5 px-2.5 text-[13px] transition-colors focus-within:bg-ink/8">
          <Search className="size-3.5 shrink-0 text-muted" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                grid.current?.querySelector('button')?.focus();
              }
            }}
            placeholder={t('page.board.filter')}
            aria-label={t('page.board.filter')}
            className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-muted"
          />
          {query && (
            <button
              type="button"
              className="grid size-5 place-items-center rounded-full text-muted transition-[color,background-color,transform] duration-(--dur-fast) hover:bg-ink/8 hover:text-ink active:scale-[0.92] motion-reduce:active:scale-100"
              aria-label={t('page.board.clearFilter')}
              onClick={() => setQuery('')}
            >
              <X className="size-3" aria-hidden />
            </button>
          )}
        </label>
      )}
      {items.length === 0 ? (
        <div className="grid place-items-center px-6 py-9 text-center">
          <span className="mb-2.5 grid size-10 place-items-center rounded-2xl bg-ink/5 text-muted">
            <ImagePlus className="size-5" aria-hidden />
          </span>
          <span className="text-[13px] font-medium">{t('page.board.noItems')}</span>
          <span className="mt-1 max-w-[240px] text-[12px] text-muted">
            {t('page.board.noItemsHint')}
          </span>
        </div>
      ) : shown.length === 0 ? (
        <div className="px-6 py-8 text-center text-[12.5px] text-muted">
          {t('page.board.noMatch')}
        </div>
      ) : (
        <div
          ref={grid}
          role="list"
          className="board-picker-grid grid max-h-[min(360px,50dvh)] grid-cols-3 gap-2 overflow-y-auto p-3"
          onKeyDown={onGridKey}
        >
          {shown.map((item) => {
            const title = tileTitle(item);
            const there = onBoard.has(item.id.toLowerCase());
            return (
              <div role="listitem" key={item.id} className="min-w-0">
                <button
                  type="button"
                  className="board-picker-item group/pick w-full text-left"
                  data-on-board={there ? '' : undefined}
                  aria-label={there ? t('page.board.addAgain', { title }) : title}
                  onClick={() => pick(item.id)}
                >
                  <span className="relative block aspect-[4/3] overflow-hidden rounded-[10px] bg-surface-2 shadow-(--card-shadow) transition-[transform,box-shadow] duration-(--dur) ease-(--ease-out) group-hover/pick:-translate-y-0.5 group-hover/pick:shadow-(--card-shadow-hover) group-active/pick:scale-[0.97]">
                    <TileFace item={item} compact />
                    {there && (
                      <span className="absolute top-1.5 right-1.5 grid size-[18px] place-items-center rounded-full bg-accent text-accent-ink shadow-sm">
                        <Check className="size-3" strokeWidth={3} aria-hidden />
                      </span>
                    )}
                    {flash === item.id && (
                      <motion.span
                        className="absolute inset-0 rounded-[10px] ring-2 ring-accent"
                        initial={reduce ? false : { opacity: 0.9, scale: 0.92 }}
                        animate={{ opacity: 0, scale: 1.04 }}
                        transition={easeLayout}
                        aria-hidden
                      />
                    )}
                  </span>
                  <span
                    className={cn(
                      'mt-1.5 block truncate px-0.5 text-[11.5px] leading-4 text-ink/80',
                      there && 'text-muted',
                    )}
                  >
                    {title}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

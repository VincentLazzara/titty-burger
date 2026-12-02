// The item overlay (LIB-05 Rev 07, Mac Phase 9): the item's media over the dimmed grid, and a
// details column tinted by its color with its content, source, context and sync state (spec:
// "Every item shows its content, source, context and sync state"). Arrow keys page through the
// grid's items; Escape closes. It rises over a light veil of the grid (WP-10.9).
//
// The details column is Direction A (approved 2026-11-14), top to bottom: the position and Close;
// the title in the display serif with ONE line of where it came from (or the AI name's line) and
// one muted paragraph; the action row (organize/ItemDock.tsx: one labeled primary, quiet icons,
// More); the panels that have something to say (a website's preview line, a product's values, a
// cut-out, Trash, research, reminders); then the note sheet, "Your note", the most prominent block
// after the title ("these aren't speaker notes, they're our personal ideas"), growing to fill the
// column and scrolling inside; then one row of chips (tags, collections, + Tag, + Collection, the
// suggested collection). The foot is one muted line, saved from, when and its sync state, with
// Info for the few facts said nowhere else. From md up the column scrolls between its head and
// foot; the action row never covers the picture, the reader, the page or the sheet.
//
// A product or auction lot has its cut-out's controls (WP-10.19, DEC-09): where its cut-out is,
// Re-run, padding and shadow; they write `product_details.polish_params`, whose change asks the
// server for a new polish job. An item with image versions (WP-10.63, ADR-0021 §3) says which one
// its card shows, with "Use original" (shown_asset_id = its cover; polish_params.use_original is
// left alone); the strip under the picture picks any other. Notes open as notebooks (WP-10.25, R-29, C16): a
// note, quick note, idea or quote is edited on the paper sheet in the main pane, with the details
// column on the right, folded by `]`; any other item edits its note on the column's note sheet,
// and "Open as notebook" takes it to the main pane. Expand (⤢, ⌘⇧F) fills the window with the
// sheet only; Escape brings the overlay back. On a phone the panel scrolls as one (the picture,
// then the details, the note sheet under the title) and the action row is a bar at its foot that
// nothing sits under once scrolled to the end; the controls in the picture keep 12 px insets and
// 36–40 px targets (audit #48). Folding the details column folds its actions with it. An item in
// Trash has no action row, and the full-window sheet shows the sheet alone.
import type { Row } from '@saver/extension/sync/merge';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Globe,
  Image as ImageIcon,
  ImageOff,
  Link as LinkIcon,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Undo2,
  TimerReset,
  TriangleAlert,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { syncLabelKey } from '@saver/extension/status';
import { aiNameOn } from '@/core/ai_title';
import type { PreviewNote } from '@/core/previews';
import { isReadingItem, minutesFor, readerPhase } from '@/core/reading';
import { createdMs, timeOf, trashDaysLeft } from '@/core/scope';
import { useItemRows, useItemStatus } from '@/data/library';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Segmented, SegmentedItem } from '@/ui/kit/controls';
import { Tip } from '@/ui/kit/popover';
import { DUR, DUR_FAST, DUR_SLOW, EASE_OUT } from '@/ui/kit/motion';
import { pressable } from '@/ui/kit/pressable';
import { Notebook } from '@/ui/notebook/Notebook';
import { ListingPanel } from '@/ui/content/ListingPanel';
import { MediaPane } from '@/ui/content/MediaPane';
import { RemindersPanel, ResearchPanel } from '@/ui/content/OpinionPanels';
import { readMinutes } from '@/ui/faces/kind_layout';
import { AiNameLine, aiFactsText, aiOriginal } from './AiName';
import { TidiedNote } from './organize/NotePass';
import { IconAction, ItemActions } from './organize/ItemActions';
import { ItemChips } from './organize/ItemChips';
import { isPageItem, ItemDock, sourceOf } from './organize/ItemDock';
import { NoteEditor } from './organize/NoteEditor';
import { InlineText } from '@/ui/page/InlineText';
import { usePreviewRefresh } from './organize/preview_refresh';
import { act } from './organize/errors';
import { formatBytes, formatDateTime, host, relative, siteName } from './format';
import { SiteIcon } from './marks';
import {
  cutoutState,
  fullAsset,
  siteIcon,
  useCutoutRunning,
  usePrefetchShown,
  type CutoutState,
} from './media';
import { setShownAsset } from '@/data/versions';
import { shownVersionId, versionsOf } from './versions';
import { displayTitle } from '../../core/text';
import { itemLabel } from '../../core/page/notebook';
import { useEatOpeningClicks } from '@/ui/kit/opening_click';

/** Items whose text is the item: they open as notebooks (R-29). */
const NOTEBOOK_TYPES = new Set(['note', 'text']);
export const opensAsNotebook = (item: Row) => NOTEBOOK_TYPES.has(item.type as string);

/** Focus is in a video's player (its controls, or a YouTube or Vimeo embed): its arrows seek. */
const inPlayer = (el: Element | null) =>
  el instanceof HTMLVideoElement ||
  el instanceof HTMLAudioElement ||
  el instanceof HTMLIFrameElement;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function Overlay({
  itemId,
  items,
  onClose,
  onMove,
}: {
  itemId: string;
  items: Row[];
  onClose(): void;
  onMove(id: string): void;
}) {
  const { account, library } = useApp();
  const item = library.index.byId.get(itemId);
  const rows = useItemRows(account, itemId);
  // Another item's note opened full size, the details column's fold and Expand.
  const [asNotebook, setAsNotebook] = useState<string | null>(null);
  const [details, setDetails] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const notebook = item ? opensAsNotebook(item) || asNotebook === item.id : false;
  const full = notebook && expanded;
  // The item's actions stand in the dock at the head of the details; the full-window sheet is the
  // sheet alone, and an item in Trash keeps Restore and Delete now in its details.
  const dock = item != null && item.deleted_at == null && !full;
  // An article or a bookmark whose readable copy is ready opens in Read (MediaPane).
  const reads =
    item != null &&
    (item.type === 'article' || item.type === 'bookmark') &&
    readerPhase(library.index.reading?.get(item.id)) === 'available';
  const at = useMemo(() => items.findIndex((i) => i.id === itemId), [items, itemId]);
  // The second press of a double click that opened the overlay lands on the veil: it must not
  // close what it just opened.
  const openedAt = useRef(performance.now());
  // The rest of that double click reaches nothing in it: in a note, its second press selected the
  // word under the pointer, and the next key replaced it (round 2 review, 2026-11-29).
  useEatOpeningClicks();
  const prev = at > 0 ? items[at - 1] : null;
  const next = at >= 0 && at < items.length - 1 ? items[at + 1] : null;
  // The pictures one and two steps away load while this one is open.
  usePrefetchShown([next, prev, at >= 0 ? items[at + 2] : null]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      const typing = target?.closest('input, textarea, [contenteditable="true"]');
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (notebook && mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setExpanded((x) => !x);
      } else if (e.key === 'Escape' && !typing) {
        e.preventDefault();
        if (full) setExpanded(false);
        else onClose();
      } else if (typing || mod || e.altKey) return;
      // The arrows belong to the dock's tiles and to a menu opened from one ("Add to collection"):
      // switching the item there would add the collection to another item than the one shown. In
      // a video's player (WP-10.60) they seek it.
      else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        (target?.closest(
          '[role="menu"], [role="toolbar"], [data-radix-popper-content-wrapper], video, audio, iframe',
        ) ||
          inPlayer(document.activeElement))
      )
        return;
      else if (e.key === ']' && !full) {
        e.preventDefault();
        setDetails((x) => !x);
      } else if (e.key === 'ArrowLeft' && prev) onMove(prev.id);
      else if (e.key === 'ArrowRight' && next) onMove(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onMove, prev, next, notebook, full]);

  const tint =
    typeof item?.dominant_color === 'string' && /^#[0-9a-f]{6}$/i.test(item.dominant_color)
      ? `color-mix(in srgb, ${item.dominant_color} 7%, var(--surface))`
      : 'var(--surface)';

  return (
    <AnimatePresence>
      <motion.div
        key="overlay"
        role="dialog"
        aria-modal
        // ⌘Z here undoes the library's last action (a tag, a favorite: ../undo.ts, audit AU-4).
        data-library-overlay=""
        aria-label={(item ? itemLabel(item) : null) || t('overlay.label')}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: DUR }}
        className={cn(
          'fixed inset-0 z-40 flex bg-(--scrim) backdrop-blur-(--scrim-blur)',
          !full && 'md:p-6',
        )}
        data-overlay-notebook={notebook ? (full ? 'expanded' : 'open') : undefined}
        onMouseDown={(e) =>
          e.target === e.currentTarget && performance.now() - openedAt.current > 400 && onClose()
        }
      >
        {!item ? (
          <div className="m-auto rounded-2xl bg-surface p-6 text-[13px] text-muted shadow-(--panel-shadow)">
            {t('overlay.gone')}
            <Button className="ml-3" size="sm" onClick={onClose}>
              {t('close')}
            </Button>
          </div>
        ) : (
          <motion.div
            initial={{ opacity: 0, scale: 0.975, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: DUR_SLOW, ease: EASE_OUT }}
            className={cn(
              'm-auto flex h-full w-full flex-col overflow-y-auto bg-surface shadow-(--panel-shadow) md:flex-row md:overflow-hidden',
              full ? 'max-w-none' : 'max-w-[1600px] md:h-[min(100%,1000px)] md:rounded-[20px]',
            )}
          >
            <div
              className={cn(
                'relative flex min-w-0 flex-1 flex-col',
                notebook
                  ? 'min-h-[60vh] bg-(--paper,#fbf8f1) md:min-h-0'
                  : reads
                    ? // A readable copy on a phone gets most of the screen (WP-10.55).
                      'min-h-[72vh] bg-surface-2 md:min-h-[42vh]'
                    : 'min-h-[42vh] bg-surface-2',
              )}
            >
              <div className="relative min-h-0 flex-1 overflow-hidden" data-overlay-media="">
                {notebook ? (
                  <Notebook
                    item={item}
                    revisions={rows?.note_revisions ?? []}
                    variant="sheet"
                    expanded={full}
                    onExpand={() => setExpanded((x) => !x)}
                    actions={
                      !full && (
                        <>
                          {!opensAsNotebook(item) && (
                            <OverlayIcon
                              label={t('overlay.showItem')}
                              onClick={() => setAsNotebook(null)}
                              data-notebook-back=""
                            >
                              <Undo2 aria-hidden />
                            </OverlayIcon>
                          )}
                          <OverlayIcon
                            label={details ? t('overlay.hideDetails') : t('overlay.showDetails')}
                            shortcut="]"
                            onClick={() => setDetails((x) => !x)}
                            data-details-toggle={details ? 'open' : 'closed'}
                            className="max-md:hidden"
                          >
                            {details ? (
                              <PanelRightClose aria-hidden />
                            ) : (
                              <PanelRightOpen aria-hidden />
                            )}
                          </OverlayIcon>
                        </>
                      )
                    }
                  />
                ) : (
                  <MediaPane item={item} />
                )}
                {prev && !full && (
                  <PageButton
                    side="left"
                    label={t('overlay.previous')}
                    onClick={() => onMove(prev.id)}
                  >
                    <ChevronLeft />
                  </PageButton>
                )}
                {next && !full && (
                  <PageButton
                    side="right"
                    label={t('overlay.next')}
                    onClick={() => onMove(next.id)}
                  >
                    <ChevronRight />
                  </PageButton>
                )}
              </div>
            </div>
            <aside
              className={cn(
                'flex min-h-0 w-full shrink-0 flex-col max-md:gap-4 md:w-[380px] md:border-l md:border-line/60',
                (full || (notebook && !details)) && 'md:hidden',
                full && 'hidden',
              )}
              style={{ background: tint }}
              data-overlay-details={details ? 'open' : 'closed'}
            >
              <div className="flex h-14 shrink-0 items-center gap-1 pr-3 pl-5 md:pl-6">
                <span className="mr-auto text-[12px] text-muted tabular-nums">
                  {at >= 0 ? t('overlay.position', { n: at + 1, total: items.length }) : ''}
                </span>
                <IconAction label={t('close')} onClick={onClose} className="max-md:size-10">
                  <X />
                </IconAction>
              </div>
              <Details
                item={item}
                rows={rows}
                notebook={notebook}
                actions={dock}
                onOpenNotebook={() => {
                  setAsNotebook(item.id);
                  setDetails(true);
                }}
              />
            </aside>
          </motion.div>
        )}
      </motion.div>
    </AnimatePresence>
  );
}

/** A round icon button of the overlay's header, with its tip (R-57) and press (R-56). */
function OverlayIcon({
  label,
  shortcut,
  onClick,
  children,
  className,
  ...data
}: {
  label: string;
  shortcut?: string;
  onClick(): void;
  children: React.ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        onClick={onClick}
        className={cn('nb-head-button', pressable, className)}
        {...data}
      >
        {children}
      </button>
    </Tip>
  );
}

function PageButton({
  side,
  label,
  onClick,
  children,
}: {
  side: 'left' | 'right';
  label: string;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <Tip label={label} side={side === 'left' ? 'right' : 'left'}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className={cn(
          'absolute top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-surface/80 text-ink shadow-[0_2px_10px_rgb(0_0_0/0.12)] backdrop-blur-md hover:bg-surface [&_svg]:size-5',
          side === 'left' ? 'left-3 md:left-4' : 'right-3 md:right-4',
          pressable,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

/** On a phone the details are one scroll with the picture: each block keeps the side gutter. */
const GUTTER = 'max-md:mx-5';

function Details({
  item,
  rows,
  notebook,
  actions,
  onOpenNotebook,
}: {
  item: Row;
  rows: ReturnType<typeof useItemRows>;
  /** The note is the main pane's notebook. */
  notebook: boolean;
  /** The item's action row is shown (a live item, not the full-window sheet). */
  actions: boolean;
  onOpenNotebook(): void;
}) {
  const { library } = useApp();
  const deleted = timeOf(item.deleted_at);
  const listing = item.type === 'product' || item.type === 'auction';
  const revisions = rows?.note_revisions ?? [];
  const note = !notebook && (deleted === null || Boolean(item.body_md) || revisions.length > 1);
  const tidied = library.ai?.note_tidy ? <TidiedNote item={item} revisions={revisions} /> : null;

  return (
    <>
      {/* From md up the column scrolls here and the note fills what is left; on a phone the panel
          scrolls as one, so this box steps aside (contents) and the action row is the bar at the
          panel's foot. */}
      <div
        className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-6 pt-1 pb-5 max-md:contents max-md:bg-inherit"
        data-overlay-body=""
      >
        <TitleBlock item={item} className={GUTTER} />
        {actions && (
          <div
            className="z-10 shrink-0 max-md:sticky max-md:bottom-0 max-md:order-last max-md:border-t max-md:border-line max-md:bg-inherit max-md:px-3 max-md:pt-2 max-md:pb-[max(8px,env(safe-area-inset-bottom))]"
            data-item-dock-row=""
          >
            <ItemDock item={item} />
          </div>
        )}
        {deleted !== null && (
          <div className={cn('space-y-2.5 rounded-xl bg-danger/8 p-3', GUTTER)}>
            <p className="text-[12.5px] text-danger">
              {t('trash.daysLeft', { count: trashDaysLeft(deleted, Date.now()) })}
            </p>
            <ItemActions item={item} />
          </div>
        )}
        {deleted === null && <PreviewLine key={item.id} item={item} quiet className={GUTTER} />}
        {listing && (
          <div className={cn('empty:hidden', GUTTER)}>
            <ListingPanel item={item} rows={rows} />
          </div>
        )}
        <div className={cn('empty:hidden', GUTTER)}>
          <PicturePanel item={item} />
        </div>
        {listing && (
          <div className={cn('empty:hidden', GUTTER)}>
            <CutoutPanel item={item} />
          </div>
        )}
        <div className={cn('space-y-3 empty:hidden', GUTTER)}>
          <ResearchPanel reports={rows?.research_reports ?? []} />
          <RemindersPanel reminders={rows?.reminders ?? []} />
        </div>
        {note ? (
          <NoteEditor
            item={item}
            revisions={revisions}
            onOpen={onOpenNotebook}
            className={cn('flex-1', GUTTER)}
          >
            {tidied}
          </NoteEditor>
        ) : (
          tidied && <div className={GUTTER}>{tidied}</div>
        )}
        <ItemChips item={item} className={GUTTER} />
      </div>
      <InfoFooter item={item} className="max-md:order-[9]" />
    </>
  );
}

/**
 * The column's head: the title in the display serif, ONE line of where it came from (the site and
 * its icon, linked, then the author and reading time when the page says them, else when it was
 * saved), or the AI name's line for a named picture; then one muted paragraph (the page's
 * description, or the AI name's facts) and, for a picture with a source page, its page as one
 * line.
 */
function TitleBlock({ item, className }: { item: Row; className?: string }) {
  const { library, account, notify } = useApp();
  // The title is edited where it is shown (feedback 2026-11-17: "just hover over text. click."):
  // hover tints it, a click puts the caret in it, Return or clicking away saves, Escape undoes.
  const shown = displayTitle(item) ?? '';
  // What it goes by while it has no title: an untitled note's first line (AU-9), else its kind.
  const untitled = itemLabel(item) ?? t(`type.${item.type as string}`);
  const editable = item.deleted_at == null;
  const page = isPageItem(item);
  const site = host(item);
  const source = sourceOf(item);
  const icon = siteIcon(library.assets.get(item.id));
  const created = createdMs(item);
  const named = aiNameOn(item) !== null;
  const facts = aiFactsText(item);
  const author = typeof item.source_author === 'string' ? item.source_author.trim() : '';
  const reading = library.index.reading?.get(item.id);
  const minutes = isReadingItem(item, library.index)
    ? (minutesFor(reading?.word_count) ?? readMinutes(item))
    : null;
  const sourceTitle = typeof item.source_title === 'string' ? item.source_title.trim() : '';
  // A picture's page goes on a line of its own (its title, else its site).
  const pictureSource = !page && source && (sourceTitle || named) ? sourceTitle || site : null;
  const domainLink = source && site && !pictureSource;
  const said = [author || null, minutes ? t('face.kind.readMinutes', { count: minutes }) : null];
  const description =
    facts ??
    (page && typeof item.source_description === 'string' ? item.source_description.trim() : '');
  const meta = (
    <p
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted"
      data-overlay-meta=""
    >
      {domainLink && (
        <a
          href={source}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex min-w-0 items-center gap-2 text-ink/90 transition-colors hover:text-ink"
        >
          <SiteIcon icon={icon} site={siteName(item)} size="xs" className="rounded-[3px]" />
          <span className="truncate">{site}</span>
        </a>
      )}
      {said.some(Boolean) ? (
        said
          .filter((p): p is string => Boolean(p))
          .map((p, i) => (
            <Fragment key={p}>
              {(domainLink || i > 0) && <span aria-hidden>{'·'}</span>}
              <span>{p}</span>
            </Fragment>
          ))
      ) : (
        <>
          {domainLink && <span aria-hidden>{'·'}</span>}
          <span title={formatDateTime(created)}>{relative(created)}</span>
        </>
      )}
    </p>
  );
  return (
    <section className={cn('flex flex-col gap-2.5', className)}>
      <h2 className="font-display text-[28px] leading-[1.15] tracking-[-0.01em] break-words">
        {editable ? (
          <InlineText
            key={item.id}
            value={shown}
            placeholder={untitled}
            required
            maxLength={500}
            aria-label={t('overlay.titleLabel')}
            wrapClassName="-mx-1.5 w-[calc(100%+0.75rem)]"
            className="px-1.5 font-display text-[28px] leading-[1.15] tracking-[-0.01em]"
            onCommit={(value) =>
              void act(notify, () => account.write('items', item.id, { title: value }))
            }
          />
        ) : (
          shown || untitled
        )}
      </h2>
      {named && !page ? null : meta}
      {item.deleted_at == null && <AiNameLine item={item} />}
      {description && (
        <p
          className="text-[13.5px] leading-[1.5] break-words text-ink/70"
          data-overlay-description=""
        >
          {description}
        </p>
      )}
      {pictureSource && (
        <a
          href={source!}
          target="_blank"
          rel="noreferrer noopener"
          className="flex min-w-0 items-center gap-[7px] text-[12.5px] text-muted transition-colors hover:text-ink"
          data-overlay-source=""
        >
          <LinkIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate text-ink/80">{pictureSource}</span>
        </a>
      )}
    </section>
  );
}

const INFO_KEY = 'saver.overlay.info';

/** The Info disclosure's state, kept per browser (a convenience: without storage it is closed). */
function useInfoOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(INFO_KEY) === 'open';
    } catch {
      return false;
    }
  });
  return [
    open,
    (next) => {
      setOpen(next);
      try {
        localStorage.setItem(INFO_KEY, next ? 'open' : 'closed');
      } catch {
        // Remembering it is a convenience.
      }
    },
  ];
}

const SYNC_ICON: Record<string, typeof Check> = {
  synced: Check,
  syncing: LoaderCircle,
  waiting: Clock3,
  saved_here: Clock3,
  needs_attention: TriangleAlert,
};

/**
 * The column's foot: where the item was saved from, when, and its sync state on one muted line
 * (a state that needs the user is in the danger color), and Info, which opens the few facts said
 * nowhere else: the picture's type and size, the full saved time, the title as saved under an AI
 * name, how it is stored, when it changed, and its days left in Trash. Info stays as the user left it, per browser.
 */
function InfoFooter({ item, className }: { item: Row; className?: string }) {
  const { account, library } = useApp();
  const status = useItemStatus(account, item.id);
  const [open, setOpen] = useInfoOpen();
  const created = createdMs(item);
  const assets = library.assets.get(item.id);
  const origin = assets?.find((a) => a.origin_device_id)?.origin_device_id as string | undefined;
  const device = origin ? library.devices.get(origin) : undefined;
  const from = t(`capturedBy.${(item.captured_by as string) ?? 'mac'}`);
  const picture = fullAsset(item, assets, library.products?.get(item.id));
  const pictured =
    picture && typeof picture.mime === 'string' && picture.mime.startsWith('image/')
      ? picture
      : null;
  const deleted = timeOf(item.deleted_at);
  const changed = timeOf(item.updated_at);
  const original = aiOriginal(item);
  const attention = status?.sync === 'needs_attention';
  const SyncIcon = status ? (SYNC_ICON[status.sync] ?? Check) : null;
  const id = `overlay-info-${item.id}`;
  return (
    <footer
      className={cn(
        'shrink-0 border-t border-line/70 py-2.5 pr-3 pl-5 text-[12px] text-muted md:pl-6',
        className,
      )}
      data-overlay-footer=""
    >
      <div className="flex min-h-[30px] items-center justify-between gap-3">
        {/* Each part after the first carries its "·" in the 14 px before it; the line is clipped
            14 px to the left, so a part that starts a wrapped line hides its separator and no line
            begins or ends on one. */}
        <p className="min-w-0 overflow-hidden">
          <span className="-ml-3.5 flex flex-wrap items-center gap-y-0.5">
            <FootPart>
              {device
                ? t('overlay.footer.fromDevice', { from, device: device.name as string })
                : t('overlay.footer.from', { from })}
            </FootPart>
            <FootPart>
              <span title={formatDateTime(created)}>{relative(created)}</span>
            </FootPart>
            <FootPart>
              <span
                className={cn(
                  'inline-flex items-center gap-1',
                  attention && 'font-medium text-danger',
                )}
                data-sync-state={status?.sync ?? 'unknown'}
              >
                {SyncIcon && (
                  <SyncIcon
                    aria-hidden
                    strokeWidth={2.25}
                    className={cn(
                      'size-[13px] shrink-0',
                      status?.sync === 'synced' && 'text-ok',
                      status?.sync === 'syncing' && 'animate-spin',
                    )}
                  />
                )}
                {status ? t(syncLabelKey(status)) : '…'}
              </span>
            </FootPart>
          </span>
        </p>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className={cn(
            'inline-flex h-[30px] shrink-0 items-center gap-1 rounded-md px-2 font-medium text-ink/70 transition-colors hover:bg-ink/5 hover:text-ink',
            pressable,
          )}
          data-info-toggle={open ? 'open' : 'closed'}
        >
          {t('overlay.info')}
          <ChevronDown
            aria-hidden
            strokeWidth={2}
            className={cn(
              'size-3.5 transition-transform duration-(--dur) motion-reduce:transition-none',
              open && 'rotate-180',
            )}
          />
        </button>
      </div>
      {open && (
        <dl
          id={id}
          aria-label={t('overlay.info.label')}
          className="mt-1.5 mb-1 grid grid-cols-[72px_1fr] gap-x-3 gap-y-[7px]"
        >
          {pictured && (
            <>
              <dt>{t('overlay.info.picture')}</dt>
              <dd className="text-ink/80">
                {Number(pictured.bytes) > 0
                  ? t('overlay.info.pictureValue', {
                      type: imageType(pictured.mime as string),
                      size: formatBytes(Number(pictured.bytes)),
                    })
                  : imageType(pictured.mime as string)}
              </dd>
            </>
          )}
          <dt>{t('overlay.saved')}</dt>
          <dd className="text-ink/80">{formatDateTime(created)}</dd>
          {original && (
            <>
              <dt>{t('overlay.info.savedAs')}</dt>
              <dd className="break-words text-ink/80">{original}</dd>
            </>
          )}
          <dt>{t('overlay.info.stored')}</dt>
          <dd className={attention ? 'text-danger' : 'text-ink/80'}>
            {status
              ? t('overlay.info.storedValue', {
                  sync: t(syncLabelKey(status)),
                  content: t(`overlay.info.content.${status.content}`),
                })
              : '…'}
          </dd>
          {changed !== null && (
            <>
              <dt>{t('overlay.changed')}</dt>
              <dd className="text-ink/80">{relative(changed)}</dd>
            </>
          )}
          {deleted !== null && (
            <>
              <dt>{t('overlay.trash')}</dt>
              <dd className="text-danger">
                {t('trash.daysLeft', { count: trashDaysLeft(deleted, Date.now()) })}
              </dd>
            </>
          )}
        </dl>
      )}
    </footer>
  );
}

/** One part of the foot's line, its "·" in the 14 px before it (clipped at a line's start). */
function FootPart({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap">
      <span aria-hidden className="w-3.5 shrink-0 text-center">
        {'·'}
      </span>
      {children}
    </span>
  );
}

/** "JPEG", "PNG", "WEBP", "SVG" from an image's type. */
function imageType(mime: string): string {
  return (mime.split('/')[1] ?? '').split(/[+;]/)[0].trim().toUpperCase();
}

const NOTE_ICON: Record<PreviewNote, typeof Globe> = {
  running: LoaderCircle,
  refused: Globe,
  retrying: TimerReset,
  none: ImageOff,
};

/**
 * A website's preview (WP-10.12): "Refresh preview" looks the page up again now; a quiet line
 * says when the lookup is running, found nothing, will be tried again, or cannot run here. The
 * button keeps one parent whatever the line says, and is never `disabled` (only aria-disabled),
 * so keyboard focus stays on it while the lookup runs and after; only the text is the live region.
 * `quiet` (the overlay's details column): the line shows only while it has something to say, and
 * Refresh preview otherwise waits in the action row's More menu.
 */
export function PreviewLine({
  item,
  quiet = false,
  className,
}: {
  item: Row;
  quiet?: boolean;
  className?: string;
}) {
  const { offered, note, running, unavailable, online, refresh } = usePreviewRefresh(item);
  if (!offered || (quiet && !note)) return null;
  const refused = note === 'refused';

  const press = (
    <Button
      variant="ghost"
      size="sm"
      className="group -my-0.5 shrink-0 text-ink/75 hover:text-ink aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:hover:bg-transparent [&_svg]:size-3.5"
      aria-disabled={unavailable || undefined}
      aria-busy={running || undefined}
      onClick={() => void refresh()}
    >
      <RefreshCw
        aria-hidden
        className="transition-transform duration-(--dur-slow) ease-(--ease-out) group-hover:rotate-180 group-aria-disabled:rotate-0 motion-reduce:transition-none"
      />
      {t('preview.refresh')}
    </Button>
  );
  const button = !refused && (online ? press : <Tip label={t('preview.offline')}>{press}</Tip>);

  const Icon = note ? NOTE_ICON[note] : null;
  return (
    <motion.div
      layout
      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
      className={cn(
        'flex items-center transition-[background-color,box-shadow] duration-(--dur) motion-reduce:transition-none',
        className,
        note
          ? 'gap-2 rounded-xl bg-ink/[0.035] py-1.5 pr-1.5 pl-3 text-[12px] leading-snug text-muted ring-1 ring-ink/[0.04] ring-inset'
          : '-ml-2.5',
      )}
      data-preview-note={note ?? undefined}
    >
      <div role="status" className={cn('flex min-w-0 items-center', note && 'flex-1')}>
        <AnimatePresence mode="wait" initial={false}>
          {note && Icon && (
            <motion.span
              key={note}
              initial={{ opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: DUR_FAST }}
              className={cn('flex min-w-0 flex-1 items-center gap-2 py-1', refused && 'pr-1.5')}
            >
              <Icon
                aria-hidden
                className={cn('size-3.5 shrink-0', note === 'running' && 'animate-spin')}
              />
              <span className="min-w-0 flex-1">{t(`preview.note.${note}`)}</span>
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      {button}
    </motion.div>
  );
}

const CUTOUT_ICON: Record<CutoutState, typeof Globe> = {
  none: ImageIcon,
  waiting: Clock3,
  queued: Clock3,
  running: LoaderCircle,
  ready: Check,
  failed: TriangleAlert,
  original: ImageIcon,
  disabled: ImageOff,
};

/** Padding presets, as `polish_params.padding_pct` (03: 0 to 30, default 12). */
const PADDING = { tight: 6, normal: 12, roomy: 20 } as const;
const SHADOWS = ['none', 'soft', 'strong'] as const;

/**
 * Which version the card shows (WP-10.63, ADR-0021 §1 and §3; the mockup's "Picture"): only for
 * an item with versions besides its original. "Use original" writes shown_asset_id = the cover.
 */
export function PicturePanel({ item }: { item: Row }) {
  const { account, library, notify, sync } = useApp();
  const assets = library.assets.get(item.id);
  const product = library.products.get(item.id);
  const versions = versionsOf(item, assets);
  if (versions.length < 2) return null;
  const shownId = shownVersionId(item, assets, product, versions);
  const shown = versions.find((v) => v.id === shownId);
  const original = versions.find((v) => v.kind === 'original');
  return (
    <section data-picture-panel="" className="flex flex-col gap-2.5">
      <h3 className="text-[11.5px] font-medium text-muted">{t('versions.picture')}</h3>
      <div className="flex items-center justify-between gap-3 rounded-[10px] bg-ink/[0.03] px-3 py-2.5 text-[13px]">
        <span className="text-muted">{t('versions.cardShows')}</span>
        <span className="font-medium" data-card-shows="">
          {shown?.label ?? t('versions.original')}
        </span>
      </div>
      {original && shownId !== original.id && (
        <button
          type="button"
          className="self-start text-[13px] text-accent underline underline-offset-[3px] hover:text-ink"
          onClick={() =>
            void act(notify, async () => {
              await setShownAsset(account, String(item.id), original.id);
              void sync.sync().catch(() => undefined);
            })
          }
        >
          {t('versions.useOriginal')}
        </button>
      )}
    </section>
  );
}

/**
 * A product's or lot's cut-out (WP-10.19, DEC-09): where it is (waiting, queued, cutting out in
 * this tab, failed, ready), Re-run, and its padding and shadow. Every control writes one key of
 * `product_details.polish_params` (a map field: a null value removes the key). A new padding,
 * shadow or `run` value is a new polish input, so the server queues a new job and the card keeps
 * the newest cut-out (03). Which version the card shows is the picture panel's (ADR-0021: "Use
 * original" there writes shown_asset_id); an item that chose its original the older way
 * (`use_original`, which stops its polish job) gets "Cut out" here to start them again.
 */
export function CutoutPanel({ item }: { item: Row }) {
  const { account, library, notify, sync } = useApp();
  const assets = library.assets.get(item.id);
  const product = library.products.get(item.id);
  const running = useCutoutRunning(item.id);
  const state = cutoutState(item, product, assets, running);
  if (state === null) return null;
  const params = (product?.polish_params as Record<string, unknown> | null | undefined) ?? {};
  // Pushed at once, not after the sync's push delay: the server queues the new job inside the
  // push, and the same run's pull brings it to the cut-out queue (phase-7, padding/shadow speed).
  const write = (patch: Record<string, unknown>) =>
    void act(notify, async () => {
      await account.write('product_details', item.id, { polish_params: patch });
      void sync.sync().catch(() => undefined);
    });
  const original = state === 'original';
  const padding = typeof params.padding_pct === 'number' ? params.padding_pct : PADDING.normal;
  const preset =
    (Object.keys(PADDING) as (keyof typeof PADDING)[]).find((k) => PADDING[k] === padding) ?? '';
  const shadow =
    typeof params.shadow === 'string' && (SHADOWS as readonly string[]).includes(params.shadow)
      ? params.shadow
      : 'soft';
  const rerun = state === 'ready' || state === 'failed' || state === 'none' || original;
  const Icon = CUTOUT_ICON[state];
  return (
    <section data-cutout-panel={state} className="rounded-xl bg-ink/[0.03] px-4 py-3.5">
      {/* One fixed line, with or without Re-run (h-7 less -my-1): the panel never jumps. */}
      <div className="flex h-5 items-center gap-2">
        <h3 className="mr-auto text-[11.5px] font-medium text-muted">{t('cutout.title')}</h3>
        {rerun && (
          <Button
            variant="ghost"
            size="sm"
            className="-my-1 -mr-2 text-ink/75 hover:text-ink [&_svg]:size-3.5"
            onClick={() =>
              write(original ? { use_original: null } : { run: (Number(params.run) || 0) + 1 })
            }
          >
            <RefreshCw aria-hidden />
            {state === 'none' || original ? t('cutout.start') : t('cutout.rerun')}
          </Button>
        )}
      </div>
      <p
        role="status"
        className={cn(
          'mt-1.5 flex items-center gap-2 text-[12.5px]',
          state === 'failed' ? 'text-danger' : 'text-ink/80',
        )}
      >
        <Icon
          aria-hidden
          className={cn('size-3.5 shrink-0', state === 'running' && 'animate-spin')}
        />
        {t(`cutout.state.${state}`)}
      </p>
      {state !== 'disabled' && !original && (
        <div className="mt-3 space-y-2.5 text-[12.5px]">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">{t('cutout.padding')}</span>
            <Segmented
              type="single"
              value={preset}
              aria-label={t('cutout.padding')}
              onValueChange={(v) =>
                v && v !== preset && write({ padding_pct: PADDING[v as keyof typeof PADDING] })
              }
            >
              {(Object.keys(PADDING) as (keyof typeof PADDING)[]).map((k) => (
                <SegmentedItem key={k} value={k}>
                  {t(`cutout.padding.${k}`)}
                </SegmentedItem>
              ))}
            </Segmented>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">{t('cutout.shadow')}</span>
            <Segmented
              type="single"
              value={shadow}
              aria-label={t('cutout.shadow')}
              onValueChange={(v) => v && v !== shadow && write({ shadow: v })}
            >
              {SHADOWS.map((k) => (
                <SegmentedItem key={k} value={k}>
                  {t(`cutout.shadow.${k}`)}
                </SegmentedItem>
              ))}
            </Segmented>
          </div>
        </div>
      )}
    </section>
  );
}

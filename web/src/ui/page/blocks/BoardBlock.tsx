// A whiteboard on a collection page (WP-10.16, ADR-0013 §3; the user, 2026-11-07: whiteboards "as
// Craft has them", on Excalidraw). A framed board at its own height, all canvas: no title bar (the
// user, 2026-11-29: "Get rid of organization bar"). Its title is a small glass label at its top
// left that a named board shows while the pointer is over it (any board in full screen, or while
// it is being named), and everything else is on the board's one dock (board/BoardDock.tsx): "Add from
// collection" opens over the dock's tile, the zoom fits, full screen. At rest the board shows its
// drawing only (round 3, 2026-12-01; the user: "Not on by default", and of its toolbar on
// 2026-11-29: "right in my face"): the dock shows when the user reaches for the board (BoardDock
// says when), and on a touch screen only once it is tapped into ("Tap to edit"). Excalidraw loads
// only when the board comes near the screen (board/BoardStage.tsx, a lazy chunk); until then a
// faint sheen passes over the grid. The board's bottom edge is its height handle: its pill shows
// on hover of that edge or on focus, and it drags (or takes the arrows) to change the height, kept
// in the block's props; a double-click puts the height back. Full screen
// is the same board in the browser's top layer (the frame is a <dialog> that turns modal), so
// nothing reloads and Excalidraw's undo history stays; it grows out of the frame and Escape brings
// it back. Cards dragged from the page onto the board are pinned where they land. The theme follows
// the page. Until it is clicked (or tapped, on a phone) the board lets the page scroll past it.
// Keys pressed anywhere on it (its title bar, its buttons, the resize edge, the canvas) stay on
// it: the library's shortcuts and the page's ⌘Z listen on window and must not act behind it.
import '../board/asset_path';
import '../board/board.css';
import { useDndMonitor } from '@dnd-kit/core';
import { GripHorizontal, ImagePlus, Maximize2, Presentation } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { elementItem, nodesToElements } from '@/core/page/board';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useUi } from '@/ui/library/ui-state';
import type { StageHandle } from '../board/BoardStage';
import { ItemPicker } from '../board/ItemPicker';
import { boardView, type BoardView } from '../board/scene';
import { usePage } from '../context';
import { useDragState } from '../dnd/state';
import { InlineText } from '../InlineText';
import { useItemHandlers } from '../items/handlers';
import { pageLook } from '../look';
import type { BlockProps } from './registry';
import { CSS_EASE_OUT, easeOut, MS_SLOW } from '@/ui/kit/motion';
import { Tip } from '@/ui/kit/popover';

// Excalidraw registers its fonts when its chunk first runs, so the asset path is set here, in the
// page's own chunk (asset_path above), before the board's chunk can load.
const BoardStage = lazy(() => import('../board/BoardStage'));

export const BOARD_HEIGHT = { min: 240, max: 1600, default: 480 } as const;

export function boardHeight(props: Record<string, unknown>): number {
  const h = typeof props.height === 'number' && Number.isFinite(props.height) ? props.height : 0;
  return h ? clampHeight(h) : BOARD_HEIGHT.default;
}

const clampHeight = (h: number) =>
  Math.min(BOARD_HEIGHT.max, Math.max(BOARD_HEIGHT.min, Math.round(h)));

const EMPTY: never[] = [];

/**
 * The board block's part in the dock: `tools` holds it open (the picker, full screen, a touch
 * board tapped into, which has no hover); `locked` hides every tool of a touch board until "Tap to
 * edit", whatever else holds (a selection left on it, a hover a tap left behind).
 */
export function boardChrome({
  coarse,
  active,
  full,
  picker,
}: {
  coarse: boolean;
  active: boolean;
  full: boolean;
  picker: boolean;
}): { tools: boolean; locked: boolean } {
  return { tools: picker || full || (coarse && active), locked: coarse && !active && !full };
}

/** The library's light or dark, as <html data-theme> says (prefs/theme.ts). */
function useRootTheme(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(read()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

/** True once `ref` has come within `margin` of the screen (and from then on). */
function useNear(ref: RefObject<HTMLElement | null>, margin = '1200px'): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    // The margin counts from the library's main scroller (LibraryScreen), not the window: with the
    // window as the root, the scroller's clip comes first and the margin never applies, so the
    // board waited until it was on screen (round 2, 2026-11-29; media.tsx had the same mistake).
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), {
      root: el.closest('.main-scroll'),
      rootMargin: margin,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near, ref, margin]);
  return near;
}

function useCoarsePointer(): boolean {
  const query = '(pointer: coarse)';
  const [coarse, setCoarse] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setCoarse(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return coarse;
}

const insetOf = (r: DOMRect) =>
  `inset(${r.top}px ${window.innerWidth - r.right}px ${window.innerHeight - r.bottom}px ${r.left}px round 18px)`;
const OPEN = 'inset(0px 0px 0px 0px round 0px)';

type Drop = { ids: string[]; at?: { clientX: number; clientY: number } };

export function BoardBlock({ block }: BlockProps) {
  const ctx = usePage();
  const { run, page, style } = ctx;
  const ui = useUi();
  const handlers = useItemHandlers();
  const drag = useDragState();
  const reduce = useReducedMotion();
  const coarse = useCoarsePointer();
  const rootTheme = useRootTheme();
  const theme = pageLook(style).colors ?? rootTheme;

  const id = block.id;
  const title = typeof block.props.title === 'string' ? block.props.title.trim() : '';
  const saved = boardHeight(block.props);
  const [live, setLive] = useState<number | null>(null);
  const height = live ?? saved;
  const nodes = page.boards.get(id) ?? EMPTY;
  const view = useMemo(() => boardView(block.props), [block.props]);
  const onBoard = useMemo(
    () => new Set(nodesToElements(nodes).flatMap((e) => elementItem(e) ?? [])),
    [nodes],
  );

  const root = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDialogElement>(null);
  const stageBox = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle | null>(null);
  const near = useNear(root);
  const [loaded, setLoaded] = useState(false);
  const [full, setFull] = useState(false);
  const [active, setActive] = useState(false);
  const [picker, setPicker] = useState(false);
  // The dock's tile the picker opens over.
  const [pickerAt, setPickerAt] = useState<HTMLElement | null>(null);
  const [hint, setHint] = useState(false);
  const [over, setOver] = useState(false);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const keep = useRef<BoardView | null>(null);
  const from = useRef<DOMRect | null>(null);
  const escBusy = useRef(false);
  const waiting = useRef<Drop[]>([]);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fresh = ctx.fresh === id;

  // The frame is an open, non-modal dialog until it goes full screen. The attribute, not show():
  // show() would move the focus (and scroll the page) to the board.
  useLayoutEffect(() => {
    const el = shell.current;
    if (el && !el.open) el.setAttribute('open', '');
    setContainer(el);
  }, []);

  const setTitle = (v: string) => void run((ed) => ed.updateBlock(id, { title: v || null }));

  const writeHeight = (h: number, coalesce = false) => {
    if (h === saved) {
      setLive(null);
      return;
    }
    setLive(h);
    void run((ed) => ed.updateBlock(id, { height: h }, { coalesce }))
      .then(() => ctx.whenPage((p) => boardHeight(p.byId.get(id)?.props ?? {}) === h, 1500))
      .finally(() => setLive((now) => (now === h ? null : now)));
  };

  // -- full screen -------------------------------------------------------------------------

  const enter = () => {
    if (full || !shell.current) return;
    from.current = shell.current.getBoundingClientRect();
    keep.current = stage.current?.view() ?? null;
    setPicker(false);
    setFull(true);
  };

  const exit = (then?: () => void) => {
    const el = shell.current;
    if (!full || !el) {
      then?.();
      return;
    }
    keep.current = stage.current?.view() ?? null;
    setPicker(false);
    const done = () => {
      setFull(false);
      then?.();
    };
    const to = spacer.current?.getBoundingClientRect();
    if (reduce || !to) return done();
    el.animate([{ clipPath: OPEN }, { clipPath: insetOf(to) }], {
      duration: MS_SLOW,
      easing: CSS_EASE_OUT,
    }).finished.then(done, done);
  };

  useLayoutEffect(() => {
    const el = shell.current;
    if (!el) return;
    const modal = el.matches(':modal');
    if (full && !modal) {
      el.close();
      el.showModal();
      if (keep.current) {
        stage.current?.showView(keep.current, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
      }
      const r = from.current;
      if (r && !reduce) {
        el.animate([{ clipPath: insetOf(r) }, { clipPath: OPEN }], {
          duration: MS_SLOW,
          easing: CSS_EASE_OUT,
        });
      }
      stage.current?.focus();
    } else if (!full && modal) {
      el.close();
      el.setAttribute('open', '');
      const box = stageBox.current?.getBoundingClientRect();
      if (keep.current && box) stage.current?.showView(keep.current, box);
    }
  }, [full, reduce]);

  // The dialog's own close request (Escape where the key handler above did not take it) never
  // closes it outright: it leaves full screen the same way, unless the board was busy.
  useEffect(() => {
    const el = shell.current;
    if (!el) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      if (!escBusy.current) exit();
      escBusy.current = false;
    };
    el.addEventListener('cancel', onCancel);
    return () => el.removeEventListener('cancel', onCancel);
  });

  // The item overlay is drawn on the page: full screen steps aside first. Then the focus leaves the
  // board: the board keeps its keys from the window (Delete, the arrows) and the overlay listens
  // for its keys there, so with the focus left on the board Escape never closed the item and an
  // arrow moved what was selected on the board behind it (review of round 2, 2026-11-29). A frame
  // later, because leaving full screen closes the board's dialog, which gives the focus back to it.
  const openItem = (itemId: string) =>
    exit(() => {
      ui.openItem(itemId);
      requestAnimationFrame(() => {
        const focus = document.activeElement;
        if (focus instanceof HTMLElement && root.current?.contains(focus)) focus.blur();
      });
    });

  // -- the page's cards dropped on the board -------------------------------------------------

  const pointer = useRef<{ x: number; y: number } | null>(null);
  const inside = () => {
    const p = pointer.current;
    const r = stageBox.current?.getBoundingClientRect();
    return Boolean(p && r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom);
  };
  const track = useRef((e: PointerEvent | TouchEvent) => {
    const touch = 'touches' in e ? (e.touches[0] ?? e.changedTouches[0]) : null;
    const x = touch ? touch.clientX : (e as PointerEvent).clientX;
    const y = touch ? touch.clientY : (e as PointerEvent).clientY;
    if (Number.isFinite(x) && Number.isFinite(y)) pointer.current = { x, y };
  });
  const stopTracking = () => {
    window.removeEventListener('pointermove', track.current, true);
    window.removeEventListener('touchmove', track.current, true);
  };
  useEffect(() => stopTracking, []);

  const addItems = (ids: string[], at?: Drop['at']) => {
    if (stage.current) void stage.current.addItems(ids, at);
    else waiting.current.push({ ids, at });
  };

  const isItem = (data: unknown): data is { type: 'item'; itemId: string } =>
    (data as { type?: string } | undefined)?.type === 'item' &&
    typeof (data as { itemId?: unknown }).itemId === 'string';

  useDndMonitor({
    onDragStart(e) {
      if (!isItem(e.active.data.current) || full) return;
      const a = e.activatorEvent as PointerEvent | TouchEvent | null;
      if (a) track.current(a);
      window.addEventListener('pointermove', track.current, true);
      window.addEventListener('touchmove', track.current, { capture: true, passive: true });
    },
    onDragMove(e) {
      if (!isItem(e.active.data.current) || full) return;
      const now = inside();
      if (now !== over) setOver(now);
    },
    onDragEnd(e) {
      stopTracking();
      const data = e.active.data.current;
      const hit = isItem(data) && !full && inside();
      setOver(false);
      if (!hit || !pointer.current) return;
      const sel = handlers.selection;
      const ids = sel.has(data.itemId) && sel.size > 1 ? [...sel] : [data.itemId];
      addItems(ids, { clientX: pointer.current.x, clientY: pointer.current.y });
      setActive(true);
    },
    onDragCancel() {
      stopTracking();
      setOver(false);
    },
  });

  // -- activity: the wheel and touches go to the board once it is clicked into ---------------

  useEffect(() => {
    if (!active) return;
    const off = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setActive(false);
    };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [active]);

  const passWheel = () => {
    setHint(true);
    if (hintTimer.current) clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(false), 1400);
  };
  useEffect(
    () => () => {
      if (hintTimer.current) clearTimeout(hintTimer.current);
    },
    [],
  );

  const onReady = (h: StageHandle | null) => {
    stage.current = h;
    if (!h) return;
    setLoaded(true);
    for (const w of waiting.current.splice(0)) void h.addItems(w.ids, w.at);
  };

  // -- resizing --------------------------------------------------------------------------------

  const resizing = useRef<{ y: number; h: number } | null>(null);
  const onResizeDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizing.current = { y: e.clientY, h: height };
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const r = resizing.current;
    if (r) setLive(clampHeight(r.h + e.clientY - r.y));
  };
  const onResizeUp = (e: React.PointerEvent) => {
    const r = resizing.current;
    if (!r) return;
    resizing.current = null;
    writeHeight(clampHeight(r.h + e.clientY - r.y));
  };
  const onResizeKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 160 : 40;
    const next =
      e.key === 'ArrowDown'
        ? height + step
        : e.key === 'ArrowUp'
          ? height - step
          : e.key === 'Home'
            ? BOARD_HEIGHT.min
            : e.key === 'End'
              ? BOARD_HEIGHT.max
              : null;
    if (next === null) return;
    e.preventDefault();
    writeHeight(clampHeight(next), true);
  };

  /** "Add from collection": over the dock's tile (a second press closes it). */
  const pickFrom = (anchor: HTMLElement) => {
    if (picker && pickerAt === anchor) {
      setPicker(false);
      return;
    }
    setPickerAt(anchor);
    setPicker(true);
  };

  const name = title || t('page.board.untitled');
  const dragging = drag.active?.type === 'item' && !full;
  const chrome = boardChrome({ coarse, active, full, picker: picker && pickerAt !== null });

  return (
    <div
      ref={root}
      data-block-kind="board"
      // The library's keys leave a board alone (organize/shortcuts.ts), whatever has the focus.
      data-board=""
      className="board"
      data-full={full ? '' : undefined}
      data-tools={chrome.tools ? '' : undefined}
      data-locked={chrome.locked ? '' : undefined}
      style={{ ['--board-h' as string]: `${height}px` }}
      // After the board's own handlers (the resize edge's arrows, the title's Enter), before
      // window's: Delete there would trash the cards selected on the page, an arrow move them.
      onKeyDown={(e) => e.stopPropagation()}
    >
      {full && (
        <div ref={spacer} className="board-spacer" style={{ height }} aria-hidden>
          <Maximize2 className="size-4" />
          <span>{t('page.board.inFull')}</span>
        </div>
      )}
      <dialog
        ref={shell}
        className="board-shell"
        role={full ? undefined : 'group'}
        aria-label={name}
        data-loaded={loaded ? '' : undefined}
        data-drop={dragging ? (over ? 'over' : 'ready') : undefined}
        onKeyDownCapture={(e) => {
          if (e.key !== 'Escape' || !full) return;
          // Decided before Excalidraw sees the key (it keeps Escape for itself): a selection, a
          // tool, a menu or typing takes it first; otherwise it leaves full screen.
          const target = e.target as HTMLElement;
          escBusy.current =
            picker ||
            Boolean(target.closest('input, textarea, [contenteditable="true"], [role="menu"]')) ||
            (stage.current?.busy() ?? false);
          if (escBusy.current) return;
          e.preventDefault();
          escBusy.current = true;
          exit();
        }}
      >
        <div
          ref={stageBox}
          className="board-stage"
          data-active={active || full ? '' : undefined}
          onPointerDownCapture={() => !active && setActive(true)}
        >
          <div className="board-title" data-titled={title ? '' : undefined}>
            <span className="board-title-icon" aria-hidden>
              <Presentation className="size-3.5" />
            </span>
            <InlineText
              value={title}
              placeholder={t('page.board.untitled')}
              aria-label={t('page.board.title')}
              autoFocus={fresh && !full}
              onFocus={() => fresh && ctx.clearFresh()}
              onCommit={setTitle}
              className="board-title-text"
              wrapClassName="min-w-0"
              maxLength={120}
              singleLine
            />
            {full && (
              <kbd className="board-esc" aria-hidden>
                {t('page.board.esc')}
              </kbd>
            )}
          </div>
          <ItemPicker
            open={picker && pickerAt !== null}
            onOpenChange={setPicker}
            container={container}
            onBoard={onBoard}
            onPick={(itemId) => addItems([itemId])}
            inline={!full}
            anchor={pickerAt}
          />
          {near && (
            <Suspense fallback={null}>
              <BoardStage
                boardId={id}
                nodes={nodes}
                theme={theme}
                view={view}
                full={full}
                active={active}
                write={async (els) => {
                  const out = await run((ed) => ed.writeBoard(id, els));
                  if (out === undefined) throw new Error('board write failed');
                  return out;
                }}
                // The last view is not a page edit: setBoardView keeps it off the undo stack.
                saveView={(v) => void run((ed) => ed.setBoardView(id, v))}
                openItem={openItem}
                name={name}
                pickerOpen={picker && pickerAt !== null}
                onPick={pickFrom}
                onToggleFull={() => (full ? exit() : enter())}
                onPassWheel={passWheel}
                onReady={onReady}
              />
            </Suspense>
          )}
          <AnimatePresence>
            {!loaded && (
              <motion.div
                key="skeleton"
                className="board-skeleton"
                aria-hidden
                initial={false}
                exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0 }}
                transition={easeOut}
              />
            )}
          </AnimatePresence>
          {coarse && !active && !full && (
            <button
              type="button"
              className="board-shield"
              aria-label={t('page.board.tapToEdit')}
              onClick={() => setActive(true)}
            >
              <span className="board-chip">{t('page.board.tapToEdit')}</span>
            </button>
          )}
          <AnimatePresence>
            {hint && !active && !full && (
              <motion.span
                key="hint"
                className="board-chip board-chip-hint"
                initial={reduce ? false : { opacity: 0, y: 6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.98 }}
                transition={{ type: 'spring', stiffness: 520, damping: 34 }}
              >
                {t('page.board.clickToZoom')}
              </motion.span>
            )}
            {dragging && over && (
              <motion.span
                key="drop"
                className="board-chip board-chip-center board-chip-accent"
                initial={reduce ? false : { opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ type: 'spring', stiffness: 600, damping: 30 }}
              >
                <ImagePlus className="size-3.5" aria-hidden />
                {t('page.board.dropHere')}
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </dialog>
      {!full && (
        <Tip label={t('page.board.resizeHint')} side="bottom" container={container}>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t('page.board.resize')}
            aria-description={t('page.board.resizeReset')}
            aria-valuemin={BOARD_HEIGHT.min}
            aria-valuemax={BOARD_HEIGHT.max}
            aria-valuenow={height}
            tabIndex={0}
            className={cn('board-resize', live !== null && 'board-resize-live')}
            onPointerDown={onResizeDown}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeUp}
            onPointerCancel={() => {
              resizing.current = null;
              setLive(null);
            }}
            onKeyDown={onResizeKey}
            onDoubleClick={() => writeHeight(BOARD_HEIGHT.default)}
          >
            <span className="board-resize-grip" aria-hidden>
              <GripHorizontal className="size-3.5" />
            </span>
          </div>
        </Tip>
      )}
    </div>
  );
}

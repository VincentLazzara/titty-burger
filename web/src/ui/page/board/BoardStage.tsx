// A whiteboard's canvas (WP-10.16, ADR-0013 §3; the user, 2026-11-07: whiteboards "as Craft has
// them", on Excalidraw). Loaded only when a board comes near the screen (BoardBlock imports this
// module lazily), so Excalidraw and its styles stay out of the page until then; its fonts come
// from the site (asset_path.ts, imported first).
//
// The scene is the board's node blocks (scene.ts BoardSync): edits are written a moment after
// they happen and when the pointer lifts; another browser's edits merge in, outside Excalidraw's
// undo history, and wait while the user drags or types. Library items are image elements linked
// to the item, drawn from the display cache (files.ts), and drawn again when the item's picture
// changes; a double-click opens the item. Images and files from outside are refused, since the
// web library uploads nothing. A write that fails is tried again; an element too large to store
// is said in a toast (scene.ts). Every notice of the board's, and every toast Excalidraw raises
// itself, goes to the app's toast line (useApp().notify; round 3, 2026-12-01: one toast style),
// and in full screen, where the board is in the top layer over that line, to the same toast
// drawn in the board.
//
// The board shows none of Excalidraw's own chrome (the user, 2026-11-29: three toolbars, a sidebar,
// undo buttons and a tutorial were "in the way"): no menu, no toolbar, no zoom or undo bar, no
// library sidebar, no welcome and no hints (board.css hides what Excalidraw draws regardless). Its
// one toolbar is the dock at the bottom right (BoardDock), on intent only: the canvas carries
// data-tools while a tool other than Select is on or something is selected (board.css shows the
// dock then, and while the pointer is over the board or the focus is in it); undo, redo and the
// rest are Excalidraw's keys, and its right-click menu stays. What is selected gets a small glass bar beside it
// (SelectionBar): the font, size, ink, paper and alignment of every selected text at once, Group
// (a glass cell behind them, notes.ts) and Ungroup, and Open for a pinned item. ⌘G and ⇧⌘G group
// and ungroup the same way. The board's own tools: N places a note (a card that wraps its text and
// grows with it), C a column (a frame whose cards stack, notes.ts layoutColumns); text pasted onto
// the board becomes one note, not a text per line. New text is the board's sans, not Excalidraw's
// hand lettering, and new shapes are drawn clean.
//
// Inline, a board lets the page scroll past it until it is clicked; keys pressed on it stay on
// it, so the library's shortcuts (Delete moves selected cards to the trash) never fire there.
//
// A board opens on what it holds, inside the room its dock leaves (scene.ts fitView), and fits
// again when it changes size until the user moves the view. A view the user left that still shows
// everything is kept. The dock's zoom fits it the same way. Index cards of items without a picture
// are drawn in the board's light or dark (files.ts).
import './asset_path';
import '@excalidraw/excalidraw/index.css';
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
  newElementWith,
  restoreElements,
} from '@excalidraw/excalidraw';
import type {
  AppState,
  BinaryFileData,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
  UIOptions,
} from '@excalidraw/excalidraw/types';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { elementItem, type BoardElement, type BoardNode } from '@/core/page/board';
import { QuickNoteDraft } from '@/data/drafts';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Toasts, type Toast } from '@/ui/app/toasts';
import { tileTitle } from '../items/Tile';
import {
  BoardDock,
  COMPACT_BOARD,
  dockIntent,
  selectedOf,
  setTool,
  useDockTool,
  useSelected,
} from './BoardDock';
import {
  itemPicture,
  pictureFiles,
  pictureKey,
  pictureKnown,
  picturesToMake,
  pictureShapes,
  refitItems,
  type ItemPicture,
} from './files';
import {
  boundTextPosition,
  cellSkeleton,
  columnSkeleton,
  containerHeight,
  FONTS,
  frameAt,
  frameGrounds,
  groupPlan,
  kindOf,
  layoutColumns,
  noteSkeleton,
  pastedNoteText,
  repairScene,
  SANS,
  selectedIds,
  selectionInfo,
  textTargets,
  ungroupPlan,
  type FrameGround,
  type SelectionInfo,
  type Skeleton,
} from './notes';
import {
  BoardSync,
  boardView,
  chromeVars,
  clientToScene,
  firstContent,
  fitView,
  freeSpot,
  gridSpacing,
  imageRefusal,
  itemAt,
  placeItems,
  readRescue,
  sameView,
  sceneBounds,
  sceneSignature,
  scrollFor,
  takeBack,
  viewCenter,
  viewOf,
  viewShows,
  type BoardRescue,
  type BoardView,
  type Insets,
} from './scene';
import { boardKey } from './keys';
import { keepOffsets } from './offsets';
import { barPlace, SelectionBar, type Align, type BarPlace } from './SelectionBar';

export interface StageHandle {
  /** Pins library items on the board: where a card was dropped, else in the middle of the view. */
  addItems(itemIds: readonly string[], at?: { clientX: number; clientY: number }): Promise<void>;
  /** Zooms to show everything on the board. */
  fit(): void;
  /** The view now, to keep it while the board changes size. */
  view(): BoardView | null;
  /** Puts `view` in the middle of a board of `size`. */
  showView(view: BoardView, size: { width: number; height: number }): void;
  /** True when Escape has something to do on the board (a selection, a menu, a tool, typing). */
  busy(): boolean;
  focus(): void;
  toast(message: string): void;
}

export interface StageProps {
  boardId: string;
  /** The board's live node blocks. */
  nodes: readonly BoardNode[];
  theme: 'light' | 'dark';
  view: BoardView | null;
  full: boolean;
  /** The user clicked into the board: the wheel pans and zooms it instead of the page. */
  active: boolean;
  write(elements: readonly BoardElement[]): Promise<unknown>;
  saveView(view: BoardView): void;
  openItem(itemId: string): void;
  /** The board's name, which names its tool dock. */
  name: string;
  /** The item picker is open over the dock's "Add from collection". */
  pickerOpen: boolean;
  /** "Add from collection": the picker opens over `anchor` (the dock's tile). */
  onPick(anchor: HTMLElement): void;
  onToggleFull(): void;
  /** A wheel went past an inactive board to the page. */
  onPassWheel(): void;
  onReady(handle: StageHandle | null): void;
}

type Scene = readonly BoardElement[];
type El = BoardElement & Record<string, unknown>;

const UI_OPTIONS: Partial<UIOptions> = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    saveAsImage: false,
    toggleTheme: null,
  },
  // Pictures come only from the library ("Add from collection", or a card dropped on the board).
  tools: { image: false },
};

const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
};

function readLibrary(key: string): LibraryItems {
  try {
    const raw = localStorage.getItem(key);
    const items = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(items) ? (items as LibraryItems) : [];
  } catch {
    return [];
  }
}

/** The chrome over the canvas: the dock (Excalidraw's own is hidden, board.css). */
const CHROME = '.board-dock';
/** Before the chrome can be measured: the dock at the bottom. */
const DEFAULT_INSETS: Insets = { top: 16, right: 16, bottom: 64, left: 16 };
const EDGE = 16;
const CLEAR = 12;

/** The room the dock takes at the board's edges, measured. */
function chromeInsets(host: HTMLElement | null): Insets {
  const r = host?.getBoundingClientRect();
  if (!host || !r || !r.width || !r.height) return DEFAULT_INSETS;
  const out: Insets = { top: EDGE, right: EDGE, bottom: EDGE, left: EDGE };
  const mid = r.top + r.height / 2;
  let seen = false;
  for (const el of host.querySelectorAll(CHROME)) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    seen = true;
    if (b.bottom <= mid) out.top = Math.max(out.top, b.bottom - r.top + CLEAR);
    else if (b.top >= mid) out.bottom = Math.max(out.bottom, r.bottom - b.top + CLEAR);
  }
  return seen ? out : DEFAULT_INSETS;
}

const easeOut = (x: number) => 1 - (1 - x) ** 3;

/** How long a notice stays in a full-screen board: the app's info toast's time (SignedIn). */
const NOTICE_MS = 4000;

function busyState(s: AppState): boolean {
  return Boolean(
    s.editingTextElement ||
    s.newElement ||
    s.multiElement ||
    s.resizingElement ||
    s.isResizing ||
    s.isRotating ||
    s.selectedElementsAreBeingDragged,
  );
}

/**
 * The scene with what a merge left broken repaired (notes.ts repairScene), each repaired element
 * a new version, so the repair is written and every browser ends on the same scene.
 */
function repaired<T extends BoardElement>(elements: readonly T[]): T[] {
  const fixes = new Map(repairScene(elements).map((e) => [e.id, e]));
  if (!fixes.size) return [...elements];
  return elements.map((e) => {
    const f = fixes.get(e.id);
    return f ? (newElementWith(e as never, f as never) as unknown as T) : e;
  });
}

/** Waits (a little) for one of Excalidraw's fonts, so text is measured in it. */
async function loadFont(family: number): Promise<void> {
  const f = FONTS.find((x) => x.id === family);
  if (!f || typeof document === 'undefined' || !document.fonts?.load) return;
  await Promise.race([
    document.fonts.load(`20px "${f.css}"`).catch(() => undefined),
    new Promise((r) => setTimeout(r, 1500)),
  ]);
}

export default function BoardStage(props: StageProps) {
  const app = useApp();
  const live = useRef({ props, app });
  live.current = { props, app };
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const [ready, setReady] = useState<ExcalidrawImperativeAPI | null>(null);
  const host = useRef<HTMLDivElement>(null);
  // A narrow board gets the compact dock (BoardDock): five tiles and a menu.
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setCompact(w < COMPACT_BOARD);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pointer = useRef(false);
  const count = useRef(-1);
  const lastView = useRef<BoardView | null>(props.view);
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pictures = useRef(new Map<string, ItemPicture>());
  const asked = useRef(new Set<string>());
  // 'fit': the board shows what it holds and fits again on a resize; 'kept': it opened on the
  // user's view, kept while that shows everything; 'off': the user has moved the view.
  const autoFit = useRef<'fit' | 'kept' | 'off'>('fit');
  const fitted = useRef<{ scrollX: number; scrollY: number; zoom: number } | null>(null);
  const tween = useRef(0);
  // The user has pressed, wheeled or typed on the canvas: a scroll after that is theirs.
  const touched = useRef(false);
  const libraryKey = `saver.board.library.${app.account.userId}`;
  const [tool, seeTool] = useDockTool();
  const [selected, seeSelected] = useSelected();
  const [zoom, setZoom] = useState(100);
  // The selection's bar: what is selected and where the bar stands.
  const [bar, setBar] = useState<{ info: SelectionInfo; place: BarPlace } | null>(null);
  const barKey = useRef('');
  const laidOut = useRef('');
  // The frames' grounds under the canvas (columns), in scene units; the layer follows the view.
  const [grounds, setGrounds] = useState<FrameGround[]>([]);
  const groundsKey = useRef('');
  const under = useRef<HTMLDivElement>(null);
  // The board's dialog: the dock's tips are drawn in it, so they show in full screen too.
  const [shell, setShell] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setShell(host.current?.closest('dialog') ?? null), []);

  const [sync] = useState(
    () =>
      new BoardSync(props.nodes, {
        write: (els) => live.current.props.write(els),
        onSkipped: () => toast(t('page.error.too_large')),
        apply: (els) =>
          api.current?.updateScene({
            // Fresh copies: Excalidraw edits its elements in place, and these are the page's rows.
            // A merge works element by element: what it left broken between elements (a frame or
            // a card deleted under its contents, a note's text off its card) is repaired.
            elements: repaired(structuredClone(els)) as never,
            captureUpdate: CaptureUpdateAction.NEVER,
          }),
      }),
  );

  // What was not stored when the page last went (a reload, a closed tab; round 2): Firefox drops
  // an IndexedDB write started then, so it is kept in localStorage at once, with the drafts' own
  // helper (data/drafts.ts rescue), and taken back on the next load (below).
  const [rescues] = useState(
    () => new QuickNoteDraft(app.local, app.organize, `board:${props.boardId}`),
  );
  // A rescue taken back but not stored yet: kept again if the page goes before it is.
  const waitingBack = useRef<BoardRescue | null>(null);

  const scene = (): Scene =>
    (api.current?.getSceneElementsIncludingDeleted() as unknown as Scene | undefined) ??
    sync.elements();

  /**
   * Gives the scene's item images the pictures held, replacing a file that shows an older one, and
   * makes the pictures this browser lacks or holds out of date (a new picture, a card's new title).
   */
  const ensureFiles = () => {
    const a = api.current;
    const { library, cache } = live.current.app;
    if (!a || !library.ready) return;
    let els = scene();
    const theme = live.current.props.theme;
    const keyOf = (item: string) =>
      pictureKey(
        item,
        library.index.byId.get(item),
        library.assets.get(item),
        theme,
        library.products.get(item),
      );
    // A picture of another shape (a square cut-out where the photo was 4:3) re-fits its elements
    // first: Excalidraw would stretch it into the old box. The board writes them (onChange). Only
    // to the picture the item shows now, and only elements still shaped as they were pinned.
    const refit = refitItems(els, pictures.current, {
      keyOf,
      shapesOf: (item) => pictureShapes(library.assets.get(item)),
      knows: (key) => {
        const item = key.split(':')[0];
        return pictureKnown(key, item, library.assets.get(item));
      },
    });
    if (refit.length) {
      const by = new Map(refit.map((e) => [e.id, e]));
      els = els.map((e) => by.get(e.id) ?? e);
      a.updateScene({ elements: els as never, captureUpdate: CaptureUpdateAction.NEVER });
    }
    const files = a.getFiles();
    const { add, stale } = pictureFiles(els, files, pictures.current);
    // Excalidraw keeps a file it already has (addFiles skips its id): the old one goes first.
    // getFiles() is its live map, so this removes it there.
    for (const id of stale) delete (files as Record<string, unknown>)[id];
    if (add.length) a.addFiles(add as unknown as BinaryFileData[]);
    for (const { item, key } of picturesToMake(els, pictures.current, asked.current, keyOf)) {
      const ask = `${item}|${key}`;
      asked.current.add(ask);
      itemPicture(
        item,
        library.index.byId.get(item),
        library.assets.get(item),
        cache,
        theme,
        library.products.get(item),
      )
        .then(
          (pic) => {
            // A later picture (or theme) may have come first: keep the one the item shows now.
            const now = live.current.app.library;
            const key = pictureKey(
              item,
              now.index.byId.get(item),
              now.assets.get(item),
              live.current.props.theme,
              now.products.get(item),
            );
            if (pic.key !== key) return;
            pictures.current.set(item, pic);
            ensureFiles();
          },
          () => undefined,
        )
        .finally(() => asked.current.delete(ask));
    }
  };

  // Another browser's nodes (and this one's coming back) merge into the scene. A board the user
  // has not touched yet fits what arrived too: on a first sync the nodes come in pages, and the
  // first page alone is not the board. Once they press, wheel or type, the view is theirs.
  useEffect(() => {
    if (!sync.remote(props.nodes)) return;
    ensureFiles();
    if (autoFit.current !== 'off' && !touched.current) requestAnimationFrame(autoFitNow);
  }, [props.nodes, sync]);

  // The library arrives after the board on a cold start: then the pictures can be made. An item's
  // picture or title that changes later is drawn again, and so is a product's when its cut-out
  // or its "use the original" changes.
  useEffect(() => {
    ensureFiles();
  }, [
    app.library.ready,
    app.library.index,
    app.library.assets,
    app.library.products,
    ready,
    props.theme,
  ]);

  // Leaving writes what is still waiting: the scene, and a view not saved yet.
  useEffect(
    () => () => {
      void sync.flush();
      if (viewTimer.current) saveViewNow();
      cancelAnimationFrame(tween.current);
    },
    [sync],
  );

  // As the page goes, what is not stored yet is kept at once (an IndexedDB write started now is
  // dropped by Firefox): the scene's unstored edits, a view not saved yet, and a rescue taken back
  // but not stored yet.
  useEffect(() => {
    const onHide = () => {
      const edits = sync.unsaved();
      const view = viewTimer.current ? unsavedView() : null;
      const old = waitingBack.current;
      const ids = new Set(edits.map((e) => e.el.id));
      const rescue: BoardRescue = {
        edits: [...edits, ...(old?.edits ?? []).filter((e) => !ids.has(e.el.id))],
        view: view ? { to: view, base: live.current.props.view } : (old?.view ?? null),
      };
      if (!rescue.edits.length && !rescue.view) return;
      rescues.rescue({ id: live.current.props.boardId, text: JSON.stringify(rescue) });
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [sync, rescues]);

  /** The board's size now (Excalidraw's own state may not have caught up with a resize yet). */
  const boardSize = () => {
    const h = host.current;
    const s = api.current?.getAppState();
    return {
      width: h?.clientWidth || s?.width || 0,
      height: h?.clientHeight || s?.height || 0,
    };
  };

  /** The scroll and zoom that show the whole scene in the room the dock leaves, or null. */
  const fitTarget = () => {
    const a = api.current;
    if (!a) return null;
    const bounds = sceneBounds(a.getSceneElements() as unknown as Scene);
    const size = boardSize();
    if (!bounds || !size.width || !size.height) return null;
    return fitView(bounds, size, chromeInsets(host.current));
  };

  /** Shows `to` at once, or eased there; the view it ends on is not the user's to save. */
  const showFit = (to: { scrollX: number; scrollY: number; zoom: number }, animate: boolean) => {
    const a = api.current;
    if (!a) return;
    cancelAnimationFrame(tween.current);
    const apply = (v: { scrollX: number; scrollY: number; zoom: number }) =>
      a.updateScene({
        appState: { scrollX: v.scrollX, scrollY: v.scrollY, zoom: { value: v.zoom } } as never,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    fitted.current = to;
    if (!animate) {
      apply(to);
      return;
    }
    const s = a.getAppState();
    const size = boardSize();
    const from = viewOf({ ...s, ...size, zoom: s.zoom.value });
    const goal = viewOf({ ...to, ...size });
    const start = performance.now();
    const step = (now: number) => {
      const k = easeOut(Math.min(1, (now - start) / 420));
      const v = {
        x: from.x + (goal.x - from.x) * k,
        y: from.y + (goal.y - from.y) * k,
        zoom: from.zoom * (goal.zoom / from.zoom) ** k,
      };
      apply(k < 1 ? { ...scrollFor(v, size), zoom: v.zoom } : to);
      tween.current = k < 1 ? requestAnimationFrame(step) : 0;
    };
    tween.current = requestAnimationFrame(step);
  };

  /** Hands the room the dock takes to the stage, where toasts and hints sit above it. */
  const paintChrome = () => {
    const stage = host.current?.parentElement;
    if (!stage || !host.current?.clientHeight) return;
    for (const [k, v] of Object.entries(chromeVars(chromeInsets(host.current)))) {
      stage.style.setProperty(k, v);
    }
  };

  /** Fits the board to what it holds, unless the user has moved its view (or kept views show). */
  const autoFitNow = () => {
    paintChrome();
    const a = api.current;
    const mode = autoFit.current;
    // Never under a pointer that is drawing or dragging.
    if (!a || mode === 'off' || live.current.props.full || pointer.current) return;
    // A board hidden under its drag chip (display: none) has no size: a kept view would seem not
    // to show, and the board would refit after the drop.
    if (!host.current?.clientWidth || !host.current.clientHeight) return;
    const size = boardSize();
    if (mode === 'kept') {
      const s = a.getAppState();
      const bounds = sceneBounds(a.getSceneElements() as unknown as Scene);
      const view = viewOf({ ...s, ...size, zoom: s.zoom.value });
      if (!bounds || viewShows(view, bounds, size, chromeInsets(host.current))) return;
      autoFit.current = 'fit';
    }
    const to = fitTarget();
    if (!to) return;
    showFit(to, false);
    // The fitted view is the board's own, not a move of the user's: nothing is written for it.
    lastView.current = viewOf({ ...to, ...size });
  };

  // The board's notices, in the app's toast line. In full screen the board's dialog is in the top
  // layer, over that line (and the rest of the page is inert): the same toast is drawn in the
  // board instead, for as long as the app's info toast stays.
  const [notice, setNotice] = useState<Toast | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = (message: string) => {
    const { props: now, app: shown } = live.current;
    if (!now.full) {
      shown.notify(message, { key: 'board' });
      return;
    }
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice({ id: Date.now(), message, tone: 'info' });
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  };
  // A press elsewhere on the page puts the board down: what was selected on it lets go, so its
  // bar goes and nothing holds the dock open (round 3: at rest a board shows its drawing only).
  const wasActive = useRef(props.active);
  useEffect(() => {
    const was = wasActive.current;
    wasActive.current = props.active;
    if (!was || props.active || props.full) return;
    const a = api.current;
    if (!a || !selectedOf(a.getAppState())) return;
    a.updateScene({
      appState: { selectedElementIds: {}, selectedGroupIds: {} } as never,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, [props.active, props.full]);
  // Leaving full screen takes its toast away with it; so does leaving the page.
  useEffect(() => {
    if (!props.full) setNotice(null);
  }, [props.full]);
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );
  // A toast Excalidraw raised itself (a copy of styles, say), seen once.
  const excalidrawToast = useRef<unknown>(null);

  // Pasted images and files are refused before Excalidraw sees them (it listens on the document).
  // Anything else pasted on the board is the board's: Excalidraw reads it (after this; its handler
  // never cancels the event), and the library's paste-to-capture on window leaves an event already
  // handled alone (useCaptureDrop), so the text no longer lands in the capture field as well,
  // taking the focus with it (round 3). A text being typed on the board keeps its own paste.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const h = host.current;
      if (!h || !h.contains(document.activeElement)) return;
      if (!imageRefusal(e.clipboardData)) {
        const target = e.target instanceof Element ? e.target : null;
        if (!target?.closest('input, textarea, select, [contenteditable="true"]'))
          e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      toast(t('page.board.noUploads'));
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, []);

  // Excalidraw turns a pointer into a scene point with the canvas's screen offset, read again
  // only on scrolls of the container it found at mount: the page's own scrolls must ask too, and
  // so must a press after the board moved with no scroll (what is above it grew).
  useEffect(() => {
    const h = host.current;
    if (!h || !ready) return;
    return keepOffsets(h, ready);
  }, [ready]);

  /** Where the canvas is on screen now: Excalidraw's own offset can be a step behind (offsets.ts). */
  const canvasAt = () => {
    const r = (host.current?.querySelector('.excalidraw') ?? host.current)?.getBoundingClientRect();
    return { offsetLeft: r?.left ?? 0, offsetTop: r?.top ?? 0 };
  };

  // Files dropped from the desktop; and the wheel of a board not clicked into goes to the page.
  useEffect(() => {
    const h = host.current;
    if (!h) return;
    const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onDragOver = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!imageRefusal(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      toast(t('page.board.noUploads'));
    };
    const onWheel = (e: WheelEvent) => {
      const { full, active } = live.current.props;
      if (full || active || e.ctrlKey || e.metaKey) {
        touched.current = true;
        return;
      }
      e.stopPropagation();
      live.current.props.onPassWheel();
    };
    h.addEventListener('dragover', onDragOver, true);
    h.addEventListener('drop', onDrop, true);
    h.addEventListener('wheel', onWheel, { capture: true, passive: true });
    return () => {
      h.removeEventListener('dragover', onDragOver, true);
      h.removeEventListener('drop', onDrop, true);
      h.removeEventListener('wheel', onWheel, true);
    };
  }, []);

  const paintGrid = (scrollX: number, scrollY: number, zoom: number) => {
    const h = host.current;
    if (!h) return;
    // The frames' grounds move with the view: screen = (scene + scroll) × zoom.
    if (under.current)
      under.current.style.transform = `scale(${zoom}) translate(${scrollX}px, ${scrollY}px)`;
    const step = gridSpacing(zoom);
    h.style.setProperty('--board-grid', `${step}px`);
    h.style.setProperty(
      '--board-grid-at',
      `${(scrollX * zoom) % step}px ${(scrollY * zoom) % step}px`,
    );
  };

  const onScroll = (scrollX: number, scrollY: number, z: { value: number }) => {
    paintGrid(scrollX, scrollY, z.value);
    setZoom(Math.round(z.value * 100));
    // A view the board did not set itself is the user's: no more fitting on its own.
    const f = fitted.current;
    const ours =
      f &&
      Math.abs(f.scrollX - scrollX) < 0.5 &&
      Math.abs(f.scrollY - scrollY) < 0.5 &&
      Math.abs(f.zoom - z.value) < 0.001;
    if (!ours && !tween.current && touched.current) autoFit.current = 'off';
    if (viewTimer.current) clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(saveViewNow, 900);
  };

  /** The view now, unless it is the one saved (or fitted) last. */
  const unsavedView = (): BoardView | null => {
    const s = api.current?.getAppState();
    if (!s) return null;
    const view = viewOf({
      scrollX: s.scrollX,
      scrollY: s.scrollY,
      zoom: s.zoom.value,
      width: s.width,
      height: s.height,
    });
    return sameView(view, lastView.current) ? null : view;
  };

  /** Saves the view the user left the board at, now (the pan's pause, or leaving). */
  const saveViewNow = () => {
    if (viewTimer.current) clearTimeout(viewTimer.current);
    viewTimer.current = null;
    const view = unsavedView();
    if (!view) return;
    lastView.current = view;
    live.current.props.saveView(view);
  };

  // -- the board's own elements: notes, columns, groups, and the selection's changes -----------

  /** New versions of elements (`patches`), added elements (before `addBefore`) and deletions. */
  const commit = (
    patches: ReadonlyMap<string, Record<string, unknown>>,
    opts: {
      add?: readonly unknown[];
      addBefore?: string;
      remove?: ReadonlySet<string>;
      select?: Record<string, true>;
      groups?: Record<string, true>;
      capture?: 'now' | 'never';
    } = {},
  ) => {
    const a = api.current;
    if (!a) return;
    const out: unknown[] = [];
    for (const e of a.getSceneElementsIncludingDeleted() as unknown as El[]) {
      if (opts.add && opts.addBefore === e.id) out.push(...opts.add);
      const p = patches.get(e.id);
      const gone = opts.remove?.has(e.id);
      out.push(
        p || gone
          ? newElementWith(
              e as never,
              {
                ...(p ?? {}),
                ...(gone ? { isDeleted: true } : {}),
              } as never,
            )
          : e,
      );
    }
    if (opts.add && !opts.addBefore) out.push(...opts.add);
    a.updateScene({
      elements: out as never,
      ...(opts.select
        ? {
            appState: {
              selectedElementIds: opts.select,
              selectedGroupIds: opts.groups ?? {},
            } as never,
          }
        : {}),
      captureUpdate:
        opts.capture === 'never' ? CaptureUpdateAction.NEVER : CaptureUpdateAction.IMMEDIATELY,
    });
  };

  /** Excalidraw's elements for skeletons (it measures and wraps the text). */
  const make = (skeletons: Skeleton[]) =>
    convertToExcalidrawElements(skeletons as never, { regenerateIds: true }) as unknown as El[];

  /** Starts typing in the one selected note (its text) or column (its name), as Enter does. */
  const editSelected = () =>
    requestAnimationFrame(() => {
      host.current?.querySelector('.excalidraw')?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  /** Places a note (holding `text`, typed now when empty) or a column with its top-left at `at`. */
  const place = (kind: 'note' | 'column', at: { x: number; y: number }, text = '') => {
    const a = api.current;
    if (!a) return;
    // Excalidraw takes a zero as "not given" for a frame's place.
    const x = at.x || 0.01;
    const y = at.y || 0.01;
    let made: El[];
    if (kind === 'note') {
      // An empty note gets an empty text to type into, laid out as a note's (left, top): without
      // one, Excalidraw would centre the text it makes. Placed in a column, it joins it (and
      // the column stacks it).
      const frameId = frameAt(scene(), { x, y });
      made = make([noteSkeleton({ x, y }, text || ' ')]).map((e) => ({ ...e, frameId }));
      if (!text)
        made = made.map((e) => (e.type === 'text' ? { ...e, text: '', originalText: '' } : e));
    } else {
      made = make([columnSkeleton({ x, y }, t('page.board.column.untitled'))]);
    }
    const first = made.find((e) => !e.containerId)!;
    commit(new Map(), { add: made, select: { [first.id]: true } });
    if (!a.getAppState().activeTool.locked) a.setActiveTool({ type: 'selection' });
    if (!text) editSelected();
  };

  /** A change to the text the selection reaches: re-measured, and its containers fitted to it. */
  const restyle = async (patch: { fontFamily?: number; fontSize?: number; textAlign?: Align }) => {
    const a = api.current;
    if (!a) return;
    // What was selected when the bar was pressed, not when the font has loaded.
    const at = a.getAppState();
    const chosen = selectedIds(at.selectedElementIds);
    const typing = at.editingTextElement?.id;
    if (patch.fontFamily) await loadFont(patch.fontFamily);
    const els = a.getSceneElementsIncludingDeleted() as unknown as El[];
    const byId = new Map(els.map((e) => [e.id, e]));
    const ids = textTargets(els, chosen, typing);
    if (!ids.length) return;
    const line = FONTS.find((f) => f.id === patch.fontFamily)?.lineHeight;
    const texts = ids.map((id) => ({
      ...byId.get(id)!,
      ...patch,
      ...(line ? { lineHeight: line } : {}),
    })) as El[];
    const containers = texts
      .map((x) => (x.containerId ? byId.get(x.containerId as string) : undefined))
      .filter((c): c is El => Boolean(c));
    // Excalidraw's own measuring: wrapped to its container, or at the text's own width.
    const measured = new Map(
      (
        restoreElements([...texts, ...containers] as never, null, {
          refreshDimensions: true,
          repairBindings: true,
        }) as unknown as El[]
      ).map((e) => [e.id, e]),
    );
    const patches = new Map<string, Record<string, unknown>>();
    for (const x of texts) {
      const m = measured.get(x.id);
      const next: El = m
        ? { ...x, text: m.text, width: m.width, height: m.height, x: m.x, y: m.y }
        : { ...x };
      const c = x.containerId ? byId.get(x.containerId as string) : undefined;
      if (c) {
        const height = containerHeight(c, Number(next.height));
        if (Math.abs(height - Number(c.height)) > 0.5) patches.set(c.id, { height });
        Object.assign(next, boundTextPosition({ ...c, height } as El, next));
      }
      patches.set(x.id, {
        ...patch,
        ...(line ? { lineHeight: line } : {}),
        text: next.text,
        width: next.width,
        height: next.height,
        x: next.x,
        y: next.y,
      });
    }
    commit(patches);
    // New text takes the same font, size and alignment.
    a.updateScene({
      appState: {
        ...(patch.fontFamily ? { currentItemFontFamily: patch.fontFamily } : {}),
        ...(patch.fontSize ? { currentItemFontSize: patch.fontSize } : {}),
        ...(patch.textAlign ? { currentItemTextAlign: patch.textAlign } : {}),
      } as never,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  /** Ink for the selected texts, lines and shapes; paper for its notes and shapes. */
  const colour = (which: 'ink' | 'paper', hex: string) => {
    const a = api.current;
    if (!a) return;
    const s = a.getAppState();
    const els = a.getSceneElementsIncludingDeleted() as unknown as El[];
    const info = selectionInfo(els, selectedIds(s.selectedElementIds), s.editingTextElement?.id);
    const patches = new Map<string, Record<string, unknown>>();
    if (which === 'ink') {
      for (const id of [...info.texts, ...info.inks]) patches.set(id, { strokeColor: hex });
    } else {
      const byId = new Map(els.map((e) => [e.id, e]));
      for (const id of info.papers) {
        // A note's ring is its paper too (notes.ts NOTE.ring).
        patches.set(
          id,
          kindOf(byId.get(id)) === 'note'
            ? { backgroundColor: hex, strokeColor: hex }
            : { backgroundColor: hex, fillStyle: 'solid' },
        );
      }
    }
    if (patches.size) commit(patches);
  };

  /** Groups the selection in a glass cell; false when there is nothing to group. */
  const group = (): boolean => {
    const a = api.current;
    if (!a) return false;
    const s = a.getAppState();
    const els = a.getSceneElementsIncludingDeleted() as unknown as El[];
    const plan = groupPlan(els, selectedIds(s.selectedElementIds));
    if (!plan) return false;
    // One of Excalidraw's groups keeps its id and takes the cell; else a new group.
    const groupId = plan.group ?? randomId();
    const [cell] = make([cellSkeleton(plan.bounds, plan.frameId)]);
    cell.groupIds = [groupId];
    const byId = new Map(els.map((e) => [e.id, e]));
    const patches = new Map(
      plan.members
        .filter((id) => !((byId.get(id)!.groupIds as string[] | undefined) ?? []).includes(groupId))
        .map((id) => [
          id,
          { groupIds: [...((byId.get(id)!.groupIds as string[] | undefined) ?? []), groupId] },
        ]),
    );
    commit(patches, {
      add: [cell],
      addBefore: plan.members[0],
      select: Object.fromEntries([cell.id, ...plan.members].map((id) => [id, true as const])),
      groups: { [groupId]: true },
    });
    return true;
  };

  /** Ungroups the selected group, taking its cell away; false when nothing is grouped. */
  const ungroup = (): boolean => {
    const a = api.current;
    if (!a) return false;
    const s = a.getAppState();
    const els = a.getSceneElementsIncludingDeleted() as unknown as El[];
    const plan = ungroupPlan(els, selectedIds(s.selectedElementIds), s.selectedGroupIds);
    if (!plan) return false;
    const patches = new Map([...plan.strip].map(([id, groupIds]) => [id, { groupIds }]));
    commit(patches, {
      remove: new Set(plan.remove),
      select: Object.fromEntries([...plan.strip.keys()].map((id) => [id, true as const])),
    });
    return true;
  };

  /** Stacks the columns' cards (notes.ts), when the scene changed since the last stacking. */
  const layout = () => {
    const a = api.current;
    if (!a || pointer.current) return;
    const s = a.getAppState();
    // Not while the pointer or the keys are at work: a note growing with each key stacks its
    // column once, when the typing is done (no write per keystroke).
    if (
      s.newElement ||
      s.selectionElement ||
      s.selectedElementsAreBeingDragged ||
      s.isResizing ||
      s.editingTextElement
    )
      return;
    const els = a.getSceneElementsIncludingDeleted() as unknown as El[];
    const sig = sceneSignature(els);
    if (sig === laidOut.current) return;
    laidOut.current = sig;
    if (!els.some((e) => kindOf(e) === 'column' && !e.isDeleted)) return;
    const moves = layoutColumns(els);
    if (!moves.length) return;
    // Derived from where the cards sit, so kept off the undo history: after an undo it is done
    // again from what the undo left.
    commit(new Map(moves.map(({ id, ...rest }) => [id, rest])), { capture: 'never' });
  };

  /** The frames' grounds, when a frame came, went, moved or changed size. */
  const seeGrounds = (els: Scene) => {
    const list = frameGrounds(els);
    const key = list.map((f) => `${f.id}:${f.x},${f.y},${f.width},${f.height}`).join('|');
    if (key === groundsKey.current) return;
    groundsKey.current = key;
    setGrounds(list);
  };

  /** The bar for the selection now, or none (nothing selected, or the pointer is busy). */
  const seeSelection = (els: Scene, s: AppState) => {
    const ids = selectedIds(s.selectedElementIds);
    // Excalidraw selects nothing while a text is typed: the bar is the text's (or its note's).
    const typing = s.editingTextElement as { id: string; containerId?: string | null } | null;
    if (typing && !ids.size) ids.add(typing.containerId || typing.id);
    const hidden =
      !ids.size ||
      pointer.current ||
      Boolean(s.newElement || s.selectionElement || s.multiElement) ||
      s.selectedElementsAreBeingDragged ||
      s.isResizing ||
      s.isRotating ||
      Boolean(s.editingFrame) ||
      Boolean(s.contextMenu);
    const key = hidden
      ? ''
      : `${[...ids].sort().join(',')}|${sceneSignature(els)}|${s.scrollX},${s.scrollY},${s.zoom.value}|${s.width}x${s.height}|${s.editingTextElement?.id ?? ''}`;
    if (key === barKey.current) return;
    barKey.current = key;
    if (!key) {
      setBar(null);
      return;
    }
    const info = selectionInfo(els, ids, s.editingTextElement?.id);
    const bounds = sceneBounds(els.filter((e) => ids.has(e.id) || info.texts.includes(e.id)));
    if (!bounds) {
      setBar(null);
      return;
    }
    setBar({
      info,
      place: barPlace(bounds, { ...s, zoom: s.zoom.value }),
    });
  };

  const handle = useMemo<StageHandle>(
    () => ({
      async addItems(itemIds, at) {
        const a = api.current;
        if (!a || !itemIds.length) return;
        const { library, cache } = live.current.app;
        const s = a.getAppState();
        const vp = { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value };
        const center = at
          ? clientToScene(at, { ...vp, ...canvasAt() })
          : freeSpot(scene(), viewCenter({ ...vp, width: s.width, height: s.height }));
        const pics = await Promise.all(
          itemIds.map((id) =>
            itemPicture(
              id,
              library.index.byId.get(id),
              library.assets.get(id),
              cache,
              live.current.props.theme,
              library.products.get(id),
            ).catch(() => null),
          ),
        );
        pics.forEach((pic, i) => pic && pictures.current.set(itemIds[i].toLowerCase(), pic));
        const added = placeItems(
          itemIds.map((id, i) => ({ itemId: id, aspect: pics[i]?.aspect ?? null })),
          center,
          { now: Date.now(), id: randomId },
        );
        a.updateScene({
          elements: [...a.getSceneElementsIncludingDeleted(), ...(added as never[])],
          appState: {
            selectedElementIds: Object.fromEntries(added.map((e) => [e.id, true])),
          } as never,
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        // After the elements, so Excalidraw loads the pictures of the ones just added.
        ensureFiles();
        void sync.flush();
      },
      fit() {
        const to = fitTarget();
        if (!to) return;
        // Asked for: the board keeps fitting itself on a resize again.
        autoFit.current = 'fit';
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        showFit(to, !reduce);
      },
      view() {
        const s = api.current?.getAppState();
        return s ? viewOf({ ...s, zoom: s.zoom.value }) : null;
      },
      showView(view, size) {
        api.current?.updateScene({
          appState: { ...scrollFor(view, size), zoom: { value: view.zoom } } as never,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      },
      busy() {
        const s = api.current?.getAppState();
        if (!s) return false;
        return Boolean(
          Object.values(s.selectedElementIds).some(Boolean) ||
          s.editingTextElement ||
          s.editingLinearElement ||
          s.editingFrame ||
          s.multiElement ||
          s.newElement ||
          s.openMenu ||
          s.openPopup ||
          s.openDialog ||
          s.contextMenu ||
          s.activeTool.type !== 'selection',
        );
      },
      focus() {
        host.current?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true });
      },
      toast,
    }),
    [sync],
  );

  // The board's keys, before Excalidraw's (keys.ts): ⌘G and ⇧⌘G group in a glass cell and take it
  // away, N and C take the note and column tools, and the keys that would open a part of
  // Excalidraw the board hides do nothing. Not while typing.
  useEffect(() => {
    const h = host.current;
    if (!h) return;
    const onKey = (e: KeyboardEvent) => {
      const a = api.current;
      if (!a) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]'))
        return;
      const s = a.getAppState();
      if (s.editingTextElement || s.editingFrame) return;
      const does = boardKey(e);
      if (!does) return;
      e.preventDefault();
      e.stopPropagation();
      if (does === 'group') group();
      else if (does === 'ungroup') ungroup();
      else if (does === 'note' || does === 'column') setTool(a, does);
    };
    h.addEventListener('keydown', onKey, true);
    return () => h.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    // A full-screen board takes the focus on the canvas (the dialog's autofocus).
    host.current?.querySelector('.excalidraw')?.setAttribute('autofocus', '');
    const s = ready.getAppState();
    paintGrid(s.scrollX, s.scrollY, s.zoom.value);
    setZoom(Math.round(s.zoom.value * 100));
    // Open on what the board holds: the user's view while it shows everything, else fitted, in
    // the room the dock leaves. Again a frame later, once the dock can be measured, and when the
    // scene's first elements arrive (onChange).
    autoFit.current = live.current.props.view ? 'kept' : 'fit';
    autoFitNow();
    const frame = requestAnimationFrame(autoFitNow);
    // A change of size fits again (a phone turned, the window, the board's height), until the
    // user moves the view.
    const ro = new ResizeObserver(() => autoFitNow());
    if (host.current) ro.observe(host.current);
    live.current.props.onReady(handle);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      live.current.props.onReady(null);
    };
  }, [ready, handle]);

  // What was kept as the page last went comes back once the board is ready: after a sync, so the
  // server's edits from elsewhere are here, and only where nothing newer was stored since
  // (scene.ts takeBack). Each element taken back gets a version above every copy of it, so every
  // browser's merge keeps it; it is written, outside the undo history, and then forgotten.
  useEffect(() => {
    if (!ready) return;
    let gone = false;
    void (async () => {
      const kept = await rescues.load().catch(() => null);
      const rescue = kept ? readRescue(kept.text) : null;
      const board = live.current.props.boardId;
      if (!rescue || gone) return;
      waitingBack.current = rescue;
      const { account, sync: loop } = live.current.app;
      await loop.sync().catch(() => undefined);
      const rows = (await account.store.rows('page_blocks')).filter(
        (r) => r.parent_id === board && r.kind === 'node',
      );
      const stored = boardView(
        ((await account.store.row('page_blocks', board))?.block_props ?? {}) as Record<
          string,
          unknown
        >,
      );
      const a = api.current;
      if (gone || !a) return;
      const back = takeBack(
        rescue.edits,
        rows.map((r) => ({
          id: r.id,
          key: (r.sort_key as string | null | undefined) ?? null,
          props: r.block_props as Record<string, unknown>,
          row: r,
        })),
      );
      if (back.length) {
        const now = a.getSceneElementsIncludingDeleted() as unknown as El[];
        const taken = new Map(
          back.map(({ el, over }) => {
            const top = Math.max(
              el.version,
              over?.version ?? 0,
              now.find((e) => e.id === el.id)?.version ?? 0,
            );
            const fresh = newElementWith({ ...el, version: top } as never, {} as never, true);
            return [el.id, fresh as unknown as El] as const;
          }),
        );
        const out = now.map((e) => taken.get(e.id) ?? e);
        for (const [id, e] of taken) if (!now.some((x) => x.id === id)) out.push(e);
        if (out.every((e) => typeof e.index === 'string'))
          out.sort((x, y) => (x.index! < y.index! ? -1 : x.index! > y.index! ? 1 : 0));
        a.updateScene({
          elements: repaired(out) as never,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        sync.change(a.getSceneElementsIncludingDeleted() as unknown as Scene);
      }
      // The view the user left the board at, unless it was saved from elsewhere since.
      const view = rescue.view;
      if (view && sameView(stored, view.base)) {
        lastView.current = view.to;
        live.current.props.saveView(view.to);
        if (!touched.current) {
          autoFit.current = 'kept';
          a.updateScene({
            appState: {
              ...scrollFor(view.to, boardSize()),
              zoom: { value: view.to.zoom },
            } as never,
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        }
      }
      await sync.flush();
      if (gone) return;
      const left = new Set(sync.unsaved().map((e) => e.el.id));
      if (back.some(({ el }) => left.has(el.id))) return;
      waitingBack.current = null;
      await rescues.keep({ id: board, text: '' });
    })();
    return () => {
      gone = true;
    };
  }, [ready, sync, rescues]);

  const initialData = useMemo(
    () => (): ExcalidrawInitialDataState => {
      const rect = host.current?.getBoundingClientRect();
      const els = sync.elements().filter((e) => !e.isDeleted);
      const view = live.current.props.view;
      const at =
        view && rect && rect.width > 0
          ? { ...scrollFor(view, rect), zoom: { value: view.zoom } }
          : {};
      return {
        elements: repaired(structuredClone(els)) as never,
        appState: {
          viewBackgroundColor: 'transparent',
          // New text in the board's sans, new shapes drawn clean.
          currentItemFontFamily: SANS,
          currentItemRoughness: 0,
          // Frames (columns) have their ground drawn under the canvas instead of a grey outline.
          frameRendering: { enabled: true, name: true, outline: false, clip: true },
          ...at,
        } as never,
        // The board fits itself once its dock is there (the ready effect below).
        scrollToContent: false,
        libraryItems: readLibrary(libraryKey),
      };
    },
    [],
  );

  const onChange = (elements: readonly unknown[], appState: AppState) => {
    const els = elements as Scene;
    // A part of Excalidraw the board hides (its sidebar, a properties popup, its stats) that
    // opens anyway, from a key or a menu: it closes, so it cannot hold the focus unseen.
    if (appState.openSidebar || appState.openPopup || appState.stats?.open) {
      requestAnimationFrame(() =>
        api.current?.updateScene({
          appState: {
            openSidebar: null,
            openPopup: null,
            stats: { ...appState.stats, open: false },
          } as never,
          captureUpdate: CaptureUpdateAction.NEVER,
        }),
      );
    }
    // Excalidraw's own toast never shows (board.css): what it says goes to the app's line.
    if (appState.toast && appState.toast !== excalidrawToast.current) {
      excalidrawToast.current = appState.toast;
      api.current?.updateScene({
        appState: { toast: null } as never,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      toast(appState.toast.message);
    }
    seeTool(appState);
    seeSelected(appState);
    sync.change(els);
    sync.setBusy(pointer.current || busyState(appState));
    seeSelection(els, appState);
    seeGrounds(els);
    if (!pointer.current) requestAnimationFrame(layout);
    if (els.length !== count.current) {
      const first = count.current <= 0;
      count.current = els.length;
      ensureFiles();
      // A board's first content: from elsewhere it is fitted (a view never written); drawn by
      // the user it stays put, and that view is saved so the board opens where they left it.
      // (A board that opens with content has its view from the ready effect, fitted or kept.)
      if (first && ready && els.some((e) => !e.isDeleted)) {
        const does = firstContent({ touched: touched.current, hasView: lastView.current != null });
        if (does.fit) requestAnimationFrame(autoFitNow);
        if (does.save) {
          lastView.current = viewOf({ ...appState, zoom: appState.zoom.value });
          live.current.props.saveView(lastView.current);
        }
      }
    }
  };

  // A double-click on an item opens it (before Excalidraw would start editing a label).
  const onDoubleClickCapture = (e: React.MouseEvent) => {
    const a = api.current;
    if (!a) return;
    const s = a.getAppState();
    if (s.activeTool.type !== 'selection' || s.editingTextElement) return;
    const p = clientToScene(e, {
      scrollX: s.scrollX,
      scrollY: s.scrollY,
      zoom: s.zoom.value,
      ...canvasAt(),
    });
    const item = itemAt(a.getSceneElements() as unknown as Scene, p);
    if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    live.current.props.openItem(item);
  };

  /** The board's own chrome the selection's bar never covers: its title and its dock. */
  const keepClear = () => [
    ...(host.current?.parentElement?.querySelectorAll<HTMLElement>('.board-title, .board-dock') ??
      []),
  ];

  /** After a change from the bar: the keys go back to the canvas, unless text is being typed. */
  const back = () => {
    if (!api.current?.getAppState().editingTextElement) handle.focus();
  };

  const { full, theme } = props;
  const itemRow = bar?.info.item ? app.library.index.byId.get(bar.info.item) : undefined;
  return (
    <div
      ref={host}
      className="board-canvas"
      data-board-canvas=""
      // Only while the board is in use: a tool or a selection left behind when the user went on
      // with the page holds nothing open.
      data-tools={(props.active || full) && dockIntent({ tool, selected }) ? '' : undefined}
      onDoubleClickCapture={onDoubleClickCapture}
      onKeyDown={(e) => {
        touched.current = true;
        e.stopPropagation();
      }}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div ref={under} className="board-under" aria-hidden>
        {grounds.map((f) => (
          <div
            key={f.id}
            className="board-ground"
            data-column={f.column ? '' : undefined}
            style={{ left: f.x, top: f.y, width: f.width, height: f.height }}
          />
        ))}
      </div>
      <Excalidraw
        excalidrawAPI={(a) => {
          api.current = a;
          setReady(a);
        }}
        initialData={initialData}
        theme={theme}
        UIOptions={UI_OPTIONS}
        aiEnabled={false}
        validateEmbeddable={false}
        detectScroll
        onChange={onChange}
        onPointerDown={() => {
          touched.current = true;
          pointer.current = true;
          sync.setBusy(true);
          barKey.current = '';
          setBar(null);
        }}
        onPointerUp={(activeTool, down) => {
          pointer.current = false;
          const s = api.current?.getAppState();
          sync.setBusy(s ? busyState(s) : false);
          void sync.flush();
          // The board's own tools put a note or a column where the board was pressed.
          if (activeTool.type === 'custom') {
            const kind = activeTool.customType;
            if (kind === 'note' || kind === 'column') place(kind, down.origin);
          }
          requestAnimationFrame(() => {
            const a = api.current;
            if (!a) return;
            seeSelection(a.getSceneElements() as unknown as Scene, a.getAppState());
            layout();
          });
        }}
        onScrollChange={onScroll}
        onPaste={(data) => {
          // Copied board elements may carry pictures; only the library's may come in.
          const foreign = (data.elements ?? []).some(
            (el) => el.type === 'image' && !elementItem(el as unknown as BoardElement),
          );
          if (foreign) {
            toast(t('page.board.noUploads'));
            return false;
          }
          // Pasted text is one note, wrapped, not a text element per line.
          const a = api.current;
          const text = data.elements?.length || data.files ? null : pastedNoteText(data.text);
          if (!a || !text || a.getAppState().editingTextElement) return true;
          const s = a.getAppState();
          const c = freeSpot(
            scene(),
            viewCenter({
              scrollX: s.scrollX,
              scrollY: s.scrollY,
              zoom: s.zoom.value,
              width: s.width,
              height: s.height,
            }),
          );
          place('note', { x: c.x - 120, y: c.y - 40 }, text);
          return false;
        }}
        onLibraryChange={(items) => {
          try {
            localStorage.setItem(libraryKey, JSON.stringify(items));
          } catch {
            // A private window keeps the library for this visit only.
          }
        }}
      >
        <BoardDock
          api={ready}
          tool={tool}
          name={props.name}
          pickerOpen={props.pickerOpen}
          compact={compact}
          zoom={compact ? undefined : zoom}
          full={full}
          onFocusCanvas={() => handle.focus()}
          onPick={(anchor) => props.onPick(anchor)}
          onFit={() => handle.fit()}
          onToggleFull={() => props.onToggleFull()}
          tipContainer={shell}
        />
      </Excalidraw>
      {bar && (
        <SelectionBar
          info={bar.info}
          place={bar.place}
          itemTitle={itemRow ? tileTitle(itemRow) : null}
          container={shell}
          avoid={keepClear}
          onFont={(id) => void restyle({ fontFamily: id }).then(back)}
          onSize={(px) => void restyle({ fontSize: px }).then(back)}
          onAlign={(align) => void restyle({ textAlign: align }).then(back)}
          onInk={(hex) => {
            colour('ink', hex);
            back();
          }}
          onPaper={(hex) => {
            colour('paper', hex);
            back();
          }}
          onGroup={() => {
            group();
            back();
          }}
          onUngroup={() => {
            ungroup();
            back();
          }}
          onOpen={(item) => props.openItem(item)}
        />
      )}
      {notice && (
        <div className="board-toasts">
          <Toasts toasts={[notice]} />
        </div>
      )}
    </div>
  );
}

// Drag and drop on a collection page (WP-10.15, ADR-0013 §3; the user, 2026-11-07: "drag to order
// them however you want"; Bleep: "the grabbed card lifts and follows the cursor while the other
// cards slide into the open spot"). One dnd-kit context for the whole page:
// - items move inside their row, between rows, into "Everything else", onto a row's header (they
//   go last) or onto a subcollection's card, which moves them into it (2026-11-17; the "New row"
//   zone is gone: "Get rid of new line drag"). A selected card takes the selection
//   with it. While it moves, every container lays out again from the live order (order.ts), so
//   the others slide into the open spot in every layout; the drop settles with a spring;
// - off the page's own zones, items drop on the collection under the pointer: a sidebar row, a
//   rail tile, a collection card block (2026-11-29: "can't drag from organization to any other
//   folder"). Those targets take the library's native drags, which this context never fires, so
//   they also register for pointer drags (ui/library/drag/pointerTargets.ts) and light up the
//   same way. A drop adds the items there (R-28), or moves them in when the collection is below
//   this one, as a drop on a subcollection's card does;
// - blocks move by their handle (and onto a tab), tabs among the tabs;
// - presets of the Insert panel drop between blocks.
// Pointer drags start after 6 px, touch drags after a 180 ms press, block handles also take the
// keyboard. Strips scroll sideways near their edges, the page near its top and bottom. A drop
// writes once, with the order exactly as shown (editor.moveItems).
import type { Row } from '@saver/extension/sync/merge';
import {
  closestCenter,
  defaultAnnouncements,
  defaultDropAnimationSideEffects,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useDndContext,
  useSensor,
  useSensors,
  type Announcements,
  type Collision,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import {
  DRAG_LAYER_CLASS,
  outsideDropMode,
  PointerDropSession,
  targetOf,
  topAt,
  type PointerDropMode,
  type PointerDropTarget,
} from '@/ui/library/drag/pointerTargets';
import { itemUrls, setActiveDrag, writePayload } from '@/ui/library/drag/payload';
import { moveIntoSubcollection } from '../move_into';
import { movableTabs, moveBlockToTab, moveTabTo } from '@/core/page/tabs';
import { isDown, REST, type Container } from '../controller';
import { collapseRest } from '../RestSection';
import { usePage } from '../context';
import { insertPreset } from '../inspector/inserts';
import { LiftedCard } from './LiftedCard';
import { DragContext, DroppingContext, dndId, type ActiveDrag, type DragState } from './state';
import { holdPageHeight } from './hold';
import { cellRects } from './cells';
import { dropTarget, keptLock, targetIndex, type DragPreview } from './order';
import { sameSlot, slotOf, type Slot } from './slot';
import type { TileVariant } from '../items/Tile';
import type { StackIndex } from '@/core/stacks';
import { CSS_EASE_OUT, MS_SLOW } from '@/ui/kit/motion';

type Kind = 'container' | 'header' | 'block' | 'blocksend' | 'tab' | 'inspector';
const kindOf = (c: Collision): Kind | undefined =>
  (c.data?.droppableContainer?.data?.current as { type?: Kind } | undefined)?.type;

/**
 * A press that may start a drag of the page's cards: the primary button of a mouse or pen, not on
 * a control. With ⌘, Ctrl or Shift held the press selects (R-24: toggle, range), as in the library
 * grid, so it never drags, even when the pointer moves a little on the way. With ⌥ (Alt) held the
 * card drags natively instead (`nativeCardDrag`), so it can leave the browser with its link.
 */
export function pointerStartsDrag(e: PointerEvent): boolean {
  return (
    e.isPrimary &&
    e.button === 0 &&
    e.pointerType !== 'touch' &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey &&
    !refuses(e.target)
  );
}

/**
 * The members a stack's cell stands for, its top member (`itemId`) first: in "Everything else" a
 * stack draws as one cell (RestSection collapseRest, R-25), which takes them to a collection
 * outside the page and out of the browser, as the library's stack tile does (round 2; before, only
 * the top member went). Only those: a member placed in a row is drawn there as its own card and
 * stays where it is (round 2 review: the cell said 2 and took 3). Read with the same collapseRest
 * that draws the cell. Inside the page the cell still moves as its top member. Null for any other
 * card.
 */
function stackCellMembers(
  itemId: string,
  containers: readonly Container[],
  stacks: StackIndex | undefined,
): string[] | null {
  const rest = containers.find((c) => c.id === REST);
  if (!rest || !stacks) return null;
  const entry = collapseRest(rest, stacks).stacks?.get(itemId);
  return entry ? entry.members.map((m) => m.id) : null;
}

/**
 * ⌥-drag (round 2, 2026-11-29: "a page card dragged out of the browser onto another app carries
 * no link"). dnd-kit drags with pointer events, and only the browser's own drag, begun by the
 * browser at the start of a gesture, can reach another app: no script can start one later, nor
 * turn a pointer drag into one as it leaves the window. So a press with ⌥ is no dnd-kit drag: the
 * card under it becomes draggable for that gesture only (never for a plain press, which dnd-kit's
 * sensor would otherwise lose to the browser), and the browser's drag carries what a library
 * card's does (payload.ts): the item ids for the app's collection targets, the web addresses for
 * another app. A selected card takes the selection. Returns the undo of the listeners.
 */
function nativeCardDrag(
  read: () => {
    selection: ReadonlySet<string>;
    lookup: ReadonlyMap<string, Row>;
    containers: readonly Container[];
    byId: ReadonlyMap<string, Row>;
    stacks: StackIndex | undefined;
  },
): () => void {
  let cell: HTMLElement | null = null;
  const letGo = () => {
    cell?.removeAttribute('draggable');
    cell = null;
  };
  const down = (e: PointerEvent) => {
    letGo();
    if (!e.altKey || !e.isPrimary || e.button !== 0 || e.pointerType === 'touch') return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || refuses(e.target)) return;
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-cell]') : null;
    if (!el?.closest('[data-page]')) return;
    cell = el;
    el.setAttribute('draggable', 'true');
  };
  const start = (e: DragEvent) => {
    if (!cell || !e.dataTransfer || !(e.target instanceof Node) || !cell.contains(e.target)) return;
    const itemId = cell.getAttribute('data-cell') ?? '';
    const { selection, lookup, containers, byId, stacks } = read();
    const ids =
      selection.has(itemId) && selection.size > 1
        ? [itemId, ...[...selection].filter((id) => id !== itemId)]
        : (stackCellMembers(itemId, containers, stacks) ?? [itemId]);
    writePayload(e.dataTransfer, ids, itemUrls(ids.map((id) => lookup.get(id) ?? byId.get(id))));
    setActiveDrag({ ids });
  };
  const end = () => {
    if (!cell) return;
    letGo();
    setActiveDrag(null);
  };
  // A press that never became a drag (an ⌥-click) leaves the card as it was.
  const up = () => letGo();
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('dragstart', start, true);
  document.addEventListener('dragend', end, true);
  document.addEventListener('pointerup', up, true);
  return () => {
    letGo();
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('dragstart', start, true);
    document.removeEventListener('dragend', end, true);
    document.removeEventListener('pointerup', up, true);
  };
}

/** Pointer drags start after 6 px with a mouse or pen; touches go to the touch sensor. */
class MouseSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: e }: React.PointerEvent) => pointerStartsDrag(e),
    },
  ];
}

class PressSensor extends TouchSensor {
  static activators = [
    {
      eventName: 'onTouchStart' as const,
      handler: ({ nativeEvent: e }: React.TouchEvent) =>
        e.touches.length === 1 && !refuses(e.target),
    },
  ];
}

/** A press on a control inside a draggable (a text field, a button) never starts a drag. */
function refuses(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  if (el.closest('[data-drag-handle]')) return false;
  return Boolean(el.closest('input, textarea, select, a, button, [contenteditable="true"]'));
}

/** A tab's drop id: a tab block's or the derived Cards tab's, or the body's ("Overview"). */
const isTabDrop = (id: string) => id === dndId.bodyTab || id.startsWith('tab:');

const collide: CollisionDetection = (args) => {
  const type = (args.active.data.current as { type?: string } | undefined)?.type;
  const among = (kinds: Kind[]) =>
    args.droppableContainers.filter((d) =>
      kinds.includes((d.data.current as { type?: Kind } | undefined)?.type as Kind),
    );
  if (type === 'item') {
    // The tab that shows the cards, from a tab that does not: a drop there goes to "Everything
    // else" (core/page/tabs.ts; its section is not drawn on this tab).
    const restTab = pointerWithin({
      ...args,
      droppableContainers: among(['tab']).filter(
        (d) => (d.data.current as { rest?: boolean } | undefined)?.rest,
      ),
    });
    if (restTab.length) return restTab;
    const hits = pointerWithin({
      ...args,
      droppableContainers: among(['header', 'container']),
    });
    // A row's header wins over the container around it. (A subcollection's card is no zone:
    // the pointer-drag registry finds it, topmost first; see PageDnd's hit test.)
    return hits.sort(
      (a, b) => Number(kindOf(a) === 'container') - Number(kindOf(b) === 'container'),
    );
  }
  if (type === 'tab') return closestCenter({ ...args, droppableContainers: among(['tab']) });
  if (args.pointerCoordinates) {
    if (pointerWithin({ ...args, droppableContainers: among(['inspector']) }).length) return [];
    if (type === 'block') {
      const tab = pointerWithin({ ...args, droppableContainers: among(['tab']) });
      if (tab.length) return tab;
    }
  }
  return closestCenter({ ...args, droppableContainers: among(['block', 'blocksend']) });
};

const dropAnimation: DropAnimation = {
  duration: MS_SLOW,
  easing: CSS_EASE_OUT,
  sideEffects: defaultDropAnimationSideEffects({
    styles: { active: { opacity: '0' } },
  }),
};

function pointOf(e: Event | null): { x: number; y: number } | null {
  if (!e) return null;
  if ('touches' in e) {
    const touch = (e as TouchEvent).touches[0] ?? (e as TouchEvent).changedTouches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  if ('clientX' in e) return { x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY };
  return null;
}

const EDGE = 72;
/**
 * On the root while anything of the page is dragged (a card, a block, a tab, a preset): the cursor
 * stays a grab and the cards it passes keep their hover bars down, now that the drag layer lets
 * the pointer through (styles.css). The cursor came from what the layer drew; since the layer
 * takes no pointer it must come from the root, for every kind (round 2 review).
 */
const CARD_DRAG = 'data-card-drag';
/** How long a reading of what is under a resting pointer lasts (it changes when it moves). */
const HIT_MS = 250;

/** What the pointer is on: a collection target, and whether the page itself is on top. */
interface Hit {
  target: PointerDropTarget | null;
  page: boolean;
}

/** What a drag was started with: dnd-kit's sensor for it ends it on that input's own events. */
type DragInput = 'pointer' | 'touch' | 'keyboard';
const inputOf = (e: Event | null): DragInput =>
  e instanceof KeyboardEvent ? 'keyboard' : e && 'touches' in e ? 'touch' : 'pointer';

/** The events that end a drag in dnd-kit's sensor for each input (Escape ends every kind). */
const ENDS: Record<DragInput, readonly string[]> = {
  pointer: ['pointerup', 'pointercancel'],
  touch: ['touchend', 'touchcancel'],
  keyboard: [],
};

/**
 * The page's drag follows dnd-kit's own (d2-drag, 2026-12-01). dnd-kit calls onDragStart from the
 * move that starts a drag, at once, but onDragEnd and onDragCancel only once it has drawn that
 * start (its handler reads the `active` it rendered). A release in the same task as that move
 * (Chrome hands a held, idle page's queued move over with the release: hold, slide, let go) ended
 * dnd-kit's drag with neither. The page kept its drag: the grab cursor, every hover bar down, the
 * card a blank placeholder, the height held, until a reload. So when a render shows the page
 * dragging and dnd-kit not, the drag ended unheard, and it ends here as a cancel: nothing written.
 */
function UnheardEnd({ dragging, cancel }: { dragging: boolean; cancel: () => void }) {
  const { active } = useDndContext();
  const unheard = dragging && !active;
  useLayoutEffect(() => {
    if (unheard) cancel();
  }, [unheard, cancel]);
  return null;
}

// The rule lives with the registry: the stack sheet's drag out uses it too (round 2).
export { outsideDropMode };

export function PageDnd({
  selection,
  children,
}: {
  selection: ReadonlySet<string>;
  children: ReactNode;
}) {
  const ctx = usePage();
  const { page, containers, blocks, activeTabId, run } = ctx;
  const app = useApp();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(PressSensor, { activationConstraint: { delay: 180, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [active, setActive] = useState<ActiveDrag | null>(null);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const [pending, setPending] = useState<{ preview: DragPreview; page: unknown } | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [line, setLine] = useState<number | null>(null);
  /** The drop is settling: the lifted card lies flat again (LiftedCard reads it). */
  const [dropping, setDropping] = useState(false);
  /** What the last drag moved: its drop animation outlives the drag. */
  const [lastKind, setLastKind] = useState<ActiveDrag['type'] | null>(null);
  /** The slot the dragged card would drop into: the lifted card takes its size and shape. */
  const [slot, setSlot] = useState<Slot | null>(null);
  const slotRef = useRef<Slot | null>(null);
  /** A collection outside the page is lit: the lifted card waits beside the pointer. */
  const [aside, setAside] = useState(false);
  const asideRef = useRef(false);

  const lookup = useMemo(() => {
    const m = new Map<string, Row>();
    for (const c of containers) for (const i of c.items) m.set(i.id, i);
    return m;
  }, [containers]);
  const index = app.library.index;
  const pageId = ctx.collectionId;
  const live = useRef({ containers, blocks, lookup, selection, index, pageId });
  live.current = { containers, blocks, lookup, selection, index, pageId };
  /** The collection lit outside the page's zones (a sidebar row), for the drop. */
  const outside = useRef(new PointerDropSession());
  /** Where the dragged cards were: an add leaves them there. */
  const origin = useRef<DragPreview | null>(null);
  /** The last reading of what the pointer is on; read again when it moves or a view scrolls. */
  const hit = useRef<Hit & { dirty: boolean; at: number }>({
    target: null,
    page: true,
    dirty: true,
    at: 0,
  });
  /** A drop went to a collection outside the page's zones (its toast says so, not dnd-kit). */
  const droppedOutside = useRef(false);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const over = useRef<string | null>(null);
  const lock = useRef<string | null>(null);
  /** Lets go of the page's height, held for the drag (hold.ts). */
  const release = useRef<(() => void) | null>(null);
  const previewRef = useRef<DragPreview | null>(null);
  previewRef.current = preview;
  const activeRef = useRef<ActiveDrag | null>(null);
  activeRef.current = active;

  // A keyboard drag's keys are dnd-kit's (it listens on the document); they stop there, so the
  // library's shortcuts on the window don't also move the selection, scroll to a card, or open
  // it on the Space or Return that drops. A key counts when the drag was on as it started (the
  // drop ends the drag inside dnd-kit's listener) or turned on during it (the key that lifts).
  const keyDrag = useRef(false);
  useEffect(() => {
    const during = new WeakSet<Event>();
    const mark = (e: KeyboardEvent) => {
      if (keyDrag.current) during.add(e);
    };
    const stop = (e: KeyboardEvent) => {
      if (keyDrag.current || during.has(e)) e.stopPropagation();
    };
    window.addEventListener('keydown', mark, true);
    document.addEventListener('keydown', stop);
    return () => {
      window.removeEventListener('keydown', mark, true);
      document.removeEventListener('keydown', stop);
    };
  }, []);

  // ⌥-drag: the card drags natively, with its link for another app (nativeCardDrag).
  useEffect(
    () =>
      nativeCardDrag(() => ({
        selection: live.current.selection,
        lookup: live.current.lookup,
        containers: live.current.containers,
        byId: live.current.index.byId,
        stacks: app.library.stacks,
      })),
    [],
  );

  // A drop shows its new order until the page has it (the write, then the live query).
  useEffect(() => {
    if (!pending) return;
    if (pending.page !== page) {
      setPending(null);
      return;
    }
    const timer = setTimeout(() => setPending(null), 1800);
    return () => clearTimeout(timer);
  }, [pending, page]);

  const base = useCallback((container: string, moving: ReadonlySet<string>) => {
    const c = live.current.containers.find((x) => x.id === container);
    return (c?.items ?? []).filter((i) => !moving.has(i.id)).map((i) => i.id);
  }, []);

  const outsideMode = useCallback(
    (target: PointerDropTarget, ids: readonly string[]) =>
      outsideDropMode(live.current.index, live.current.pageId, target.collectionId, ids),
    [],
  );

  /**
   * What is under the pointer. The topmost element decides, as it would for a click: a collection
   * target there (a sidebar row, a rail tile, a subcollection's card) takes the drop, unless it is
   * the page's own collection; the page's dnd-kit zones count only when the page is on top, since
   * dnd-kit goes by rects and knows nothing of a flyout, sheet or menu drawn over them.
   */
  const hitAt = useCallback((pt: { x: number; y: number }): Hit => {
    const top = topAt(pt.x, pt.y);
    const target = targetOf(top);
    return {
      target: target && target.collectionId !== live.current.pageId ? target : null,
      // Where nothing can be hit-tested (no elementsFromPoint), dnd-kit has the say.
      page: top ? top.closest('[data-page]') !== null : !document.elementsFromPoint,
    };
  }, []);

  // What a screen reader hears. dnd-kit's live region speaks for the page's zones; over a
  // collection outside them (which dnd-kit never sees) a region of our own says where the cards
  // are and what letting go does, once per target, as dnd-kit says each zone once; dnd-kit's own
  // line is muted then, and wherever the page is not on top. A drop's outcome there is the toast's
  // (a status region), so dnd-kit adds nothing.
  const [heard, setHeard] = useState('');
  const spoken = useRef<{ id: string; mode: PointerDropMode } | null>(null);
  const speak = useCallback((lit: PointerDropTarget | null, mode: PointerDropMode | undefined) => {
    const was = spoken.current;
    const now = lit ? { id: lit.collectionId, mode: mode ?? 'add' } : null;
    if (was?.id === now?.id && was?.mode === now?.mode) return;
    spoken.current = now;
    const nameOf = (id: string) =>
      (live.current.index.collectionById.get(id)?.name as string | undefined) ?? '';
    const drag = activeRef.current;
    const count = drag?.type === 'item' ? (drag.outIds ?? drag.ids).length : 1;
    if (now) {
      const key = now.mode === 'move' ? 'page.drag.overMove' : 'page.drag.overAdd';
      setHeard(t(key, { count, name: nameOf(now.id) }));
    } else if (was) setHeard(t('page.drag.offCollection', { name: nameOf(was.id) }));
  }, []);
  const announcements = useMemo((): Announcements => {
    /** dnd-kit's zone is not what the pointer is on: a collection target, or a cover. */
    const elsewhere = () => {
      const pt = pointer.current;
      if (activeRef.current?.type !== 'item' || !pt) return false;
      const h = hitAt(pt);
      return Boolean(h.target) || !h.page;
    };
    return {
      ...defaultAnnouncements,
      onDragOver(args) {
        return elsewhere() ? undefined : defaultAnnouncements.onDragOver(args);
      },
      onDragEnd(args) {
        return droppedOutside.current ? undefined : defaultAnnouncements.onDragEnd(args);
      },
    };
  }, [hitAt]);

  // A page left mid-drag lets go of the row it lit.
  useEffect(() => {
    const session = outside.current;
    return () => void session.end();
  }, []);

  // While items are dragged: where the pointer puts them, and strips that scroll near an edge.
  useEffect(() => {
    if (active?.type !== 'item') return;
    const moving = new Set(active.ids);
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      // The placeholder waits in the preview's container, or where the card was.
      const holder = previewRef.current?.container || active.from;
      const holderRoot = document.querySelector<HTMLElement>(
        `[data-container="${CSS.escape(holder)}"]`,
      );
      const next = holderRoot ? slotOf(holderRoot, active.itemId) : null;
      if (next && !sameSlot(next, slotRef.current)) {
        slotRef.current = next;
        setSlot(next);
      }
      const pt = pointer.current;
      const now = performance.now();
      if (pt && (hit.current.dirty || now - hit.current.at > HIT_MS)) {
        hit.current = { ...hitAt(pt), dirty: false, at: now };
      }
      // A collection target on top takes the drop; else a page zone, when the page is on top.
      const lit = pt ? hit.current.target : null;
      const id = !pt || hit.current.page ? over.current : null;
      const mode = lit ? outsideMode(lit, active.outIds ?? active.ids) : undefined;
      outside.current.hover(lit, mode);
      speak(lit, mode);
      if (asideRef.current !== Boolean(lit)) {
        asideRef.current = Boolean(lit);
        setAside(asideRef.current);
      }
      if (lit) {
        setZone(null);
        // A move takes the cards off the page; an add leaves them where they were.
        const want =
          mode === 'move' ? { ids: active.ids, container: '', index: 0 } : origin.current;
        const cur = previewRef.current;
        if (want && (cur?.container !== want.container || cur.index !== want.index)) {
          setPreview(want);
        }
        return;
      }
      if (!id) {
        setZone(null);
        return;
      }
      if (!pt) return;
      if (id.startsWith('h:') || isTabDrop(id)) {
        setZone(id);
        const cur = previewRef.current;
        if (!cur || cur.container !== '') setPreview({ ids: active.ids, container: '', index: 0 });
        return;
      }
      if (!id.startsWith('c:')) return;
      setZone(null);
      const container = id.slice(2);
      const root = document.querySelector<HTMLElement>(
        `[data-container="${CSS.escape(container)}"]`,
      );
      if (!root) return;
      if (root.dataset.scrolls !== undefined) {
        const r = root.getBoundingClientRect();
        const left = pt.x - r.left;
        const right = r.right - pt.x;
        if (left < EDGE) root.scrollLeft -= Math.ceil(((EDGE - left) / EDGE) * 16);
        else if (right < EDGE) root.scrollLeft += Math.ceil(((EDGE - right) / EDGE) * 16);
      }
      // Their places in the layout, not a frame of their slide there.
      const cells = cellRects(root);
      cells.sort((a, b) => a.index - b.index);
      const cur = previewRef.current;
      const here = cur?.container === container ? cur.index : -1;
      lock.current = keptLock(cells, pt, lock.current);
      const target = dropTarget(cells, pt, moving, here, lock.current);
      if (!target) return;
      if (target.hit) lock.current = target.hit;
      const index = targetIndex(base(container, moving), target);
      if (!cur || cur.container !== container || cur.index !== index) {
        setPreview({ ids: active.ids, container, index });
      }
    };
    raf = requestAnimationFrame(step);
    // A view that scrolls under a resting pointer changes what it is on.
    const scrolled = () => void (hit.current.dirty = true);
    window.addEventListener('scroll', scrolled, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', scrolled, true);
    };
  }, [active, base, outsideMode, hitAt, speak]);

  const track = useCallback((e: PointerEvent | TouchEvent) => {
    const p = pointOf(e);
    if (p) {
      pointer.current = p;
      hit.current.dirty = true;
    }
  }, []);
  const stopTracking = useCallback(() => {
    window.removeEventListener('pointermove', track, true);
    window.removeEventListener('touchmove', track, true);
  }, [track]);
  useEffect(() => stopTracking, [stopTracking]);
  // A page left mid-drag gives the cursor back (CARD_DRAG, styles.css).
  useEffect(() => () => document.documentElement.removeAttribute(CARD_DRAG), []);

  /** The drag on now, from onDragStart until reset: what it was started with. */
  const session = useRef<{ input: DragInput } | null>(null);
  const cancelRef = useRef<() => void>(() => {});
  const cancelUnheard = useCallback(() => cancelRef.current(), []);
  // The backstop (d2-drag): what ends a drag in dnd-kit's sensor ends the page's too, checked once
  // dnd-kit has heard the event (a drop it reports ends the drag first, and nothing is left to do);
  // Escape ends every kind; and a drag never outlives the window's focus, since its release may
  // then never come. Each ends as a cancel: nothing is written.
  useEffect(() => {
    const after = (e: Event) => {
      const s = session.current;
      if (!s) return;
      const ends =
        e.type === 'keydown'
          ? (e as KeyboardEvent).key === 'Escape'
          : ENDS[s.input].includes(e.type);
      if (!ends) return;
      setTimeout(() => {
        if (session.current === s) cancelRef.current();
      }, 0);
    };
    const blur = () => {
      if (session.current) cancelRef.current();
    };
    const types = ['keydown', ...ENDS.pointer, ...ENDS.touch];
    for (const type of types) window.addEventListener(type, after, true);
    window.addEventListener('blur', blur);
    return () => {
      for (const type of types) window.removeEventListener(type, after, true);
      window.removeEventListener('blur', blur);
    };
  }, []);

  const reset = () => {
    session.current = null;
    document.documentElement.removeAttribute(CARD_DRAG);
    release.current?.();
    release.current = null;
    outside.current.end();
    origin.current = null;
    asideRef.current = false;
    setAside(false);
    keyDrag.current = false;
    stopTracking();
    setActive(null);
    setPreview(null);
    setZone(null);
    setLine(null);
    over.current = null;
    lock.current = null;
    pointer.current = null;
    slotRef.current = null;
  };

  const onDragStart = (e: DragStartEvent) => {
    const data = e.active.data.current as Record<string, unknown> | undefined;
    // The preview may make the page shorter: it must not scroll the page under the pointer.
    release.current?.();
    release.current = holdPageHeight(ctx.collectionId);
    pointer.current = pointOf(e.activatorEvent);
    hit.current = { target: null, page: true, dirty: true, at: 0 };
    droppedOutside.current = false;
    spoken.current = null;
    setHeard('');
    keyDrag.current = e.activatorEvent instanceof KeyboardEvent;
    session.current = { input: inputOf(e.activatorEvent) };
    window.addEventListener('pointermove', track, true);
    window.addEventListener('touchmove', track, { capture: true, passive: true });
    setDropping(false);
    setLastKind((data?.type as ActiveDrag['type'] | undefined) ?? null);
    document.documentElement.setAttribute(CARD_DRAG, '');
    if (data?.type === 'item') {
      const itemId = data.itemId as string;
      const from = data.container as string;
      const { selection: sel, containers: all } = live.current;
      const ids =
        sel.has(itemId) && sel.size > 1
          ? all.flatMap((c) => c.items.filter((i) => sel.has(i.id)).map((i) => i.id))
          : [itemId];
      const rect = e.active.rect.current.initial;
      const width = (data.width as number | undefined) ?? rect?.width ?? 200;
      const height = (data.height as number | undefined) ?? rect?.height ?? 200;
      const at = pointer.current;
      const outIds =
        ids.length === 1 && from === REST
          ? stackCellMembers(itemId, all, app.library.stacks)
          : null;
      const drag: ActiveDrag = {
        type: 'item',
        itemId,
        ids,
        ...(outIds ? { outIds } : {}),
        from,
        width,
        height,
        natural: Boolean(data.natural),
        variant: (data.variant as TileVariant | undefined) ?? 'tile',
        fitted: Boolean(data.fitted),
        grab:
          at && rect
            ? { x: (at.x - rect.left) / width, y: (at.y - rect.top) / height }
            : { x: 0.5, y: 0.5 },
      };
      slotRef.current = null;
      setSlot(null);
      const moving = new Set(ids);
      const source = all.find((c) => c.id === from)?.items ?? [];
      const index = source
        .slice(
          0,
          source.findIndex((i) => i.id === itemId),
        )
        .filter((i) => !moving.has(i.id)).length;
      origin.current = { ids, container: from, index: Math.max(0, index) };
      setPreview(origin.current);
      setActive(drag);
    } else if (data?.type === 'block') {
      setActive({ type: 'block', blockId: data.blockId as string });
    } else if (data?.type === 'tab') {
      setActive({ type: 'tab', tabId: data.tabId as string });
    } else if (data?.type === 'insert') {
      setActive({
        type: 'insert',
        presetId: data.presetId as string,
        props: data.props as Record<string, unknown> | undefined,
      });
    }
  };

  const lineFor = (e: DragMoveEvent | DragOverEvent) => {
    if (activeRef.current?.type !== 'insert') return;
    const id = e.over?.id;
    const shown = live.current.blocks;
    if (id === undefined) return setLine(null);
    if (id === dndId.blocksEnd) return setLine(shown.length);
    const at = shown.findIndex((b) => b.id === id);
    if (at < 0) return setLine(null);
    const rect = e.over!.rect;
    const y = pointer.current?.y ?? rect.top;
    setLine(at + (y > rect.top + rect.height / 2 ? 1 : 0));
  };

  const onDragOver = (e: DragOverEvent) => {
    over.current = e.over ? String(e.over.id) : null;
    if (!e.over && activeRef.current?.type === 'item') setZone(null);
    lineFor(e);
  };

  const onDragEnd = (e: DragEndEvent) => {
    const drag = activeRef.current;
    // What the pointer is on as it lets go, read afresh (a release can beat the next frame): a
    // collection target on top takes the drop, and a page zone counts only with the page on top.
    const pt = pointer.current;
    const now = drag?.type === 'item' && pt ? hitAt(pt) : null;
    const overId = e.over && (!now || now.page) ? String(e.over.id) : null;
    const outsideDrop =
      now?.target && drag?.type === 'item'
        ? { target: now.target, mode: outsideMode(now.target, drag.outIds ?? drag.ids) }
        : null;
    droppedOutside.current = Boolean(outsideDrop);
    const shownPreview = previewRef.current;
    const lineAt = line;
    setDropping(true);
    reset();
    if (!drag) return;
    if (drag.type === 'item') {
      const moving = new Set(drag.ids);
      if (outsideDrop) {
        const { target, mode } = outsideDrop;
        const out = drag.outIds ?? drag.ids;
        if (mode === 'move') {
          void moveIntoSubcollection(app, out, ctx.collectionId, target.collectionId);
          // The target hears of it as of its own drops (a rail flyout row closes its menu).
          target.landed?.();
        } else target.drop(out);
        return;
      }
      // From a read-down section: a drop in one of the page's rows (or "Everything else")
      // features the items there as links; sections take no drops (ADR-0018 §3, §5).
      // Onto the tab that shows the cards: to the end of "Everything else" (a read-down item is
      // featured there, as a drop in its section would).
      if (overId && isTabDrop(overId)) {
        if (isDown(drag.from)) {
          void run((ed) => ed.featureItems(ctx.collectionId, drag.ids, null));
          return;
        }
        const order = page.rest.filter((i) => !moving.has(i.id)).map((i) => i.id);
        void run((ed) => ed.moveItems(drag.ids, { block: null, index: order.length }, order));
        return;
      }
      if (isDown(drag.from)) {
        const target = overId?.startsWith('h:') ? overId.slice(2) : shownPreview?.container;
        if (!target || isDown(target)) return;
        void run((ed) =>
          ed.featureItems(ctx.collectionId, drag.ids, target === REST ? null : target),
        );
        return;
      }
      if (shownPreview && isDown(shownPreview.container)) return;
      if (overId?.startsWith('h:')) {
        const row = overId.slice(2);
        const order = base(row, moving);
        void run((ed) => ed.moveItems(drag.ids, { block: row, index: order.length }, order));
        return;
      }
      if (!overId || !shownPreview || !shownPreview.container) return;
      const container = shownPreview.container;
      const order = base(container, moving);
      // Dropped where it was: nothing to write.
      if (drag.ids.length === 1 && container === drag.from) {
        const was = base(container, new Set()).indexOf(drag.itemId);
        if (was === shownPreview.index) return;
      }
      setPending({ preview: shownPreview, page });
      void run((ed) =>
        ed.moveItems(
          drag.ids,
          { block: container === REST ? null : container, index: shownPreview.index },
          order,
        ),
      );
      return;
    }
    if (drag.type === 'block') {
      if (!overId) return;
      const shown = live.current.blocks.map((b) => b.id);
      if (overId === dndId.bodyTab || overId.startsWith('tab:')) {
        const tab = overId === dndId.bodyTab ? null : overId.slice(4);
        if (tab === activeTabId) return;
        // The derived Cards tab gets its block first, in the same undo step (core/page/tabs.ts).
        void run((ed) =>
          ed.transaction((tx) => moveBlockToTab(tx, page, ctx.tabs, drag.blockId, tab)),
        );
        return;
      }
      const from = shown.indexOf(drag.blockId);
      const to = overId === dndId.blocksEnd ? shown.length - 1 : shown.indexOf(overId);
      if (from < 0 || to < 0 || from === to) return;
      void run((ed) => ed.moveBlock(drag.blockId, { parent: activeTabId, index: to }, shown));
      return;
    }
    if (drag.type === 'tab') {
      if (!overId?.startsWith('tab:')) return;
      // The tabs as the bar shows them, the derived Cards tab among them (core/page/tabs.ts).
      const tabs = movableTabs(ctx.tabs);
      const from = tabs.indexOf(drag.tabId);
      const to = tabs.indexOf(overId.slice(4));
      if (from < 0 || to < 0 || from === to) return;
      void run((ed) => ed.transaction((tx) => moveTabTo(tx, ctx.tabs, drag.tabId, to)));
      return;
    }
    if (drag.type === 'insert' && lineAt !== null && overId) {
      void ctx.insert(drag.presetId, { parent: activeTabId, index: lineAt }, drag.props);
    }
  };

  const onDragCancel = () => {
    setDropping(true);
    reset();
  };
  cancelRef.current = onDragCancel;

  const shown = preview ?? pending?.preview ?? null;
  const state: DragState = useMemo(
    () => ({
      active,
      preview: shown,
      lookup,
      zone,
      line,
      moving: new Set(shown?.ids ?? []),
    }),
    [active, shown, lookup, zone, line],
  );

  // After the drop the overlay keeps its last children while it flies home (dnd-kit clones
  // them), so the lifted card hears that it is settling through DroppingContext.
  let overlayContent: ReactNode = null;
  if (active?.type === 'item') {
    const item = lookup.get(active.itemId);
    if (item) {
      overlayContent = (
        <LiftedCard
          item={item}
          count={active.ids.length}
          width={active.width}
          height={active.height}
          natural={active.natural}
          variant={active.variant}
          fitted={active.fitted}
          grab={active.grab}
          target={slot}
          aside={aside}
        />
      );
    }
  } else if (active?.type === 'insert') {
    const preset = insertPreset(active.presetId);
    if (preset) {
      const Icon = preset.icon;
      overlayContent = (
        <div className="page-insert-chip inline-flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-[13px] font-medium text-ink shadow-(--panel-shadow)">
          <Icon className="size-4 text-muted" aria-hidden />
          {t(preset.label)}
        </div>
      );
    }
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collide}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      autoScroll={{ threshold: { x: 0, y: 0.14 }, acceleration: 12 }}
      onDragStart={onDragStart}
      onDragMove={lineFor}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: t('page.drag.instructions') },
      }}
    >
      <UnheardEnd dragging={active !== null} cancel={cancelUnheard} />
      <DragContext.Provider value={state}>{children}</DragContext.Provider>
      <DroppingContext.Provider value={dropping}>
        <DragOverlay
          className={DRAG_LAYER_CLASS}
          dropAnimation={lastKind === 'item' ? dropAnimation : null}
          zIndex={70}
        >
          {overlayContent}
        </DragOverlay>
      </DroppingContext.Provider>
      <div className="sr-only" role="status" aria-live="assertive" aria-atomic data-drag-live="">
        {heard}
      </div>
    </DndContext>
  );
}

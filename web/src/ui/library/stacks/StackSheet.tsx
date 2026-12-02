// An open stack (WP-10.24, 07 §4.6, R-26): a 960 px dialog over the dimmed grid with the stack's
// editable name, its count, Promote to collection, Unstack and Delete stack and items…, and the
// members in a masonry that reorders by drag (or with Alt and the arrow keys on a focused member;
// ⌘Z undoes a move).
// A member dragged past the sheet's edge leaves the stack (round 2, 2026-11-29: "can't be dragged
// out of the stack"): the sheet and its scrim step aside, the member waits beside the pointer as
// a small token, and the collection targets behind the sheet (the pointer-drag registry,
// ui/library/drag/pointerTargets.ts: sidebar rows, rail tiles and flyout rows, Home cards, a
// page's collection cards) light as they do for a page card. Letting go on one takes the member
// out of the stack and into that collection; anywhere else, out of the stack only. One Undo (the
// toast's, or ⌘Z in the sheet) puts it back. Escape while it is out keeps it in the stack.
// Each member removes from the stack (with Undo) or goes on top from its corner. A click opens the
// item over the sheet. Esc closes it and the focus returns to the stack's tile. Every change is
// one engine transaction (core/stacks.ts Stacker).
import type { Row } from '@saver/extension/sync/merge';
import { FolderPlus, Layers, Trash2, Ungroup, X } from 'lucide-react';
import { Dialog as D } from 'radix-ui';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { stackName, stackOrigin, type StackMoveUndo } from '@/core/stacks';
import { stackView, useStacker } from '@/data/stacks';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Tip } from '@/ui/kit/popover';
import { Card, cardHeight } from '../Card';
import {
  dropTargetAt,
  outsideDropMode,
  PointerDropSession,
  topAt,
  type PointerDropMode,
  type PointerDropTarget,
} from '../drag/pointerTargets';
import { NameDialog } from '../organize/NameDialog';
import { act } from '../organize/errors';
import { libraryUndo, offerUndo, rowsHold, type UndoStep } from '../undo';
import { useUi } from '../ui-state';
import { routeTo } from './navigate';
import { moveTo, placeAt, sheetLayout, type SheetPlace } from './sheet_layout';
import { stackLabel } from './StackCard';
import { takeOutOf } from './take_out';
import '@/styles/stacks.css';

const DRAG_START_PX = 6;
const noop = () => {};
/** The longest side of the member while it waits outside the sheet, and its gap from the pointer. */
const TOKEN_SIZE = 96;
const TOKEN_GAP = 14;
/** How often a resting pointer outside the sheet reads what it is on (a flyout opens under it). */
const HIT_MS = 150;
/**
 * How far past the sheet's edge the pointer goes before the member is out: a hand that overshoots
 * the edge a little while reordering keeps reordering (round 2 review: a few px took it out).
 */
const OUT_SLACK = 12;
/** On the root while a member is outside the sheet: the page under the modal takes the pointer. */
const OUT_ATTR = 'data-stack-out';

interface Drag {
  id: string;
  pointer: number;
  /** Where it was grabbed, inside the card. */
  grab: { x: number; y: number };
  start: { x: number; y: number };
  /** The pointer, in the member area's coordinates. */
  at: { x: number; y: number };
  moved: boolean;
  /** The member the last move went past: crossing it again in its new place does not swap back. */
  past: string | null;
  /** Past the sheet's edge, leaving the stack: the pointer in the window's coordinates. */
  out: { x: number; y: number } | null;
}

/** What a release outside the sheet lands on: a collection, and what its drop does. */
interface OutsideHit {
  target: PointerDropTarget;
  mode: PointerDropMode;
  pageId: string | null;
}

/** What ⌘Z in the sheet undoes, newest last: a reorder, or a step of the library's undo. */
type SheetUndo = { move: StackMoveUndo } | { step: UndoStep };

/** A value for an attribute selector in double quotes. */
const quoted = (v: string) => v.replace(/["\\]/g, '\\$&');

/**
 * Focuses the item's card once the grid or the page shows it on its own, out of any stack: the
 * stack's tile goes a draw or two after the write (LibraryScreen's focusCard waits the same way).
 * Leaves a focus someone put elsewhere meanwhile, and gives up after about a second.
 */
function focusCardOnItsOwn(itemId: string): void {
  let frames = 0;
  const tryFocus = () => {
    const now = document.activeElement;
    if (now && now !== document.body) return;
    const card = [
      ...document.querySelectorAll<HTMLElement>(`[data-item="${quoted(itemId)}"]`),
    ].find((el) => !el.closest('[data-stack], [data-stack-sheet]'));
    if (card) {
      card.focus({ preventScroll: true });
      card.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    } else if ((frames += 1) <= 60) requestAnimationFrame(tryFocus);
  };
  tryFocus();
}

/**
 * Whether the topmost element at (x, y) is part of what the open sheet covers: the app behind its
 * modal (Radix marks it data-aria-hidden), not something drawn over the sheet since it opened (a
 * rail flyout's menu, opened mid-drag). The sheet and its scrim, stepped aside, take no pointer.
 */
function coveredBySheet(x: number, y: number): boolean {
  const top = topAt(x, y);
  return !top || top === document.body || top.closest('[data-aria-hidden="true"]') !== null;
}

/** The collection page under the sheet, if one is open. */
const pageUnder = () => document.querySelector('[data-page]')?.getAttribute('data-page') ?? null;

export function StackSheet({ stackId, onClose }: { stackId: string; onClose(): void }) {
  const app = useApp();
  const { account, library, notify } = app;
  const ui = useUi();
  const stacker = useStacker(account);
  // One view per library read: a new one each draw would reset the order below on every draw.
  const view = useMemo(() => stackView(library.stacks, stackId), [library.stacks, stackId]);
  const members = useMemo(() => view?.members ?? [], [view]);
  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const count = members.length;
  const label = view ? stackLabel(view.stack, count) : '';
  const [promoting, setPromoting] = useState(false);

  // The order shown: the stack's, or the live one while a member is dragged. The pointer's
  // handlers read the live drag and order from refs: moves come faster than draws.
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = useCallback((next: Drag | null) => {
    dragRef.current = next;
    setDragState(next);
  }, []);
  const [order, setOrderState] = useState<string[]>(() => members.map((m) => m.id));
  const orderRef = useRef(order);
  const setOrder = useCallback((next: string[]) => {
    orderRef.current = next;
    setOrderState(next);
  }, []);
  useEffect(() => {
    if (drag) return;
    const next = members.map((m) => m.id);
    if (orderRef.current.join() !== next.join()) setOrder(next);
  }, [members, drag, setOrder]);

  const sheet = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(880);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth || 880);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view?.shown]);

  const heightOf = useCallback(
    (id: string, w: number) => {
      const item = byId.get(id);
      return item ? cardHeight(item, w, { assets: library.assets.get(id) }) : w;
    },
    [byId, library.assets],
  );
  const shownKey = order.filter((id) => byId.has(id)).join(',');
  const { places, height } = useMemo(
    () => sheetLayout(shownKey ? shownKey.split(',') : [], width, heightOf),
    [shownKey, width, heightOf],
  );
  const placeOf = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  const placesRef = useRef(places);
  placesRef.current = places;

  // -- Name -------------------------------------------------------------------------------------
  const own = view ? (typeof view.stack.name === 'string' ? view.stack.name : '') : '';
  const [name, setName] = useState(own);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setName(own);
  }, [own]);
  const commitName = () => {
    editing.current = false;
    if (name.trim() === own.trim()) return;
    const was = own;
    const next = name;
    // ⌘Z puts the old name back (the library's undo, audit AU-4).
    void act(notify, () => stacker.rename(stackId, next)).then(
      (ok) =>
        ok &&
        offerUndo(notify, {
          message: t('undo.renamed', { name: next.trim() || label }),
          quiet: true,
          undo: () => stacker.rename(stackId, was),
          redo: () => stacker.rename(stackId, next),
          stillDone: rowsHold('stacks', [stackId], (r) => (r.name ?? '') === next.trim()),
          stillUndone: rowsHold('stacks', [stackId], (r) => (r.name ?? '') === was.trim()),
        }),
    );
  };

  // -- Reorder ----------------------------------------------------------------------------------
  // The move names the member it now goes before in the order shown (the cover first), never an
  // index: the stack_key order behind it has no cover first, and an index applied there moved the
  // wrong member, so the order snapped back (AU-2). ⌘Z (Ctrl+Z) undoes the last moves, and a
  // member taken out (dragged out, or removed), newest first.
  const undos = useRef<SheetUndo[]>([]);
  const commitMove = useCallback(
    (id: string, next: string[]) => {
      if (next.join() === members.map((m) => m.id).join()) return;
      const before = next[next.indexOf(id) + 1] ?? null;
      void act(notify, async () => {
        const undo = await stacker.move(stackId, id, before);
        if (undo) undos.current.push({ move: undo });
      });
    },
    [members, notify, stackId, stacker],
  );
  const onSheetKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const z = e.key === 'z' || e.key === 'Z';
    if (!z || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    const target = e.target as Element;
    // In a field ⌘Z is the field's own. Keys from a dialog opened over the sheet (a portal, which
    // bubbles through the React tree) are not the sheet's, nor is ⌘Z while a member is dragged.
    if (target.closest?.('input, textarea, [contenteditable]')) return;
    if (!sheet.current?.contains(target) || drag) return;
    // A step its toast's Undo already took (or the library dropped) is gone from the library's
    // stack: the key goes to the one before it (round 2 review: the first ⌘Z did nothing).
    let undo = undos.current.pop();
    while (undo && 'step' in undo && !libraryUndo.has(undo.step)) undo = undos.current.pop();
    if (!undo) return;
    e.preventDefault();
    e.stopPropagation();
    if ('move' in undo) void act(notify, () => stacker.restore(stackId, undo.move));
    else void libraryUndo.undoStep(undo.step);
  };

  // -- Out of the sheet -------------------------------------------------------------------------
  /** The member whose own card takes the focus when the sheet closes because the stack went. */
  const focusAfter = useRef<string | null>(null);
  const session = useRef(new PointerDropSession());
  const [heard, setHeard] = useState('');
  const spoken = useRef('');
  const speak = useCallback(
    (hit: OutsideHit | null) => {
      const now = hit ? `${hit.target.collectionId}:${hit.mode}` : 'out';
      if (spoken.current === now) return;
      spoken.current = now;
      const nameOf = (id: string) =>
        (library.index.collectionById.get(id)?.name as string | undefined) ?? '';
      setHeard(
        hit
          ? t(hit.mode === 'move' ? 'page.drag.overMove' : 'page.drag.overAdd', {
              count: 1,
              name: nameOf(hit.target.collectionId),
            })
          : t('stack.drag.out'),
      );
    },
    [library.index],
  );
  /** The collection the topmost element at (x, y) is in, behind the sheet (it stepped aside). */
  const outsideAt = useCallback(
    (x: number, y: number, id: string): OutsideHit | null => {
      const target = dropTargetAt(x, y, { throughModal: true });
      const pageId = pageUnder();
      // The page's own collection takes nothing: a release there is "out of the stack" only.
      if (!target || target.collectionId === pageId) return null;
      const mode = pageId
        ? outsideDropMode(library.index, pageId, target.collectionId, [id])
        : ('add' as const);
      return { target, mode, pageId };
    },
    [library.index],
  );
  const hoverOut = useCallback(
    (pt: { x: number; y: number }, id: string) => {
      const hit = outsideAt(pt.x, pt.y, id);
      session.current.hover(hit?.target ?? null, hit?.mode);
      speak(hit);
    },
    [outsideAt, speak],
  );
  const leaveOut = useCallback(() => {
    document.documentElement.removeAttribute(OUT_ATTR);
    session.current.end();
    spoken.current = '';
    setHeard('');
  }, []);
  // A sheet closed mid-drag lets go of what it lit and gives the page its pointer back.
  useEffect(() => leaveOut, [leaveOut]);
  // A resting pointer outside: what it is on may change under it (a rail flyout opening).
  const isOut = drag?.out != null;
  useEffect(() => {
    if (!isOut) return;
    const timer = setInterval(() => {
      const d = dragRef.current;
      if (d?.out) hoverOut(d.out, d.id);
    }, HIT_MS);
    return () => clearInterval(timer);
  }, [isOut, hoverOut]);

  const dropOut = useCallback(
    async (id: string, hit: OutsideHit | null) => {
      // The member that would be left in the stack's place, read now: the library may read the
      // take-out before it is done, and the order shown is empty by then (round 2 review).
      const left = orderRef.current.find((m) => m !== id) ?? null;
      // The target hears of the drop as of its own (a rail flyout row closes its menu).
      hit?.target.landed?.();
      const result = await takeOutOf(app, stacker, {
        stackId,
        label,
        ids: [id],
        to: hit
          ? { collectionId: hit.target.collectionId, mode: hit.mode, pageId: hit.pageId }
          : undefined,
      });
      if (!result) return;
      undos.current.push({ step: result.step });
      if (result.dissolved) {
        // The stack's tile goes with it: the focus goes to the member left in its place.
        focusAfter.current = left;
        onClose();
      }
    },
    [app, label, onClose, stackId, stacker],
  );

  // -- Pointer ----------------------------------------------------------------------------------
  const local = (e: { clientX: number; clientY: number }) => {
    const r = area.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  /** Whether the pointer is more than `slack` px outside the sheet's box. */
  const outsideSheet = (e: { clientX: number; clientY: number }, slack = 0) => {
    const r = sheet.current?.getBoundingClientRect();
    if (!r) return false;
    return (
      e.clientX < r.left - slack ||
      e.clientX > r.right + slack ||
      e.clientY < r.top - slack ||
      e.clientY > r.bottom + slack
    );
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if ((e.target as Element).closest('button, a, input')) return;
    const p = placeOf.get(id);
    if (!p || !area.current) return;
    const at = local(e);
    setDrag({
      id,
      pointer: e.pointerId,
      grab: { x: at.x - p.x, y: at.y - p.y },
      start: at,
      at,
      moved: false,
      past: null,
      out: null,
    });
  };
  const goOut = (d: Drag, e: globalThis.PointerEvent) => {
    // The page under the sheet takes the pointer now: its rail tiles hear it (a flyout opens).
    try {
      area.current?.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured.
    }
    setOrder(members.map((m) => m.id));
    const out = { x: e.clientX, y: e.clientY };
    setDrag({ ...d, moved: true, past: null, out });
    document.documentElement.setAttribute(OUT_ATTR, '');
    speak(null);
    hoverOut(out, d.id);
  };
  /** Back over the sheet: the member is a reorder again, and nothing outside is lit. */
  const comeBack = (d: Drag, e: globalThis.PointerEvent) => {
    leaveOut();
    setHeard(t('stack.drag.back'));
    try {
      area.current?.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that is gone: the window still hears it.
    }
    setDrag({ ...d, at: local(e), past: null, out: null });
  };
  const onPointerMove = (e: globalThis.PointerEvent) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointer || !area.current) return;
    if (d.out) {
      // Over the sheet again, it goes back to the reorder (round 2 review: once out, any release
      // took it out of the stack). Out takes OUT_SLACK px past the edge, back only the edge: a
      // hand that wobbles on the edge does not flip it. Not over what is drawn where the sheet
      // was (a rail flyout opened over it), nor over a collection that takes the drop there.
      if (
        !outsideSheet(e) &&
        coveredBySheet(e.clientX, e.clientY) &&
        !outsideAt(e.clientX, e.clientY, d.id)
      )
        return comeBack(d, e);
      const out = { x: e.clientX, y: e.clientY };
      setDrag({ ...d, out });
      hoverOut(out, d.id);
      return;
    }
    const at = local(e);
    const moved = d.moved || Math.hypot(at.x - d.start.x, at.y - d.start.y) >= DRAG_START_PX;
    if (moved && !d.moved) {
      try {
        area.current.setPointerCapture(e.pointerId);
      } catch {
        // A pointer that is gone: the window still hears it.
      }
    }
    if (!moved) return setDrag({ ...d, at, moved });
    if (outsideSheet(e, OUT_SLACK)) return goOut(d, e);
    const current = orderRef.current;
    const over = placeAt(placesRef.current, at.x, at.y, d.id);
    if (over && over.id !== d.past) {
      // Onto a member after it: it goes after that one; before it: before.
      const next = moveTo(current, d.id, current.indexOf(over.id));
      if (next.join() !== current.join()) setOrder(next);
    }
    setDrag({ ...d, at, moved, past: over ? over.id : null });
  };
  const endDrag = (e: globalThis.PointerEvent, cancel = false) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointer) return;
    setDrag(null);
    if (!d.moved) return;
    // The click that follows a drag opens nothing.
    const swallow = (c: MouseEvent) => {
      c.stopPropagation();
      c.preventDefault();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    if (d.out) {
      // Read afresh where it lets go (a release can beat the next reading).
      const hit = cancel ? null : outsideAt(e.clientX, e.clientY, d.id);
      leaveOut();
      if (!cancel) void dropOut(d.id, hit);
      return;
    }
    // A member that came back from outside said so; the reorder's drop says nothing more.
    setHeard('');
    if (cancel) setOrder(members.map((m) => m.id));
    else commitMove(d.id, orderRef.current);
  };
  // The drag hears the pointer on the window: past the sheet's edge it is no longer captured.
  const handlers = useRef({ move: onPointerMove, end: endDrag });
  handlers.current = { move: onPointerMove, end: endDrag };
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: globalThis.PointerEvent) => handlers.current.move(e);
    const up = (e: globalThis.PointerEvent) => handlers.current.end(e);
    const cancel = (e: globalThis.PointerEvent) => handlers.current.end(e, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [dragging]);

  const onMemberKey = (e: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (e.key === 'Enter' && !e.altKey) {
      // Return on a control inside the member (its corner's Remove, its card's bar) presses that
      // control; only on the member itself does it open the item (round 2 review: Return on
      // "Remove from stack" opened the item, so the keyboard could not take a member out).
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      routeTo({ item: id });
      return;
    }
    if (!e.altKey) return;
    const at = order.indexOf(id);
    const step =
      e.key === 'ArrowLeft' || e.key === 'ArrowUp'
        ? -1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? 1
          : 0;
    if (!step) return;
    e.preventDefault();
    const next = moveTo(order, id, at + step);
    setOrder(next);
    commitMove(id, next);
  };

  // -- Actions ----------------------------------------------------------------------------------
  const unstack = () => {
    // What Undo (in the toast, or ⌘Z) makes again: the members in their stack order, the name and
    // the cover. It is a new stack row; ⇧⌘Z unstacks that one (audit AU-4).
    const ids = [...members]
      .sort((a, b) => {
        const x = String(a.stack_key ?? '');
        const y = String(b.stack_key ?? '');
        return x < y ? -1 : x > y ? 1 : 0;
      })
      .map((m) => m.id);
    const cover = typeof view?.stack.cover_item_id === 'string' ? view.stack.cover_item_id : null;
    const was = own;
    // A post stack comes back a post stack, showing its handle (round 2 review).
    const { origin, sourceUrl } = stackOrigin(view?.stack);
    // The member on top, read before the unstack empties the order shown.
    const top = orderRef.current[0] ?? null;
    let current = stackId;
    void act(notify, () => stacker.unstack(stackId)).then((ok) => {
      if (!ok) return;
      offerUndo(notify, {
        message: t('stack.unstacked', { count }),
        key: `unstack:${stackId}`,
        label: t('stack.undo'),
        undo: async () => {
          current = await stacker.create(ids, { name: was || null, origin, sourceUrl });
          if (cover) await stacker.setCover(current, cover);
        },
        redo: () => stacker.unstack(current),
        // Members stacked again elsewhere since: their stack is theirs now.
        stillDone: rowsHold('items', ids, (r) => r.stack_id == null),
        stillUndone: rowsHold('stacks', [current], (r) => r.deleted_at == null),
      });
      // The tile goes: the focus goes to the member that was on top, on its own now.
      focusAfter.current = top;
      onClose();
    });
  };
  // "Remove from stack": the same step as a drag out onto nothing, with Undo (before round 2 the
  // toast had none).
  const remove = (item: Row) => void dropOut(item.id, null);
  const deleteAll = async () => {
    const ok = await ui.confirm({
      title: t('stack.deleteTitle', { count }),
      body: t('stack.deleteBody'),
      action: t('stack.deleteAction'),
      danger: true,
    });
    if (!ok) return;
    if (await act(notify, () => stacker.deleteWithItems(stackId), t('stack.deleted', { count })))
      onClose();
  };

  // Esc while a drag is held puts the members back (and a member outside back in the stack); Esc
  // in the name puts the name back.
  const onEscape = (e: globalThis.KeyboardEvent) => {
    if (drag?.moved) {
      e.preventDefault();
      if (drag.out) leaveOut();
      else setHeard('');
      setDrag(null);
      setOrder(members.map((m) => m.id));
      return;
    }
    // A name typed but not kept goes back first; an untouched field (the dialog focuses it on
    // open) lets Esc close the sheet.
    if (editing.current && document.activeElement instanceof HTMLInputElement) {
      e.preventDefault();
      editing.current = false;
      setName(own);
      document.activeElement.blur();
    }
  };
  const returnFocus = (e: Event) => {
    e.preventDefault();
    // The stack went (its last but one member out, or unstacked): its tile is gone, so the focus
    // goes to the member's own card once it shows, not to the page (round 2 review).
    if (focusAfter.current) return focusCardOnItsOwn(focusAfter.current);
    const tile = document.querySelector<HTMLElement>(
      `[data-stack="${quoted(stackId)}"] [data-item]`,
    );
    tile?.focus({ preventScroll: false });
  };

  const lifted = drag?.moved && !drag.out ? placeOf.get(drag.id) : null;
  const outside = drag?.out ? placeOf.get(drag.id) : null;
  const aside = isOut ? '' : undefined;

  return (
    <D.Root open onOpenChange={(open) => !open && onClose()}>
      <D.Portal>
        <D.Overlay
          className="stack-scrim fade-in fixed inset-0 z-40 bg-(--scrim) backdrop-blur-[6px]"
          data-aside={aside}
        />
        <D.Content
          aria-describedby={undefined}
          ref={sheet}
          onEscapeKeyDown={onEscape}
          // A toast's action (the Undo of a member taken out) is pressed over the sheet, not
          // outside it: the sheet stays, and shows the member back (round 2; a real press found
          // it, the old harness's el.click() never pressed anything).
          onInteractOutside={(e) => {
            if ((e.target as Element | null)?.closest?.('.toast-stack')) e.preventDefault();
          }}
          onKeyDown={onSheetKey}
          // The sheet itself takes the focus: on the close button its tip would show and take the
          // first Esc; Tab goes on to the name and the actions.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            sheet.current?.focus({ preventScroll: true });
          }}
          tabIndex={-1}
          onCloseAutoFocus={returnFocus}
          className="stack-sheet dialog-in fixed top-1/2 left-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 flex-col rounded-[20px] border border-line/70 bg-surface text-ink shadow-(--panel-shadow) outline-none"
          data-stack-sheet={stackId}
          data-aside={aside}
        >
          <D.Title className="sr-only">{label || t('stack.name')}</D.Title>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-6 pt-5 pb-4 sm:px-7">
            <div className="min-w-[200px] flex-1">
              <input
                className="stack-sheet-name"
                value={name}
                placeholder={view ? (stackName(view.stack) ?? t('stack.namePlaceholder')) : ''}
                aria-label={t('stack.name')}
                maxLength={200}
                disabled={!view?.shown}
                onChange={(e) => {
                  editing.current = true;
                  setName(e.target.value);
                }}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              <div className="stack-sheet-meta mt-1.5">{t('stack.count', { count })}</div>
            </div>
            {view?.shown && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" onClick={() => setPromoting(true)}>
                  <FolderPlus />
                  {t('stack.promote')}
                </Button>
                <Button size="sm" onClick={unstack}>
                  <Ungroup />
                  {t('stack.unstack')}
                </Button>
                <Button size="sm" variant="ghost" className="text-danger" onClick={deleteAll}>
                  <Trash2 />
                  {t('stack.deleteAll')}
                </Button>
              </div>
            )}
            <Tip label={t('close')}>
              <D.Close
                className="-mr-2 grid size-8 place-items-center rounded-full text-muted transition-[color,background-color,scale] duration-(--dur-fast,120ms) hover:bg-ink/6 hover:text-ink active:scale-95"
                aria-label={t('close')}
              >
                <X className="size-4" />
              </D.Close>
            </Tip>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-7 sm:px-7">
            {!view?.shown ? (
              <p className="py-10 text-center text-[14px] text-muted">{t('stack.gone')}</p>
            ) : (
              <>
                <p className="sr-only">{t('stack.moveHint')}</p>
                <div
                  ref={area}
                  role="list"
                  aria-label={t('stack.members')}
                  className="stack-members"
                  style={{ height: height + 8 }}
                >
                  {places.map((p) => (
                    <Member
                      key={p.id}
                      item={byId.get(p.id)!}
                      place={p}
                      moving={drag?.moved === true && drag.id === p.id}
                      cover={view.stack.cover_item_id === p.id}
                      onPointerDown={onPointerDown}
                      onKeyDown={onMemberKey}
                      onOpen={() => routeTo({ item: p.id })}
                      onRemove={remove}
                      onCover={(item) => void act(notify, () => stacker.setCover(stackId, item.id))}
                    />
                  ))}
                  {lifted && drag && (
                    <div
                      className="stack-lifted pointer-events-none absolute top-0 left-0 z-10"
                      style={{
                        width: lifted.w,
                        height: lifted.h,
                        transform: `translate(${drag.at.x - drag.grab.x}px, ${drag.at.y - drag.grab.y}px)`,
                      }}
                      aria-hidden
                    >
                      <Card
                        item={byId.get(drag.id)!}
                        width={lifted.w}
                        height={lifted.h}
                        selected={false}
                        onPointer={noop}
                        onOpen={noop}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
          <div
            className="sr-only"
            role="status"
            aria-live="assertive"
            aria-atomic
            data-drag-live=""
          >
            {heard}
          </div>
          <NameDialog
            open={promoting}
            onOpenChange={setPromoting}
            title={t('stack.promote')}
            description={t('stack.promoteDescription')}
            initial={view ? (stackName(view.stack) ?? '') : ''}
            action={t('stack.promoteAction')}
            onSubmit={async (collectionName) => {
              let id = '';
              const ok = await act(
                notify,
                async () => (id = await stacker.promote(stackId, collectionName)),
                t('stack.promoted', { count, name: collectionName.trim() }),
              );
              if (ok) {
                onClose();
                window.location.hash = `#/c/${id}`;
              }
              return ok;
            }}
          />
        </D.Content>
      </D.Portal>
      {/* Outside the sheet the member waits beside the pointer, small, so the row it would drop
          on shows: drawn on the body, above the sheet that stepped aside (a picture only). */}
      {outside &&
        drag?.out &&
        byId.get(drag.id) &&
        createPortal(
          <Token item={byId.get(drag.id)!} place={outside} at={drag.out} />,
          document.body,
        )}
    </D.Root>
  );
}

/** The member outside the sheet: its card at most TOKEN_SIZE on its long side, past the pointer. */
function Token({
  item,
  place,
  at,
}: {
  item: Row;
  place: SheetPlace;
  at: { x: number; y: number };
}) {
  const k = Math.min(1, TOKEN_SIZE / Math.max(place.w, place.h, 1));
  return (
    <div
      className="stack-token"
      data-lifted=""
      data-aside=""
      aria-hidden
      style={{
        width: place.w,
        height: place.h,
        transform: `translate(${at.x + TOKEN_GAP}px, ${at.y + TOKEN_GAP}px) scale(${k})`,
      }}
    >
      <Card
        item={item}
        width={place.w}
        height={place.h}
        selected={false}
        onPointer={noop}
        onOpen={noop}
      />
    </div>
  );
}

function Member({
  item,
  place,
  moving,
  cover,
  onPointerDown,
  onKeyDown,
  onOpen,
  onRemove,
  onCover,
}: {
  item: Row;
  place: SheetPlace;
  moving: boolean;
  cover: boolean;
  onPointerDown(e: PointerEvent<HTMLDivElement>, id: string): void;
  onKeyDown(e: KeyboardEvent<HTMLDivElement>, id: string): void;
  onOpen(): void;
  onRemove(item: Row): void;
  onCover(item: Row): void;
}) {
  return (
    <div
      role="listitem"
      tabIndex={0}
      className="stack-member rounded-(--radius-card) outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)]"
      data-member={item.id}
      data-moving={moving ? '' : undefined}
      style={{
        width: place.w,
        height: place.h,
        transform: `translate(${place.x}px, ${place.y}px)`,
      }}
      onPointerDown={(e) => onPointerDown(e, item.id)}
      onKeyDown={(e) => onKeyDown(e, item.id)}
      // A picture's own drag would take the pointer from the reorder (and from the drag out of
      // the sheet, which is the same pointer drag).
      onDragStart={(e) => e.preventDefault()}
    >
      <Card
        item={item}
        width={place.w}
        height={place.h}
        selected={false}
        onPointer={noop}
        onOpen={onOpen}
        onActivate={(e) => {
          if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) onOpen();
        }}
      />
      <div className="stack-member-tools">
        <Tip label={t('stack.remove')} side="top">
          <button
            type="button"
            className="stack-tool"
            aria-label={t('stack.remove')}
            onClick={() => onRemove(item)}
          >
            <X />
          </button>
        </Tip>
        {!cover && (
          <Tip label={t('stack.cover')} side="top">
            <button
              type="button"
              className="stack-tool"
              aria-label={t('stack.cover')}
              onClick={() => onCover(item)}
            >
              <Layers />
            </button>
          </Tip>
        )}
      </div>
    </div>
  );
}

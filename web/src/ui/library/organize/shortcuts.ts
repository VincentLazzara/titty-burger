// Keyboard of the grid (Mac Phase 9): arrows and Shift, Space or Return to open, Escape, Ctrl/⌘-A,
// and F (favorite), E (archive), T (tag), P (pin, on a collection page only: WP-10.37), N (quick
// note), Delete (Trash).
//
// The keys listen on window, so they act only for the cards (WP-10.15 review): a key another
// control has used (defaultPrevented) is left alone, and so is one pressed in a field, a dialog or
// menu, or on a page control that keeps the arrows for itself (radio groups, toggle groups,
// sliders, tabs, toolbars, the page inspector, a whiteboard). On any other button Enter and Space
// press the button and the arrows and letters do nothing. Delete and Backspace move the selection
// to the Trash only from a card or the grid itself, never from the page with nothing focused.
//
// F, E, P and Delete go on the library's undo stack (audit AU-4): ⌘Z and ⇧⌘Z undo and redo them,
// and the toast's Undo takes the same step. The ⌘Z keys and who answers them (a field, the page
// editor, the notebook and the whiteboard keep theirs) are in ../undo.ts.
import { CAPTURE_OPEN_EVENT } from '@/ui/capture/CaptureBar';
import type { Row } from '@saver/extension/sync/merge';
import { useEffect, useRef } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { offerUndo, rowsHold } from '../undo';
import { act } from './errors';
import { trashWithUndo } from './trash';

export interface ShortcutOptions {
  enabled: boolean;
  items: Row[];
  selectedIds: string[];
  selectAll(): void;
  clear(): void;
  move(dir: 'up' | 'down' | 'left' | 'right', extend: boolean): void;
  /** Opens the anchor, or `id` (the focused card with nothing selected). */
  open(id?: string): void;
  trash: boolean;
  /** A collection page: P pins (the feed has no Pin, WP-10.37). */
  pins?: boolean;
  /** A collection page's featured links: Delete takes them off the page, never to Trash. */
  links?: { has(id: string): boolean; remove(ids: string[]): void };
}

const ARROWS: Record<string, 'up' | 'down' | 'left' | 'right'> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

const EDITING =
  'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="menubar"]';
/** Controls that use the arrows (and Enter, Space, Delete) themselves. */
const CONTROLS = [
  '[role="radiogroup"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="tablist"]',
  '[role="tab"]',
  '[role="toolbar"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
  '[role="tree"]',
  '[data-inspector-panel]',
  '[data-board]',
].join(', ');
const INTERACTIVE = 'button, a[href], summary, [role="button"], [role="checkbox"], [role="link"]';

/**
 * Where a key was pressed, for the grid's keys: on a card, on a control inside a card, on the
 * grid itself, on the page with nothing focused, on another control, or nowhere the grid listens.
 */
export type KeyPlace = 'card' | 'in-card' | 'grid' | 'page' | 'control' | 'none';

export function keyPlace(e: KeyboardEvent): KeyPlace {
  if (e.defaultPrevented) return 'none';
  const target = e.target instanceof Element ? e.target : null;
  if (!target || target === document.body || target === document.documentElement) return 'page';
  if (target.closest(EDITING) || target.closest(CONTROLS)) return 'none';
  const card = target.closest('[data-item]');
  if (card) return target === card ? 'card' : target.closest(INTERACTIVE) ? 'in-card' : 'card';
  if (target.closest(INTERACTIVE)) return 'control';
  const grid = target.closest('[role="listbox"]');
  if (grid) return 'grid';
  return 'page';
}

export function useShortcuts(options: ShortcutOptions) {
  const { organize, notify, library } = useApp();
  const ref = useRef(options);
  ref.current = options;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const o = ref.current;
      if (!o.enabled) return;
      const place = keyPlace(e);
      if (place === 'none') return;
      if (place === 'control') {
        // Another button keeps its keys; Escape still lets go of the selection.
        if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) o.clear();
        return;
      }
      const onCard = place === 'card' || place === 'in-card' || place === 'grid';
      const mod = e.metaKey || e.ctrlKey;
      // A card that has the focus (Tab lands on one, grid_focus.ts) is what the keys act on while
      // nothing is selected.
      const focusedCard =
        place === 'card' && e.target instanceof Element
          ? e.target.closest('[data-item]')?.getAttribute('data-item')
          : null;
      const ids = o.selectedIds.length ? o.selectedIds : focusedCard ? [focusedCard] : [];
      const selected = ids
        .map((id) => library.index.byId.get(id))
        .filter((x): x is Row => Boolean(x));
      if (ARROWS[e.key]) {
        e.preventDefault();
        o.move(ARROWS[e.key], e.shiftKey);
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        o.selectAll();
        return;
      }
      if (mod || e.altKey) return;
      switch (e.key) {
        case 'Escape':
          o.clear();
          return;
        case ' ':
        case 'Enter':
          // A button inside a card (its select check) is pressed, not the card opened.
          if (ids.length && place !== 'in-card') {
            e.preventDefault();
            o.open(o.selectedIds.length ? undefined : (focusedCard ?? undefined));
          }
          return;
        case 'n':
        case 'N': {
          // The sidebar's field; with the sidebar folded, the + button's popover opens.
          const cell = document.querySelector<HTMLTextAreaElement>('[data-quick-note]');
          e.preventDefault();
          if (cell) cell.focus();
          else window.dispatchEvent(new CustomEvent(CAPTURE_OPEN_EVENT, { cancelable: true }));
          return;
        }
      }
      if (!ids.length) return;
      switch (e.key.toLowerCase()) {
        case 'f': {
          const on = !selected.every((i) => i.favorite);
          // Undo puts back only the items this changed.
          const changed = selected.filter((i) => Boolean(i.favorite) !== on).map((i) => i.id);
          void act(notify, () => organize.setFavorite(on, ids)).then(
            (ok) =>
              ok &&
              changed.length > 0 &&
              offerUndo(notify, {
                message: on ? t('organize.favorite') : t('organize.unfavorite'),
                quiet: true,
                undo: () => organize.setFavorite(!on, changed),
                redo: () => organize.setFavorite(on, changed),
                stillDone: rowsHold('items', changed, (r) => Boolean(r.favorite) === on),
                stillUndone: rowsHold('items', changed, (r) => Boolean(r.favorite) !== on),
              }),
          );
          break;
        }
        case 'e': {
          if (o.trash) return;
          const on = !selected.every((i) => i.archived);
          const changed = selected.filter((i) => Boolean(i.archived) !== on).map((i) => i.id);
          void act(notify, () => organize.setArchived(on, ids)).then(
            (ok) =>
              ok &&
              changed.length > 0 &&
              offerUndo(notify, {
                message: on
                  ? t('organize.archivedCount', { count: ids.length })
                  : t('organize.unarchivedCount', { count: ids.length }),
                undo: () => organize.setArchived(!on, changed),
                redo: () => organize.setArchived(on, changed),
                stillDone: rowsHold('items', changed, (r) => Boolean(r.archived) === on),
                stillUndone: rowsHold('items', changed, (r) => Boolean(r.archived) !== on),
              }),
          );
          break;
        }
        case 'p': {
          if (o.trash || !o.pins) return;
          const on = !selected.every((i) => i.pin_key != null);
          const changed = selected.filter((i) => (i.pin_key != null) !== on).map((i) => i.id);
          const pin = (yes: boolean, list: string[]) =>
            yes ? organize.pin(list) : organize.unpin(list);
          void act(notify, () => pin(on, ids)).then(
            (ok) =>
              ok &&
              changed.length > 0 &&
              offerUndo(notify, {
                message: on ? t('organize.pin') : t('organize.unpin'),
                quiet: true,
                undo: () => pin(!on, changed),
                redo: () => pin(on, changed),
                stillDone: rowsHold('items', changed, (r) => (r.pin_key != null) === on),
                stillUndone: rowsHold('items', changed, (r) => (r.pin_key != null) !== on),
              }),
          );
          break;
        }
        case 't':
          e.preventDefault();
          document.dispatchEvent(new CustomEvent('saver:tag-selection'));
          break;
        case 'delete':
        case 'backspace':
          if (o.trash || !onCard) return;
          e.preventDefault();
          {
            const linked = o.links ? ids.filter((id) => o.links!.has(id)) : [];
            const rest = linked.length ? ids.filter((id) => !o.links!.has(id)) : ids;
            if (linked.length) o.links!.remove(linked);
            // With Undo in the toast and on ⌘Z, as the context menu's Move to Trash (audit AU-4).
            if (rest.length) void trashWithUndo(organize, notify, rest);
          }
          o.clear();
          break;
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [organize, notify, library]);
}

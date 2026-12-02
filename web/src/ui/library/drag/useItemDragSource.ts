// A library card as a drag source (R-28): native HTML5 drag and drop, so a card can land on a
// sidebar row, a Home collection card, an All collections pile, another card (a stack), or another
// app (its web address). Dragging a selected card carries the whole selection.
import type { Row } from '@saver/extension/sync/merge';
import { useMemo, type DragEvent } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { draggedIds, itemUrls, setActiveDrag, writePayload } from './payload';

export interface ItemDragProps {
  draggable: true;
  onDragStart(e: DragEvent<HTMLElement>): void;
  onDragEnd(e: DragEvent<HTMLElement>): void;
  'data-drag-source': '';
}

/**
 * The drag image of several cards: the card under the pointer stays in the browser's ghost, with a
 * count pill drawn on a small sheet behind it. Built from the DOM (no markup string), removed on the
 * next frame: the browser copies it when the drag starts.
 */
function countImage(e: DragEvent<HTMLElement>, count: number): void {
  if (count < 2 || typeof document === 'undefined' || !e.dataTransfer?.setDragImage) return;
  const card = e.currentTarget;
  const rect = card.getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.style.width = `${Math.round(rect.width)}px`;
  ghost.style.height = `${Math.round(rect.height)}px`;
  const copy = card.cloneNode(true) as HTMLElement;
  // The copy is a picture only: nothing in it answers a query for the card.
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of [
      'id',
      'data-item',
      'data-testid',
      'data-drag-source',
      'draggable',
      'tabindex',
    ])
      el.removeAttribute(name);
  }
  copy.setAttribute('aria-hidden', 'true');
  copy.className = `${copy.className} drag-ghost-card`;
  const sheet = document.createElement('div');
  sheet.className = 'drag-ghost-sheet';
  const pill = document.createElement('span');
  pill.className = 'drag-ghost-count';
  pill.textContent = t('drag.items', { count });
  ghost.append(sheet, copy, pill);
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
  requestAnimationFrame(() => ghost.remove());
}

export function useItemDragSource(
  item: Row,
  selection: ReadonlySet<string> | readonly string[],
): ItemDragProps {
  const { library } = useApp();
  const byId = library.index.byId;
  return useMemo(
    () => ({
      draggable: true,
      'data-drag-source': '',
      onDragStart(e: DragEvent<HTMLElement>) {
        // A drag that starts on a control inside the card (a text field) is that control's.
        if (!e.dataTransfer) return;
        const ids = draggedIds(item, selection);
        writePayload(
          e.dataTransfer,
          ids,
          itemUrls(ids.map((id) => byId.get(id) ?? (id === item.id ? item : undefined))),
        );
        setActiveDrag({ ids });
        countImage(e, ids.length);
        e.currentTarget.setAttribute('data-dragging', '');
      },
      onDragEnd(e: DragEvent<HTMLElement>) {
        e.currentTarget.removeAttribute('data-dragging');
        setActiveDrag(null);
      },
    }),
    [item, selection, byId],
  );
}

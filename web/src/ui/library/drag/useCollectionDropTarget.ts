// A collection as a drop target (R-28): sidebar rows, Home collection cards and All collections
// piles spread `props`. While cards hover it shows the collection's theme (its accent ring and
// wash, CSS in styles/stacks.css) and "Add to <name>"; a drop adds only the items that are not
// members yet and says "Added 3 items to Lisbon trip" with Undo, which takes out only those.
// The library's cards reach it with the browser's drag events; a collection page's cards drag
// with dnd-kit, and reach it through the pointer-drag registry (pointerTargets.ts, 2026-11-29),
// which lights it the same way ("Move to <name>" when the page moves them in) and drops here.
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { useCollectionLook } from '@/ui/look/identity';
import { organizeMessage } from '../organize/errors';
import { offerUndo } from '@/ui/library/undo';
import { carriesItems, readPayload, setActiveDrag } from './payload';
import { registerDropTarget, type PointerDropMode } from './pointerTargets';
import '@/styles/stacks.css';

export interface DropTargetProps {
  onDragEnter(e: DragEvent<HTMLElement>): void;
  onDragOver(e: DragEvent<HTMLElement>): void;
  onDragLeave(e: DragEvent<HTMLElement>): void;
  onDrop(e: DragEvent<HTMLElement>): void;
  style: CSSProperties;
  'data-drop-target': 'collection';
  /** The target's key in the pointer-drag registry. */
  'data-drop-key': string;
  'data-drop-over'?: '';
  'data-drop-label'?: string;
  /** `card`: "Add to <name>" floats over the target (Home cards, piles); rows say it themselves. */
  'data-drop-size': 'row' | 'card';
}

export interface CollectionDropTarget {
  props: DropTargetProps;
  /** Cards of this app hover the target. */
  over: boolean;
  /** "Add to <name>" while they do ("Move to <name>" for a page's move), else null. */
  label: string | null;
}

export function useCollectionDropTarget(
  collectionId: string,
  options: {
    size?: 'row' | 'card';
    /**
     * After cards are dropped here, either way in: a native drop or a pointer drag's (a rail
     * flyout closes). Wiring it to the native `onDrop` alone missed every pointer drop (round 2).
     */
    onDropped?(): void;
  } = {},
): CollectionDropTarget {
  const size = options.size ?? 'row';
  const dropped = useRef(options.onDropped);
  dropped.current = options.onDropped;
  const { library, organize, notify } = useApp();
  const look = useCollectionLook(collectionId);
  const [native, setNative] = useState(false);
  // A page's pointer drag over the target, and what its drop would do.
  const [pointer, setPointer] = useState<PointerDropMode | null>(null);
  const over = native || pointer !== null;
  // dragenter and dragleave fire for every child the pointer crosses: count them.
  const depth = useRef(0);
  const key = useId();
  const name = (library.index.collectionById.get(collectionId)?.name as string | undefined) ?? '';
  const accent = look?.accent ?? null;

  const drop = useCallback(
    async (ids: string[]) => {
      const fresh = [...new Set(ids)].filter(
        (id) => library.index.byId.has(id) && !library.index.memberships.get(id)?.has(collectionId),
      );
      if (!fresh.length) {
        notify(t('drag.already', { name }));
        return;
      }
      try {
        await organize.setMembership(true, fresh, collectionId);
      } catch (error) {
        notify(organizeMessage(error), 'error');
        return;
      }
      // Undo, in the toast and on ⌘Z (the library's undo stack, audit AU-4).
      offerUndo(notify, {
        message: t('drag.added', { count: fresh.length, name }),
        key: `drop:${collectionId}`,
        label: t('drag.undo'),
        undone: t('drag.undone', { count: fresh.length, name }),
        undo: () => organize.setMembership(false, fresh, collectionId),
        redo: () => organize.setMembership(true, fresh, collectionId),
      });
    },
    [collectionId, library.index, name, notify, organize],
  );

  const live = useRef(drop);
  live.current = drop;
  useEffect(
    () =>
      registerDropTarget(key, {
        collectionId,
        hover: setPointer,
        drop: (ids) => {
          void live.current(ids);
          dropped.current?.();
        },
        landed: () => dropped.current?.(),
      }),
    [key, collectionId],
  );

  const label = over ? t(pointer === 'move' ? 'page.sub.moveInto' : 'drag.addTo', { name }) : null;

  const props = useMemo((): DropTargetProps => {
    const style = (accent ? { '--drop-accent': accent } : {}) as CSSProperties;
    return {
      style,
      'data-drop-target': 'collection',
      'data-drop-key': key,
      'data-drop-size': size,
      ...(label ? { 'data-drop-over': '' as const, 'data-drop-label': label } : {}),
      onDragEnter(e) {
        if (!carriesItems(e.dataTransfer)) return;
        e.preventDefault();
        depth.current += 1;
        setNative(true);
      },
      onDragOver(e) {
        if (!carriesItems(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!native) setNative(true);
      },
      onDragLeave(e) {
        if (!carriesItems(e.dataTransfer)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setNative(false);
      },
      onDrop(e) {
        const ids = readPayload(e.dataTransfer);
        depth.current = 0;
        setNative(false);
        if (!ids) return;
        e.preventDefault();
        e.stopPropagation();
        setActiveDrag(null);
        void drop(ids);
        dropped.current?.();
      },
    };
  }, [accent, drop, key, label, native, size]);

  return { props, over, label };
}

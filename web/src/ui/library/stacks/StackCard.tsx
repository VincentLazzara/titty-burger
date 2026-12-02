// A stack's tile (WP-10.24, 07 §4.6): the top member's face on two prints set at −4° and 3°, a
// mono count pill at its foot, the name (or "Stack of 5") under it. Hover and keyboard focus fan the
// prints 2° further. A plain click, Return or Space opens the stack's sheet (`?stack=`); ⌘/Ctrl or
// Shift with a click selects every member. Cards dragged onto it and held join the stack, and the
// tile drags all its members onto a collection. Its height is known before images load.
import type { Row } from '@saver/extension/sync/merge';
import { memo, useCallback, useMemo, type KeyboardEvent, type MouseEvent } from 'react';
import { stackName } from '@/core/stacks';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Card, CatalogFace, cardKind, type CardDragProps } from '../Card';
import { useItemDragSource } from '../drag/useItemDragSource';
import { useStackDropTarget } from '../drag/useStackDropTarget';
import { excerpt } from '../format';
import { AssetImage, cardAsset } from '../media';
import { routeTo } from './navigate';
import '@/styles/stacks.css';

/** What takes Return and Space itself inside a tile. */
const CONTROL = 'button, a[href], input, textarea, select, [role="menuitem"]';

/** Room above the top face for the prints that peek out, and the name line under the pile. */
export const STACK_CARD = { room: 8, name: 28 } as const;

/** The tile's height for a top face of `topHeight` (the member's card height at the tile's width). */
export function stackCardHeight(topHeight: number, options: { names?: boolean } = {}): number {
  return STACK_CARD.room + topHeight + (options.names === false ? 0 : STACK_CARD.name);
}

/** The top face's height inside a tile of `height`. */
export function stackFaceHeight(height: number, options: { names?: boolean } = {}): number {
  return Math.max(0, height - STACK_CARD.room - (options.names === false ? 0 : STACK_CARD.name));
}

/** The label of a stack: its name, a post's handle, else "Stack of N". */
export function stackLabel(stack: Row, count: number): string {
  return stackName(stack) ?? t('stack.of', { count });
}

/** A member as a print behind the top face: its picture, a catalog face, or its opening words. */
function Print({ item, assets }: { item: Row; assets: Map<string, Row[]> }) {
  if (cardKind(item) === 'listing')
    return (
      <div className="catalog-plate absolute inset-0">
        <CatalogFace item={item} compact />
      </div>
    );
  const asset = cardKind(item) === 'paper' ? null : cardAsset(item, assets.get(item.id));
  if (asset) return <AssetImage asset={asset} alt="" className="size-full" />;
  return (
    <div className="flex size-full items-start p-3">
      <span className="font-display line-clamp-3 text-[12px] leading-snug text-muted">
        {excerpt(item.body_md ?? item.title, 90)}
      </span>
    </div>
  );
}

const modified = (e: MouseEvent | KeyboardEvent) => e.metaKey || e.ctrlKey || e.shiftKey;

export interface StackCardProps {
  stack: Row;
  /** The members in view, the top one first (core/stacks.ts collapseStacks). */
  members: Row[];
  width: number;
  /** The whole tile: stackCardHeight(top face height). */
  height: number;
  selection: ReadonlySet<string>;
  onPointer(e: MouseEvent, item: Row): void;
  onActivate?(e: MouseEvent, item: Row): void;
  /** Opens the sheet; by default the route's `?stack=`. */
  onOpenStack?(stackId: string): void;
  /** The name line under the pile (Display "Show names"; on by default). */
  names?: boolean;
}

export const StackCard = memo(function StackCard({
  stack,
  members,
  width,
  height,
  selection,
  onPointer,
  onActivate,
  onOpenStack,
  names = true,
}: StackCardProps) {
  const { library } = useApp();
  const top = members[0];
  const count = members.length;
  const label = stackLabel(stack, count);
  const faceHeight = stackFaceHeight(height, { names });
  const selected = members.every((m) => selection.has(m.id));
  const memberIds = useMemo(() => members.map((m) => m.id), [members]);
  const drag = useItemDragSource(top, selected ? selection : memberIds);
  const drop = useStackDropTarget(top);
  // The top face is the tile's handle: it drags every member and takes cards to add.
  const dragProps = useMemo(
    () => ({ ...drag, ...drop.props }) as unknown as CardDragProps,
    [drag, drop.props],
  );

  const open = useCallback(() => {
    if (onOpenStack) onOpenStack(stack.id);
    else routeTo({ stack: stack.id, item: null });
  }, [onOpenStack, stack.id]);

  // A modified press or click acts on every member, so the selection takes the whole stack: ⌘ or
  // Ctrl toggles the members not yet selected on (or, when all are, every member off). The
  // library's handler builds each call on the one before (pointer_press.ts).
  const pointer = useCallback(
    (e: MouseEvent, item: Row) => {
      if (e.button !== 0 || !modified(e)) return onPointer(e, item);
      const toggle = (e.metaKey || e.ctrlKey) && !e.shiftKey;
      const all = members.every((m) => selection.has(m.id));
      for (const m of members) if (!toggle || all || !selection.has(m.id)) onPointer(e, m);
    },
    [members, onPointer, selection],
  );
  const activate = useCallback(
    (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (modified(e) || e.altKey) {
        if (onActivate) for (const m of members) onActivate(e, m);
        return;
      }
      open();
    },
    [members, onActivate, open],
  );
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.key === 'Enter' || e.key === ' ') && !modified(e) && !e.altKey) {
      // A key on a control in the tile (its card's hover bar) is that control's: before, Return on
      // Favorite opened the stack and the button never pressed (round 2 review).
      const control = (e.target as Element).closest?.(CONTROL);
      if (control && e.currentTarget.contains(control)) return;
      e.preventDefault();
      e.stopPropagation();
      open();
    }
  };
  const prints = members.slice(1, 3);

  return (
    <div
      className="stack-card"
      data-stack={stack.id}
      data-count={count}
      role="group"
      aria-roledescription={t('stack.of', { count })}
      aria-label={t('stack.open', { name: label })}
      style={{ width, height }}
      onKeyDown={onKeyDown}
    >
      <div
        className="stack-pile"
        style={{ height: faceHeight + STACK_CARD.room, paddingTop: STACK_CARD.room }}
      >
        <div className="relative" style={{ height: faceHeight }}>
          {[...prints].reverse().map((m) => (
            <div
              key={m.id}
              className="stack-print"
              data-print={prints.length === 1 ? 0 : prints.indexOf(m)}
              aria-hidden
            >
              <Print item={m} assets={library.assets} />
            </div>
          ))}
          {prints.length === 1 && <div className="stack-print" data-print={1} aria-hidden />}
          <div className="stack-top" style={{ height: faceHeight }}>
            <Card
              item={top}
              width={width}
              height={faceHeight}
              selected={selected}
              onPointer={pointer}
              onOpen={open}
              onActivate={activate}
              dragProps={dragProps}
            />
          </div>
          <span className="stack-count" aria-hidden>
            {count}
          </span>
        </div>
      </div>
      {names && (
        <div className="stack-name">
          <span>{label}</span>
          {stackName(stack) && <span>{t('stack.count', { count })}</span>}
        </div>
      )}
    </div>
  );
});

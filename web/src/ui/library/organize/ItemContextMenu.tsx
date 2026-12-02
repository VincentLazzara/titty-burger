// The grid's context menu: the same actions as the batch bar, for the card under the pointer
// and the rest of the selection. A collection page adds its own items first ("Move to row"), and
// opens it on its cards only (`only`): a right-click or a long press on the page's own text is
// the browser's (select, paste, spelling), even while cards are selected. Every item has its icon
// in one column and, where a key does the same in the grid, its key at the right (audit #15):
// Open ↵, Favorite F, Pin P, Tag T, Move to Trash ⌫. Two or more items make a stack; stacked items
// leave theirs (WP-10.24, R-26). Pin shows on a collection page only (WP-10.37, pins.ts). Every
// action outside the Trash is one step of the library's undo, as F, E and P are (undoable.ts,
// stack_undo.ts; round 2 review): ⌘Z after it undoes it, never an older step.
import { useState, type ReactNode } from 'react';
import {
  Archive,
  BookCheck,
  BookOpen,
  ChevronRight,
  FolderPlus,
  Heart,
  Layers,
  Pin,
  RotateCcw,
  SquareArrowOutUpRight,
  Tag,
  Trash2,
  Ungroup,
  XCircle,
} from 'lucide-react';
import { isRead, isReadingItem } from '@/core/reading';
import { StackError } from '@/core/stacks';
import { useStacker } from '@/data/stacks';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import {
  ContextMenu,
  ItemBody,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/ui/kit/menu';
import { ContextMenu as C } from 'radix-ui';
import { stackLabel } from '../stacks/StackCard';
import { offerStackMade, takeOutOfStacks } from '../stacks/stack_undo';
import { useUi } from '../ui-state';
import { act, organizeMessage } from './errors';
import { usePins } from './pins';
import { markRead } from './read';
import { trashWithUndo } from './trash';
import { collectWithUndo, flagWithUndo } from './undoable';
import { treeIndent } from '../tree_indent';

export function ItemContextMenu({
  selectedIds,
  trash,
  extra,
  only,
  children,
}: {
  selectedIds: string[];
  trash: boolean;
  /** Items of the view the menu is in, shown after "Open". */
  extra?: ReactNode;
  /** What opens the menu (a selector), when not all of `children` does. */
  only?: string;
  children: ReactNode;
}) {
  const { account, organize, notify, library } = useApp();
  const stacker = useStacker(account);
  const ui = useUi();
  const pins = usePins();
  const ids = selectedIds;
  const count = ids.length;
  // The shown stacks the items are in: "Remove from <name>" names the one when there is one.
  const stacks = new Map<string, number>();
  for (const id of ids) {
    const item = library.index.byId?.get(id);
    const stack = item ? library.stacks?.stackOf(item) : null;
    if (stack) stacks.set(stack.id, library.stacks.members(stack.id).length);
  }
  const [onlyStack] = stacks.size === 1 ? [...stacks.keys()] : [];
  const stackWord = onlyStack
    ? stackLabel(library.stacks.get(onlyStack)!, stacks.get(onlyStack)!)
    : null;
  const createStack = async () => {
    try {
      // Undo, in the toast and on ⌘Z (the library's undo stack, audit AU-4).
      offerStackMade(notify, stacker, await stacker.create(ids), ids);
    } catch (error) {
      if (!(error instanceof StackError)) notify(organizeMessage(error), 'error');
    }
  };
  const rowOf = (id: string) => library.index.byId?.get(id);
  // The reading items of the selection (WP-10.55): Mark as read while any is unread, else unread.
  const readingItems = ids
    .map((id) => library.index.byId?.get(id))
    .filter((i): i is NonNullable<typeof i> => Boolean(i && isReadingItem(i, library.index)));
  const anyUnread = readingItems.some((i) => !isRead(i));
  const stacked = ids.filter((id) => {
    const item = library.index.byId?.get(id);
    return Boolean(item && library.stacks?.stackOf(item));
  });
  // A press elsewhere than on `only` turns the trigger off until it ends: Radix starts a touch's
  // long press on pointerdown, and turning it off (the render that follows) clears that timer.
  const [away, setAway] = useState(false);
  const back = () => setAway(false);
  const limits = only
    ? {
        onPointerDownCapture: (e: React.PointerEvent) => {
          const target = e.target instanceof Element ? e.target : null;
          setAway(!target?.closest(only));
        },
        // A right button's press lasts until the next press: Windows sends contextmenu after
        // pointerup, and it must still find the trigger off.
        onPointerUpCapture: (e: React.PointerEvent) => {
          if (e.button !== 2) back();
        },
        onPointerCancelCapture: back,
        // The keyboard's menu key opens it on the focused card.
        onKeyDownCapture: back,
      }
    : {};
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={!count || away} {...limits}>
        {children}
      </ContextMenuTrigger>
      {count > 0 && (
        <ContextMenuContent>
          {count === 1 && (
            <ContextMenuItem
              onSelect={() => ui.openItem(ids[0])}
              icon={<SquareArrowOutUpRight />}
              shortcut="↵"
            >
              {t('menu.open')}
            </ContextMenuItem>
          )}
          {extra}
          {trash ? (
            <>
              <ContextMenuItem
                onSelect={() =>
                  void act(
                    notify,
                    () => organize.restoreFromTrash(ids),
                    t('organize.restored', { count }),
                  )
                }
                icon={<RotateCcw />}
              >
                {t('organize.restore')}
              </ContextMenuItem>
              <ContextMenuItem
                danger
                onSelect={async () => {
                  if (
                    await ui.confirm({
                      title: t('organize.purgeTitle', { count }),
                      body: t('organize.purgeBody'),
                      action: t('organize.purge'),
                      danger: true,
                    })
                  ) {
                    await act(notify, () => organize.purge(ids), t('organize.purged', { count }));
                  }
                }}
                icon={<XCircle />}
              >
                {t('organize.purge')}
              </ContextMenuItem>
            </>
          ) : (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                onSelect={() => void flagWithUndo(organize, notify, 'favorite', true, ids, rowOf)}
                icon={<Heart />}
                shortcut="F"
              >
                {t('organize.favorite')}
              </ContextMenuItem>
              {pins && (
                <ContextMenuItem
                  onSelect={() => void flagWithUndo(organize, notify, 'pinned', true, ids, rowOf)}
                  icon={<Pin />}
                  shortcut="P"
                >
                  {t('organize.pin')}
                </ContextMenuItem>
              )}
              <ContextMenuItem
                onSelect={() => document.dispatchEvent(new CustomEvent('saver:tag-selection'))}
                icon={<Tag />}
                shortcut="T"
              >
                {t('menu.tag')}
              </ContextMenuItem>
              {library.index.collections.length > 0 && (
                <C.Sub>
                  <C.SubTrigger className="relative flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-ink/6 data-[state=open]:bg-ink/6 [&_svg]:size-4 [&_svg]:text-muted">
                    <ItemBody icon={<FolderPlus />}>
                      <span className="min-w-0 flex-1 truncate">{t('collections.add')}</span>
                    </ItemBody>
                    <ChevronRight className="-mr-1" aria-hidden />
                  </C.SubTrigger>
                  <C.Portal>
                    <C.SubContent className="pop-in z-[60] max-h-[320px] min-w-[196px] overflow-y-auto rounded-xl border border-line/70 bg-surface p-1.5 text-[13px] text-ink shadow-(--panel-shadow)">
                      {library.index.collections.map((c) => (
                        <ContextMenuItem
                          key={c.id}
                          style={treeIndent(library.index, c.id)}
                          onSelect={() =>
                            void collectWithUndo(
                              organize,
                              notify,
                              library.index,
                              ids,
                              c.id,
                              t('collections.addedCount', { count, name: c.name as string }),
                            )
                          }
                        >
                          {c.name as string}
                        </ContextMenuItem>
                      ))}
                    </C.SubContent>
                  </C.Portal>
                </C.Sub>
              )}
              {count >= 2 && (
                <ContextMenuItem onSelect={() => void createStack()} icon={<Layers />}>
                  {t('menu.createStack')}
                </ContextMenuItem>
              )}
              {stacked.length > 0 && (
                <ContextMenuItem
                  onSelect={() =>
                    void takeOutOfStacks(
                      notify,
                      stacker,
                      stacked,
                      (id) => rowOf(id)?.stack_id as string | undefined,
                      t('stack.removed', {
                        count: stacked.length,
                        name: stackWord ?? t('stack.of', { count: stacked.length }),
                      }),
                    )
                  }
                  icon={<Ungroup />}
                >
                  {stackWord
                    ? t('menu.removeFromStack', { name: stackWord })
                    : t('batch.removeFromStack')}
                </ContextMenuItem>
              )}
              {readingItems.length > 0 && (
                <ContextMenuItem
                  onSelect={() => void markRead(organize, notify, readingItems, anyUnread)}
                  icon={anyUnread ? <BookCheck /> : <BookOpen />}
                  data-read-toggle=""
                >
                  {anyUnread ? t('reading.markRead') : t('reading.markUnread')}
                </ContextMenuItem>
              )}
              <ContextMenuItem
                // With Undo in its toast and on ⌘Z, as E (round 2 review).
                onSelect={() => void flagWithUndo(organize, notify, 'archived', true, ids, rowOf)}
                icon={<Archive />}
              >
                {t('organize.archive')}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                danger
                onSelect={() => void trashWithUndo(organize, notify, ids)}
                icon={<Trash2 />}
                shortcut="⌫"
              >
                {t('organize.trash')}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

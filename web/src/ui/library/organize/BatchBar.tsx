// Batch edits for a selection (LIB-08, "n of m"): favorite, pin, tag, collect, stack (two or
// more, WP-10.24), take out of their stacks, archive, Trash; in Trash, Restore and Delete now. One
// engine transaction per action. Each action outside the Trash is one step of the library's undo,
// as F, E and P are (undoable.ts, stack_undo.ts, trash.ts; round 2 review): ⌘Z after it undoes it,
// never an older step.
//
// The bar is the library's app dock (ui/kit/dock; the user, 2026-11-13: "bar selected cards is
// good idea"): the count, then one tile per action, named by the action and explained by the app's
// Tip, Trash and Delete now as a red icon on a neutral tile, and Clear past a rule at the end. It
// stays a toolbar with one Tab stop, so the grid's keys (F, E, T, Delete...) leave its buttons
// alone; the keys themselves live in shortcuts.ts. Its name carries the count ("Selection, 3 of 6
// items"). Add to collection is a menu anchored to its tile. It centres over the pane beside the
// sidebar from md up. On a phone the count takes a line of its own above the tiles and the less
// common actions (pin, stacks, archive) go into "More actions", so one row holds the rest (design
// review, 2026-11-13). It keeps its height in --batch-dock-h, so the toasts rise above it
// (layout.css), and the Display pill behind it steps aside while it is up.
import {
  Archive,
  Ellipsis,
  FolderPlus,
  Heart,
  Layers,
  Pin,
  RotateCcw,
  Tag,
  Trash2,
  Ungroup,
  X,
  XCircle,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useState, type CSSProperties } from 'react';
import { StackError } from '@/core/stacks';
import { useStacker } from '@/data/stacks';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { AppDock, AppDockCount, AppDockItem, DockSeparator } from '@/ui/kit/dock';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/ui/kit/menu';
import { useNarrow } from '@/ui/page/style/useNarrow';
import { offerStackMade, takeOutOfStacks } from '../stacks/stack_undo';
import { useUi } from '../ui-state';
import { act, organizeMessage } from './errors';
import { usePins } from './pins';
import { NameDialog } from './NameDialog';
import { trashWithUndo } from './trash';
import { collectWithUndo, flagWithUndo, tagWithUndo } from './undoable';
import { treeIndent } from '../tree_indent';

export function BatchBar({
  ids,
  total,
  trash,
  sidebar = 0,
  onDone,
}: {
  ids: string[];
  total: number;
  trash: boolean;
  /** The sidebar's width beside the pane (md and up), so the bar centres over the pane. */
  sidebar?: number;
  onDone(): void;
}) {
  const { account, organize, notify, library } = useApp();
  const stacker = useStacker(account);
  const ui = useUi();
  const pins = usePins();
  const still = useReducedMotion();
  const narrow = useNarrow();
  const stacked = ids.filter((id) => {
    const item = library.index.byId?.get(id);
    return Boolean(item && library.stacks?.stackOf(item));
  });
  const createStack = async () => {
    try {
      // Undo in the toast and on ⌘Z, one step; undone, the toast says so (round 2).
      offerStackMade(notify, stacker, await stacker.create(ids), ids);
      onDone();
    } catch (error) {
      if (!(error instanceof StackError)) notify(organizeMessage(error), 'error');
    }
  };
  const [tagging, setTagging] = useState(false);
  const count = ids.length;
  const rowOf = (id: string) => library.index.byId?.get(id);
  const flag = (name: 'favorite' | 'pinned') =>
    void flagWithUndo(organize, notify, name, true, ids, rowOf);
  const removeFromStacks = () =>
    void takeOutOfStacks(
      notify,
      stacker,
      stacked,
      (id) => rowOf(id)?.stack_id as string | undefined,
      t('stack.unstacked', { count: stacked.length }),
    );
  const archive = () =>
    void flagWithUndo(organize, notify, 'archived', true, ids, rowOf).then(onDone);
  useEffect(() => {
    const on = () => setTagging(true);
    document.addEventListener('saver:tag-selection', on);
    return () => document.removeEventListener('saver:tag-selection', on);
  }, []);

  return (
    <motion.div
      initial={still ? { opacity: 0 } : { y: 24, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      style={{ '--bb-left': `${sidebar}px` } as CSSProperties}
      className="batch-bar pop-in fixed inset-x-0 bottom-6 z-30 mx-auto flex w-fit max-w-[calc(100vw-24px)] justify-center md:left-(--bb-left) md:max-w-[calc(100vw-var(--bb-left)-24px)]"
      data-state="open"
    >
      <AppDock
        role="toolbar"
        label={t('batch.labelCount', { n: count, count: total })}
        heightVar="--batch-dock-h"
      >
        <AppDockCount>{t('batch.selected', { n: count, total })}</AppDockCount>
        {trash ? (
          <>
            <AppDockItem
              icon={RotateCcw}
              label={t('organize.restore')}
              onClick={() =>
                void act(
                  notify,
                  () => organize.restoreFromTrash(ids),
                  t('organize.restored', { count }),
                ).then(onDone)
              }
            />
            <AppDockItem
              icon={XCircle}
              tone="danger"
              label={t('organize.purge')}
              onClick={async () => {
                if (
                  await ui.confirm({
                    title: t('organize.purgeTitle', { count }),
                    body: t('organize.purgeBody'),
                    action: t('organize.purge'),
                    danger: true,
                  })
                ) {
                  await act(notify, () => organize.purge(ids), t('organize.purged', { count }));
                  onDone();
                }
              }}
            />
          </>
        ) : (
          <>
            <AppDockItem
              icon={Heart}
              label={t('organize.favorite')}
              onClick={() => flag('favorite')}
            />
            <AppDockItem icon={Tag} label={t('batch.tag')} onClick={() => setTagging(true)} />
            <Menu>
              <MenuTrigger asChild>
                <AppDockItem
                  icon={FolderPlus}
                  label={t('collections.add')}
                  disabled={!library.index.collections.length}
                />
              </MenuTrigger>
              <MenuContent side="top" className="max-h-[320px] overflow-y-auto">
                {library.index.collections.map((c) => (
                  <MenuItem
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
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
            {narrow ? (
              <Menu>
                <MenuTrigger asChild>
                  <AppDockItem icon={Ellipsis} label={t('batch.more')} data-batch-more="" />
                </MenuTrigger>
                <MenuContent side="top">
                  {pins && (
                    <MenuItem icon={<Pin />} onSelect={() => flag('pinned')}>
                      {t('organize.pin')}
                    </MenuItem>
                  )}
                  {count >= 2 && (
                    <MenuItem icon={<Layers />} onSelect={() => void createStack()}>
                      {t('batch.createStack')}
                    </MenuItem>
                  )}
                  {stacked.length > 0 && (
                    <MenuItem icon={<Ungroup />} onSelect={removeFromStacks}>
                      {t('batch.removeFromStack')}
                    </MenuItem>
                  )}
                  <MenuItem icon={<Archive />} onSelect={archive}>
                    {t('organize.archive')}
                  </MenuItem>
                </MenuContent>
              </Menu>
            ) : (
              <>
                {pins && (
                  <AppDockItem
                    icon={Pin}
                    label={t('organize.pin')}
                    onClick={() => flag('pinned')}
                  />
                )}
                {count >= 2 && (
                  <AppDockItem
                    icon={Layers}
                    label={t('batch.createStack')}
                    onClick={() => void createStack()}
                  />
                )}
                {stacked.length > 0 && (
                  <AppDockItem
                    icon={Ungroup}
                    label={t('batch.removeFromStack')}
                    onClick={removeFromStacks}
                  />
                )}
                <AppDockItem icon={Archive} label={t('organize.archive')} onClick={archive} />
              </>
            )}
            <AppDockItem
              icon={Trash2}
              tone="danger"
              label={t('organize.trash')}
              // With Undo in its toast and on ⌘Z, as the grid's menu and Delete (trash.ts).
              onClick={() => void trashWithUndo(organize, notify, ids).then(onDone)}
            />
          </>
        )}
        <DockSeparator className="self-center" />
        <AppDockItem icon={X} label={t('batch.clear')} onClick={onDone} />
      </AppDock>
      <NameDialog
        open={tagging}
        onOpenChange={setTagging}
        title={t('batch.tagTitle', { count })}
        action={t('batch.tagAction')}
        onSubmit={(tag) =>
          tagWithUndo(organize, notify, library.index, ids, tag, t('batch.tagged', { count, tag }))
        }
      />
    </motion.div>
  );
}

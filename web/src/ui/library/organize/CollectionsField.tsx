// The collections one item is in (LIB-02), as chips in the details column's one row (ItemChips):
// each links to its collection, with remove; the dashed "+ Collection" chip opens the menu of the
// collections it can join. That menu is shared with the action row's More, so both add the same
// way. An item in no collection simply shows no collection chip. Adding and removing go on the
// library's undo stack (round 2 review): ⌘Z after them undoes them, never an older step.
import type { Row } from '@saver/extension/sync/merge';
import type { Organizer } from '@/core/organize';
import type { LibraryIndex } from '@/core/scope';
import { Folder, Plus, X } from 'lucide-react';
import { inkFor } from '@/lib/hue';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/ui/kit/menu';
import { memberHolds, offerUndo, type Notify } from '../undo';
import { act } from './errors';
import { ADD_CHIP } from './TagsField';
import { treeIndent } from '../tree_indent';

/**
 * Puts the item in `collection` (or, `member` false, takes it out) with Undo in the toast and on
 * ⌘Z. Each runs only while the item is where the other left it. A featured link the item was on
 * the page does not come back with an undone remove.
 */
function setCollection(
  organize: Pick<Organizer, 'updateCollections'>,
  notify: Notify,
  itemId: string,
  collection: Row,
  member: boolean,
) {
  const name = collection.name as string;
  const write = (on: boolean) =>
    organize.updateCollections(itemId, on ? [collection.id] : [], on ? [] : [collection.id]);
  void act(notify, () => write(member)).then(
    (ok) =>
      ok &&
      offerUndo(notify, {
        message: member ? t('collections.added', { name }) : t('card.removedFrom', { name }),
        key: `collect:${collection.id}`,
        undo: () => write(!member),
        redo: () => write(member),
        stillDone: memberHolds([itemId], collection.id, member),
        stillUndone: memberHolds([itemId], collection.id, !member),
      }),
  );
}

/** The collections the item is in, as chips, in the sidebar's order. */
export function CollectionChips({ item }: { item: Row }) {
  const { library, organize, notify, prefs } = useApp();
  const { index } = library;
  const member = index.memberships.get(item.id) ?? new Set<string>();
  const readOnly = item.deleted_at != null;
  return index.collections
    .filter((c) => member.has(c.id))
    .map((c) => (
      <span
        key={c.id}
        data-chip="collection"
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface pr-1 pl-2.5 text-[12.5px]"
      >
        <span
          aria-hidden
          className="size-2.5 rounded-full border-2"
          style={{ borderColor: prefs?.collections?.[c.id]?.accent ?? inkFor(c.name as string) }}
        />
        <a href={`#/c/${encodeURIComponent(c.id)}`} className="hover:underline">
          {c.name as string}
        </a>
        {!readOnly && (
          <button
            type="button"
            onClick={() => setCollection(organize, notify, item.id, c, false)}
            aria-label={t('collections.remove', { name: c.name as string })}
            className="grid size-5 place-items-center rounded-full text-muted hover:bg-ink/8 hover:text-ink"
          >
            <X className="size-3" />
          </button>
        )}
      </span>
    ));
}

/** "+ Collection": a dashed chip opening the menu of the collections the item can join. */
export function CollectionAdder({ item }: { item: Row }) {
  const { library } = useApp();
  if (item.deleted_at != null || library.index.collections.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          className={ADD_CHIP}
          aria-label={t('chips.addCollectionLabel')}
          data-add-chip="collection"
          disabled={addableCollections(library.index, item.id).length === 0}
        >
          <Plus aria-hidden strokeWidth={2} />
          {t('chips.addCollection')}
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="max-h-[320px] overflow-y-auto">
        <AddToCollectionItems item={item} />
      </MenuContent>
    </Menu>
  );
}

/** The collections an item is not in yet, in the sidebar's order. */
export function addableCollections(index: LibraryIndex, itemId: string): Row[] {
  const member = index.memberships.get(itemId) ?? new Set<string>();
  return index.collections.filter((c) => !member.has(c.id));
}

/** One menu item per collection the item can join; choosing one adds it there. */
export function AddToCollectionItems({ item }: { item: Row }) {
  const { library, organize, notify } = useApp();
  return addableCollections(library.index, item.id).map((c) => (
    <MenuItem
      key={c.id}
      style={treeIndent(library.index, c.id)}
      onSelect={() => setCollection(organize, notify, item.id, c, true)}
    >
      <Folder />
      {c.name as string}
    </MenuItem>
  ));
}

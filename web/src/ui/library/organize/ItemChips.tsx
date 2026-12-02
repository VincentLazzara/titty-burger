// The details column's one row of chips under the note (Direction A): the item's tags, then its
// collections, then the dashed "+ Tag" and "+ Collection" chips that open their editors, and the
// note pass's suggestion as an accent chip, "Add to {name}?". No headings: the chips say what
// they are. An item in Trash shows what it has, read-only, and nothing when it has none.
import type { Row } from '@saver/extension/sync/merge';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { cn } from '@/lib/cn';
import { CollectionAdder, CollectionChips } from './CollectionsField';
import { SuggestedCollection } from './NotePass';
import { TagAdder, TagChips } from './TagsField';

export function ItemChips({ item, className }: { item: Row; className?: string }) {
  const { library } = useApp();
  const readOnly = item.deleted_at != null;
  const tags = library.index.labels(item.id).length;
  const member = library.index.memberships.get(item.id)?.size ?? 0;
  if (readOnly && !tags && !member) return null;
  return (
    <div
      role="group"
      aria-label={t('chips.label')}
      className={cn('flex flex-wrap items-center gap-2', className)}
      data-item-chips=""
    >
      <TagChips item={item} />
      <CollectionChips item={item} />
      <TagAdder item={item} />
      <CollectionAdder item={item} />
      {library.ai?.collection_suggest && <SuggestedCollection item={item} />}
    </div>
  );
}

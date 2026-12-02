// A collection's cover (WP-10.7): the card image of the item chosen in its style, while that item
// is still live and in the collection or one of its subcollections.
import type { Row } from '@saver/extension/sync/merge';
import type { LibraryIndex } from '@/core/scope';
import { cardAsset } from './media';

export function collectionCover(
  index: LibraryIndex,
  assets: Map<string, Row[]>,
  collectionId: string,
  itemId: string | null | undefined,
): Row | null {
  const item = itemId ? index.byId.get(itemId) : undefined;
  if (!item || item.deleted_at != null || item.purged_at != null) return null;
  // A smart space's matches count (WP-10.55), as its page shows them.
  return index.inCollection(item.id, collectionId) ? cardAsset(item, assets.get(item.id)) : null;
}

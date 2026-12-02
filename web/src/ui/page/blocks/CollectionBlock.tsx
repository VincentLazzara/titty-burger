// A child collection's card on its parent's page (ADR-0018 §4): the Home strip's collection card,
// which opens the child's page. A block whose collection is missing, deleted or no longer below
// the page draws nothing; it stays stored and shows again when the collection comes back.
import { useMemo } from 'react';
import { useApp } from '@/ui/app/context';
import { CollectionCard } from '@/ui/home/CollectionStrip';
import { collectionMembers } from '@/ui/library/counts';
import { parentName } from '@/ui/library/tree_indent';
import { usePage } from '../context';
import type { BlockProps } from './registry';

export const COLLECTION_CARD_SIZES = ['s', 'm', 'l'] as const;
export type CollectionCardSize = (typeof COLLECTION_CARD_SIZES)[number];

export function cardTarget(props: Record<string, unknown>): string | null {
  return typeof props.collection_id === 'string' ? props.collection_id : null;
}

export function cardSize(props: Record<string, unknown>): CollectionCardSize {
  return (COLLECTION_CARD_SIZES as readonly unknown[]).includes(props.size)
    ? (props.size as CollectionCardSize)
    : 'm';
}

export function CollectionBlock({ block }: BlockProps) {
  const { collectionId } = usePage();
  const { library, calendar } = useApp();
  const { index } = library;
  const target = cardTarget(block.props);
  const members = useMemo(() => collectionMembers(index, calendar), [index, calendar]);
  const collection = target ? index.collectionById.get(target) : undefined;
  if (!target || !collection || !index.hierarchy.isAncestor(collectionId, target)) return null;
  const parent =
    index.hierarchy.parentOf(target) === collectionId ? null : parentName(index, target);
  return (
    <div
      className="page-collection-block"
      data-block-kind="collection"
      data-size={cardSize(block.props)}
    >
      <CollectionCard collection={collection} items={members.get(target) ?? []} parent={parent} />
    </div>
  );
}

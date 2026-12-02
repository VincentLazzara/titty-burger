// A collection's drop target in the shell (R-28): sidebar rows, rail dots, Home cards and All
// collections piles take dragged cards through WP-10.24's `useCollectionDropTarget` (C13).
import {
  useCollectionDropTarget,
  type DropTargetProps,
} from '@/ui/library/drag/useCollectionDropTarget';

export type DropProps = DropTargetProps;

export function useCollectionDrop(collectionId: string): { props: DropProps; over: boolean } {
  const { props, over } = useCollectionDropTarget(collectionId);
  return { props, over };
}

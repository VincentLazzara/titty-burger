// writeCollectionProps (data/collection_props.ts) from a component: the signed-in tab's account,
// its prefs for the first write's seed, and the toast line when the write fails.
import { useCallback } from 'react';
import type { PagePatch } from '@/core/page/style';
import { writeCollectionProps } from '@/data/collection_props';
import { useApp } from '@/ui/app/context';
import { act } from '@/ui/library/organize/errors';

/** Writes block_props keys on a collection's page block; resolves whether it was written. */
export function useWriteCollectionProps(): (
  collectionId: string,
  patch: PagePatch,
) => Promise<boolean> {
  const { account, prefs, notify } = useApp();
  return useCallback(
    (collectionId, patch) =>
      act(notify, () => writeCollectionProps({ account, prefs }, collectionId, patch)),
    [account, prefs, notify],
  );
}

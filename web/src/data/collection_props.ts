// Writes a collection's page style keys from outside its page (the sidebar's icon picker, the
// rail, Home): the same write the page editor makes, through a PageEditor of its own, so the page
// block is created the editor's way when this browser has none (create-only collection_id and
// kind 'page', seeded from the browser's old local style with the seed keys at version 0, so the
// look does not change and any style chosen elsewhere wins), each value passes `styleValue`, and
// the 64 KiB props limit holds. Not on the page's undo stack. Throws on a failed write; callers
// report it (ui/look/useWriteCollectionProps does, in the toast line).
import type { Account } from '@saver/extension/sync/engine';
import { PageEditor } from '@/core/page/editor';
import type { PagePatch } from '@/core/page/style';
import type { Prefs } from '@/prefs/prefs';
import { pageSeed } from '@/ui/settings/CollectionStyle';

/** What the write needs of the signed-in tab (AppState from useApp() fits). */
export interface CollectionPropsApp {
  account: Account;
  /** For the seed of a page block written for the first time. */
  prefs: Pick<Prefs, 'collections'>;
}

const noPage = () => {
  throw new Error('writeCollectionProps: a style write reads no page tree');
};

/**
 * Writes `patch` (block_props keys; null clears a key) on the page block of `collectionId`,
 * creating the block first when there is none. Invalid keys and values are left out.
 */
export function writeCollectionProps(
  app: CollectionPropsApp,
  collectionId: string,
  patch: PagePatch,
): Promise<void> {
  const editor = new PageEditor(app.account, collectionId, noPage, {
    seed: () => pageSeed(app.prefs, collectionId),
  });
  return editor.setStyle(patch);
}

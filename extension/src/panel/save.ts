// Save in the quick-note sidebar, run by the event page (the only writer of account databases).
// The draft becomes a note item with the same id: the item row with the page as its source, the
// first note revision, tag rules and the default collection, in one transaction. The draft is
// deleted after that commit. A Save that runs again for the same draft finds the item and only
// writes a changed body, so it never makes a second item.
import type { Install } from '../sync/install';
import { sourceDomain } from '../sync/tags';
import { drafts as sharedDrafts, type Drafts } from './drafts';

export interface SaveNoteRequest {
  cmd: 'saveNote';
  draftId: string;
  /** The account the draft belongs to. */
  account: string;
  body: string;
  url: string | null;
  title: string | null;
}

export interface SavedNote {
  itemId: string;
  created: boolean;
}

/** The capture target changed after the draft was started; the draft stays with its account. */
export const ACCOUNT_CHANGED = 'account_changed';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function saveNote(
  install: Install,
  request: SaveNoteRequest,
  drafts: Drafts = sharedDrafts(),
): Promise<SavedNote> {
  const id = request.draftId;
  if (!UUID.test(id)) throw new Error('invalid draft id');
  if (typeof request.body !== 'string' || request.body.trim() === '') {
    throw new Error('empty note');
  }
  const account = await install.captureTarget();
  if (account.userId !== request.account) throw new Error(ACCOUNT_CHANGED);
  const url = request.url && /^https?:\/\//i.test(request.url) ? request.url : null;
  const created = await account.store.transaction(async () => {
    const existing = await account.store.row('items', id);
    if (existing) {
      if (existing.body_md !== request.body) await account.editNote(id, request.body);
      return false;
    }
    const source = url
      ? { source_url: url, source_title: request.title || null, source_domain: sourceDomain(url) }
      : {};
    await account.write('items', id, { type: 'note', ...source });
    await account.editNote(id, request.body);
    await account.applyTagRules(id, { kind: 'item_created' });
    const settings = await account.store.row('user_settings', account.userId);
    const collectionId = settings?.default_collection_id;
    if (typeof collectionId === 'string') {
      const collection = await account.store.row('collections', collectionId);
      if (collection && !collection.deleted_at) {
        await account.addToCollection(id, collectionId);
        await account.applyTagRules(id, { kind: 'added_to_collection', collectionId });
      }
    }
    return true;
  });
  await drafts.delete(id);
  return { itemId: id, created };
}

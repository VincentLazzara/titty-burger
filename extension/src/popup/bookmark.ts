// The toolbar popup's bookmark (CAP-03, CAP-02), run by the event page. Opening the popup saves
// the page as a bookmark in one transaction: item, rule tags and the remembered collection. A
// live bookmark with the same address is reused, so reopening the popup never makes a second
// item. The popup then adds a note, tags or a collection to that item, or undoes the save.
// Website previews (WP-10.12): the page head and the screenshot are read before the commit, the
// head fields go in with the item, the images after it (background/link_preview.ts).
import type { LinkPreviews } from '../background/link_preview';
import { NOT_WEB_PAGE } from '../content/reading/save';
import type { Account } from '../sync/engine';
import type { Install } from '../sync/install';
import { uuid7 } from '../sync/hlc';
import { sourceDomain, tagNorm } from '../sync/tags';

export type BookmarkRequest =
  // `tabId`: the page's tab. On a listing page the event page saves the listing instead.
  | { cmd: 'bookmarkPage'; url: string; title: string | null; tabId?: number }
  | { cmd: 'bookmarkUndo'; itemId: string }
  | { cmd: 'bookmarkNote'; itemId: string; body: string }
  | { cmd: 'bookmarkTag'; itemId: string; tag: string }
  | { cmd: 'bookmarkCollection'; itemId: string; collectionId: string | null };

export interface SavedBookmark {
  itemId: string;
  /** False when the page was already saved as a live bookmark. */
  created: boolean;
  collectionId: string | null;
  note: string;
  tags: string[];
}

export const NOT_A_BOOKMARK = 'not_a_bookmark';

async function liveCollectionOf(account: Account, itemId: string): Promise<string | null> {
  const adds = await account.store.rowsOfItem('item_collections', itemId);
  for (const add of adds) {
    if (add.deleted_at != null) continue;
    const collection = await account.store.row('collections', add.collection_id as string);
    if (collection && !collection.deleted_at) return add.collection_id as string;
  }
  return null;
}

export async function describe(
  account: Account,
  itemId: string,
  created: boolean,
): Promise<SavedBookmark> {
  const tags = (await account.store.rowsOfItem('item_tags', itemId))
    .filter((r) => r.deleted_at == null)
    .map((r) => String(r.tag));
  const item = await account.store.row('items', itemId);
  return {
    itemId,
    created,
    collectionId: await liveCollectionOf(account, itemId),
    note: typeof item?.body_md === 'string' ? item.body_md : '',
    tags,
  };
}

/** Item types the popup saves: a bookmark, or the listing of a listing page. */
const POPUP_TYPES = new Set(['bookmark', 'auction', 'product']);

/** The account and the live item the popup saved; throws for any other item. */
async function bookmarkOf(install: Install, itemId: string): Promise<Account> {
  const account = await install.captureTarget();
  const item = await account.store.row('items', itemId);
  if (!item || !POPUP_TYPES.has(String(item.type)) || item.deleted_at)
    throw new Error(NOT_A_BOOKMARK);
  return account;
}

export async function bookmarkPage(
  install: Install,
  request: Extract<BookmarkRequest, { cmd: 'bookmarkPage' }>,
  previews?: LinkPreviews,
): Promise<SavedBookmark> {
  if (!/^https?:\/\//i.test(request.url)) throw new Error(NOT_WEB_PAGE);
  const account = await install.captureTarget();
  const sameBookmark = async () =>
    (await account.store.rows('items')).find(
      (r) => r.type === 'bookmark' && r.source_url === request.url && !r.deleted_at && !r.purged_at,
    );
  // A bookmark that already has its preview is reused as it is: no second screenshot.
  const known = await sameBookmark();
  const read =
    previews && !known?.preview_checked_at
      ? await previews.readPage(request.tabId, request.url)
      : null;
  const savedId = await account.store.transaction(async () => {
    const same = await sameBookmark();
    if (same) {
      if (read && !same.preview_checked_at) {
        await account.write('items', same.id, previews!.fields(read, same));
      }
      return { id: same.id, created: false, filled: !!read && !same.preview_checked_at };
    }
    const id = uuid7();
    const title = request.title || clipTitle(read?.meta?.title);
    await account.write('items', id, {
      type: 'bookmark',
      title,
      source_url: request.url,
      source_title: request.title || null,
      source_domain: sourceDomain(request.url),
      ...(read ? previews!.fields(read) : {}),
    });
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
    return { id, created: true, filled: !!read };
  });
  if (read && savedId.filled) previews?.start(account, savedId.id, read);
  return describe(account, savedId.id, savedId.created);
}

const clipTitle = (title: string | null | undefined): string | null =>
  title?.replace(/\s+/g, ' ').trim().slice(0, 500) || null;

/** Moves the item to the collection (null: Inbox, no collection). */
export async function bookmarkCollection(
  install: Install,
  itemId: string,
  collectionId: string | null,
): Promise<SavedBookmark> {
  const account = await bookmarkOf(install, itemId);
  await account.store.transaction(async () => {
    const current = await liveCollectionOf(account, itemId);
    if (current === collectionId) return;
    if (current) await account.removeFromCollection(itemId, current);
    if (collectionId) {
      const collection = await account.store.row('collections', collectionId);
      if (!collection || collection.deleted_at) throw new Error('collection not found');
      await account.addToCollection(itemId, collectionId);
      await account.applyTagRules(itemId, { kind: 'added_to_collection', collectionId });
    }
  });
  return describe(account, itemId, false);
}

export async function bookmarkNote(
  install: Install,
  itemId: string,
  body: string,
): Promise<SavedBookmark> {
  const account = await bookmarkOf(install, itemId);
  await account.editNote(itemId, body);
  return describe(account, itemId, false);
}

export async function bookmarkTag(
  install: Install,
  itemId: string,
  tag: string,
): Promise<SavedBookmark> {
  const account = await bookmarkOf(install, itemId);
  const clean = tag.trim();
  if (clean === '') throw new Error('empty tag');
  const norm = tagNorm(clean);
  const has = (await account.store.rowsOfItem('item_tags', itemId)).some(
    (r) => r.deleted_at == null && r.tag_norm === norm,
  );
  if (!has) await account.addTag(itemId, clean);
  return describe(account, itemId, false);
}

/** Undo: the bookmark goes to Trash like any deleted item. */
export async function bookmarkUndo(install: Install, itemId: string): Promise<void> {
  const account = await bookmarkOf(install, itemId);
  await account.delete('items', itemId);
}

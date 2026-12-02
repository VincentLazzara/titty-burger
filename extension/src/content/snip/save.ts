// The snip draft and its Save, run by the event page. The draft (kind `snip`) keeps the PNG with
// the caption, collection and tags in the drafts database, never in the account database, so
// nothing syncs before Save. Save makes one `snip` item with the draft's id: the item, the PNG as
// role `screenshot` with its thumbnail and cover, the caption as the first note revision, tags,
// rule tags and the collection, in one transaction. The draft goes after that commit.
import { prepareImage, writeFile } from '../../acquire/save';
import type { CanvasBackend } from '../../blob/thumbnail';
import type { Draft, Drafts } from '../../panel/drafts';
import { ACCOUNT_CHANGED } from '../../panel/save';
import type { Account } from '../../sync/engine';
import { sourceDomain, tagNorm } from '../../sync/tags';
import { cleanFields, type SnipFields } from './fields';
import type { Rect } from './geometry';

export interface SnipImage {
  png: Uint8Array;
  /** Device px. */
  width: number;
  height: number;
  devicePixelRatio: number;
  /** The region in page CSS px. */
  region: Rect;
}

export interface SnipDraft extends Draft, SnipFields {
  kind: 'snip';
  image: SnipImage;
}

export interface SavedSnip {
  itemId: string;
  created: boolean;
}

export function isSnipDraft(draft: Draft | null): draft is SnipDraft {
  const d = draft as SnipDraft | null;
  return d?.kind === 'snip' && d.image?.png instanceof Uint8Array && d.image.png.length > 0;
}

/** The remembered destination when it is live, else null (Inbox). */
export async function rememberedCollection(account: Account): Promise<string | null> {
  const settings = await account.store.row('user_settings', account.userId);
  const id = settings?.default_collection_id;
  return typeof id === 'string' && (await liveCollection(account, id)) ? id : null;
}

async function liveCollection(account: Account, id: string): Promise<boolean> {
  const collection = await account.store.row('collections', id);
  return !!collection && !collection.deleted_at;
}

/**
 * Commits the draft as a snip item. A Save that runs again for the same draft finds the item and
 * adds nothing. The PNG is hashed and its thumbnail made before the transaction, because an await
 * on anything but IndexedDB ends a Dexie transaction.
 */
export async function saveSnip(
  account: Account,
  drafts: Drafts,
  draft: SnipDraft,
  input: SnipFields,
  backend?: CanvasBackend,
): Promise<SavedSnip> {
  if (draft.account !== account.userId) throw new Error(ACCOUNT_CHANGED);
  const fields = cleanFields(input);
  const id = draft.id;
  const prepared = await prepareImage(draft.image.png, 'image/png', backend);
  prepared.width ??= draft.image.width;
  prepared.height ??= draft.image.height;
  const url = /^https?:\/\//i.test(draft.url) ? draft.url : null;
  const created = await account.store.transaction(async () => {
    if (await account.store.row('items', id)) return false;
    await account.write('items', id, {
      type: 'snip',
      title: null,
      source_url: url,
      source_title: url ? draft.title || null : null,
      source_domain: url ? sourceDomain(url) : null,
    });
    await account.applyTagRules(id, { kind: 'item_created' });
    await writeFile(account, id, {
      prepared,
      role: 'screenshot',
      acquisition: 'screenshot',
      sourceImageUrl: null,
    });
    if (fields.caption.trim() !== '') await account.editNote(id, fields.caption);
    const collectionId = fields.collectionId;
    if (collectionId && (await liveCollection(account, collectionId))) {
      await account.addToCollection(id, collectionId);
      await account.applyTagRules(id, { kind: 'added_to_collection', collectionId });
    }
    // A tag that a rule added already is not added twice.
    const present = new Set(
      (await account.store.rowsOfItem('item_tags', id))
        .filter((r) => r.deleted_at == null)
        .map((r) => r.tag_norm),
    );
    for (const tag of fields.tags) {
      if (!present.has(tagNorm(tag))) await account.addTag(id, tag);
    }
    return true;
  });
  await drafts.delete(id);
  return { itemId: id, created };
}

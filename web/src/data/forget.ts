// What Sign Out forgets in this browser (WP-10.3, WP-10.18): the account's local database, its
// display cache and the cut-out masks the in-browser model kept from its photos before the cut-out
// ran hosted (core/cutouts/legacy.ts, ADR-0021 §2). A cut-out queue still running stops first (its
// worker ends), so nothing of the account is written after this. Drafts rescued into localStorage
// as a page went (data/drafts.ts) go with the database.
import { deleteCache } from '@/blobs/cache';
import { stopCutouts } from '@/core/cutouts/active';
import { deleteLegacyMasks } from '@/core/cutouts/legacy';
import { WebLocalDB } from '@/prefs/db';
import { forgetRescuedDrafts } from './drafts';

export async function forgetAccount(userId: string): Promise<void> {
  await stopCutouts(userId);
  await new WebLocalDB(userId).delete();
  forgetRescuedDrafts(userId);
  await deleteCache(userId);
  await deleteLegacyMasks(userId);
}

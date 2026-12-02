// The ids every browser computes alike for a collection's page (WP-10.14, ADR-0013 §3): the page
// block of a collection and the place of an item in it. Namespaces and cases live in
// tools/fixtures/uuid-namespaces.json, so two browsers that edit the same page write one row.
import { uuidV5 } from '@saver/extension/sync/tags';

export const NS_COLLECTION_PAGE = '0e49229f-0ee0-4730-85a7-a22b7a1af5bc';
export const NS_COLLECTION_PLACE = 'daf47784-4ada-40cc-9df0-c7523146c472';

/** The `page` block of a collection: uuidv5(NS_COLLECTION_PAGE, `<collection_id>`). */
export function pageBlockId(collectionId: string): string {
  return uuidV5(NS_COLLECTION_PAGE, collectionId.toLowerCase());
}

/**
 * A collection page's Cards tab (core/page/tabs.ts): uuidv5(NS_COLLECTION_PAGE,
 * `<collection_id>:cards-tab`), so two browsers that make it offline write one row.
 */
export function cardsTabId(collectionId: string): string {
  return uuidV5(NS_COLLECTION_PAGE, `${collectionId.toLowerCase()}:cards-tab`);
}

/** Where an item sits in a collection's page: uuidv5(NS_COLLECTION_PLACE, `<collection>:<item>`). */
export function placeId(collectionId: string, itemId: string): string {
  return uuidV5(NS_COLLECTION_PLACE, `${collectionId.toLowerCase()}:${itemId.toLowerCase()}`);
}

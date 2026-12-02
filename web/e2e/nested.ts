// Test code only: a nested tree on top of the seeded library (ADR-0018), written by the seeded Mac
// and synced: Apartment > Bathroom > Sink, and Bedroom under Apartment; a tap in Sink, towels in
// Bathroom, a lamp shade in Bedroom and a basket in Apartment itself.
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Page } from 'puppeteer-core';
import type { Seeded } from './seed';

export const TAP = 'Brass tap';
export const TOWELS = 'Linen towels';
export const SHADE = 'Paper lamp shade';
export const BASKET = 'Woven basket';

export async function seedTree(seeded: Seeded): Promise<Record<string, string>> {
  const { account } = seeded;
  const ids: Record<string, string> = {};
  const coll = async (ref: string, name: string, parent: string | null, key: string) => {
    ids[ref] = uuid7();
    await account.write('collections', ids[ref], {
      name,
      sort_key: key,
      parent_id: parent ? ids[parent] : null,
    });
  };
  await coll('apt', 'Apartment', null, 'A');
  await coll('bath', 'Bathroom', 'apt', 'V');
  await coll('sink', 'Sink', 'bath', 'V');
  await coll('bed', 'Bedroom', 'apt', 'k');
  await coll('office', 'Office', null, 'B');
  const item = async (ref: string, title: string, home: string) => {
    ids[ref] = uuid7();
    await account.write('items', ids[ref], { type: 'note', title });
    await account.editNote(ids[ref], `${title}.`);
    await account.addToCollection(ids[ref], ids[home]);
  };
  await item('tap', TAP, 'sink');
  await item('towels', TOWELS, 'bath');
  await item('shade', SHADE, 'bed');
  await item('basket', BASKET, 'apt');
  await account.sync();
  return ids;
}

/** The sidebar's collection rows: [name, depth], in order. */
export const sidebarRows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-place="collection"] a[data-depth]')].map((a) => [
      a.querySelector('.truncate')?.textContent ?? '',
      Number(a.getAttribute('data-depth')),
    ]),
  );

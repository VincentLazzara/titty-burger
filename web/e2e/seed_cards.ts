// One card of every face and look, with light pictures, for e2e:web_card_tears and
// e2e:web_card_touch (round 3, v1-cards). The tear the user saw (2026-12-01, "There are a lot of
// little visual tears over the cards image when interacted with") needs a light web page picture
// under the dark hover bar in the dark theme, on a hero site card; the other seeds have dark,
// saturated gradients and no hero card (the feedback doc's theme 4). So every picture here is a
// pale page: a near-white ground, a dark headline, grey lines of text and a soft accent block.
//
// Home (#/) shows: hero, video, screenshot, tile, poster, avatar and cover site cards, a glass
// image card, a notepad, two placards (an idea and a file), a reading card, a catalog card, a
// countdown card and a stack. The collection "Card desk" has a page with a feature card (a lone
// portrait picture in a short row) and a pinned tile in its pinned strip. Test code only.
import { createCanvas } from '@napi-rs/canvas';
import type { AssetRole } from '@saver/extension/blob/blobstore';
import { uuid7 } from '@saver/extension/sync/hlc';
import { SimDevice } from '@saver/extension/sync/testing/runner';
import { TestStack } from '@saver/extension/sync/testing/stack';
import { pageBlockId, placeId } from '../src/core/page/ids';
import { image, productPhoto, type Seeded } from './seed';

export interface CardLibrary extends Seeded {
  /** The collection with the feature card and the pinned strip. */
  desk: string;
}

/**
 * A JPEG of a light web page: a near-white ground, a dark headline, grey lines of text and a pale
 * accent block, as a saved article's or a shop's page looks (the user's crop: "…try crisp." on a
 * light page under the bar).
 */
export async function lightPage(
  width: number,
  height: number,
  hue: number,
  seed = 1,
): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = `hsl(${hue} 30% 97%)`;
  ctx.fillRect(0, 0, width, height);
  const u = Math.min(width, height) / 20;
  let s = seed;
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  // A pale accent block on the right, as a page's picture.
  ctx.fillStyle = `hsl(${hue} 45% 86%)`;
  ctx.fillRect(width * 0.58, u * 2, width * 0.36, height * 0.5);
  // The headline, then lines of text to the foot (the bar sits on them).
  ctx.fillStyle = '#1d1d1f';
  ctx.fillRect(u * 2, u * 2.2, width * 0.46, u * 1.6);
  ctx.fillRect(u * 2, u * 4.4, width * 0.34, u * 1.6);
  ctx.fillStyle = '#8a8a8e';
  for (let y = u * 7.5; y < height - u; y += u * 1.4) {
    const right = y < height * 0.55 ? width * 0.54 : width - u * 2;
    ctx.fillRect(u * 2, y, (right - u * 2) * (0.7 + rnd() * 0.3), u * 0.55);
  }
  return new Uint8Array(await canvas.encode('jpeg', 88));
}

/** A light portrait for an avatar: a pale ground and a soft head and shoulders. */
async function lightPortrait(size: number, hue: number): Promise<Uint8Array> {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = `hsl(${hue} 25% 94%)`;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = `hsl(${hue} 30% 72%)`;
  ctx.beginPath();
  ctx.arc(size / 2, size * 0.4, size * 0.18, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(size / 2, size * 0.95, size * 0.34, size * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();
  return new Uint8Array(await canvas.encode('jpeg', 88));
}

/** A site icon: a dark rounded square with a light letter (a favicon at 180 px). */
async function icon(hue: number): Promise<Uint8Array> {
  const canvas = createCanvas(180, 180);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = `hsl(${hue} 55% 38%)`;
  ctx.fillRect(0, 0, 180, 180);
  ctx.fillStyle = '#fff';
  ctx.fillRect(60, 50, 60, 80);
  return new Uint8Array(await canvas.encode('png'));
}

/** The faces Home shows for the seed, by the card's `data-face` and site look. */
export const CARD_FACES = [
  'site:hero',
  'site:video',
  'site:screenshot',
  'site:tile',
  'site:poster',
  'site:avatar',
  'site:cover',
  'glass',
  'notepad',
  'placard',
  'reading',
  'catalog',
  'countdown',
] as const;

export async function seedCards(
  stack = new TestStack(),
  label = 'web-cards',
): Promise<CardLibrary> {
  const user = await stack.createUser(label);
  const mac = new SimDevice(stack, 'Studio Mac', 'mac');
  const account = await mac.install.signInWithPassword(user.email, user.password);
  const ids: Record<string, string> = {};
  const item = async (ref: string, fields: Record<string, unknown>) => {
    ids[ref] = uuid7();
    await account.write('items', ids[ref], {
      preview_checked_at: '2026-11-01T09:00:00.000Z',
      ...fields,
    });
    return ids[ref];
  };
  const asset = async (
    id: string,
    role: AssetRole,
    bytes: Uint8Array,
    width: number,
    height: number,
    cover = false,
  ) => account.attachAsset(id, uuid7(), role, bytes, { fields: { width, height }, cover });

  // Site cards, one per look (site_layout.ts chooseLook).
  const hero = await item('hero', {
    type: 'bookmark',
    title: 'Chromatic: visual testing for Storybook',
    source_url: 'https://www.chromatic.com/',
    source_domain: 'chromatic.com',
    source_site_name: 'Chromatic',
    source_description: 'Catch visual bugs before they ship, and keep every pixel crisp.',
  });
  await asset(hero, 'preview', await lightPage(1200, 630, 210, 3), 1200, 630);
  await asset(hero, 'icon', await icon(210), 180, 180);
  const video = await item('video', {
    type: 'bookmark',
    title: 'Restoring a plywood chair',
    source_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    source_domain: 'youtube.com',
    source_facts: { duration: 731 },
  });
  await asset(video, 'preview', await lightPage(1280, 720, 30, 5), 1280, 720);
  const shot = await item('screenshot', {
    type: 'bookmark',
    title: 'Feyder: interiors studio',
    source_url: 'https://feyder.co/work',
    source_domain: 'feyder.co',
    source_site_name: 'Feyder',
    source_description: 'Rooms that are quiet, warm and made to be lived in.',
  });
  await asset(shot, 'screenshot', await lightPage(1600, 2400, 40, 7), 1600, 2400, true);
  await asset(shot, 'icon', await icon(40), 180, 180);
  const tile = await item('tile', {
    type: 'bookmark',
    title: 'Linear changelog',
    source_url: 'https://linear.app/changelog',
    source_domain: 'linear.app',
    source_site_name: 'Linear',
    source_theme_color: '#5e6ad2',
  });
  await asset(tile, 'icon', await icon(235), 180, 180);
  const poster = await item('poster', {
    type: 'bookmark',
    title: 'The light of a small room',
    source_url: 'https://books.example.com/small-room',
    source_domain: 'books.example.com',
  });
  await asset(poster, 'preview', await lightPage(600, 820, 15, 9), 600, 820);
  const avatar = await item('avatar', {
    type: 'bookmark',
    title: 'Ada Lin (@adalin)',
    source_url: 'https://x.com/adalin',
    source_domain: 'x.com',
  });
  await asset(avatar, 'preview', await lightPortrait(400, 200), 400, 400);
  await item('cover', {
    type: 'bookmark',
    title: 'Notes on the craft of shelving',
    source_url: 'https://craft.example.org/shelving',
    source_domain: 'craft.example.org',
    source_description: 'A long read about brackets, spans and the weight of books.',
  });
  // A picture (the glass caption), a note (the notepad), an idea and a file (placards).
  const glass = await item('glass', {
    type: 'image',
    title: 'Pale kitchen, morning light',
    source_url: 'https://images.example.com/kitchen',
    source_domain: 'images.example.com',
  });
  await image(account, glass, 1200, 900, 45, 11, true, lightPage);
  const note = await item('note', { type: 'note', title: 'Shelf brackets' });
  await account.editNote(
    note,
    'Measure the wall twice\nBrass, not steel\nTwo per span of 80 cm\nAsk about the oak offcuts\nPaint the screws to match',
  );
  const idea = await item('idea', {
    type: 'text',
    title: null,
    source_title: 'Notes on interiors',
    source_url: 'https://interiors.example.org/notes',
    source_domain: 'interiors.example.org',
  });
  await account.editNote(idea, 'Light is the first thing a room says to you, and the last.');
  // A reading card: an article with its picture.
  const article = await item('reading', {
    type: 'article',
    title: 'How to light a small room without a ceiling lamp',
    source_url: 'https://interiors.example.org/light',
    source_domain: 'interiors.example.org',
    source_kind: 'article',
    source_author: 'Mara Quist',
    source_facts: { minutes: 6 },
  });
  await asset(article, 'preview', await lightPage(1200, 800, 90, 13), 1200, 800);
  // A product (catalog) and an auction lot (countdown).
  const product = await item('product', {
    type: 'product',
    title: 'Linen curtain, oat',
    source_url: 'https://shop.example.com/curtain',
    source_domain: 'shop.example.com',
  });
  await image(account, product, 900, 900, 40, 21, true, productPhoto);
  await account.write('product_details', product, {
    site: 'generic',
    price: '89.00',
    currency: 'USD',
    shop: 'Example Linens',
  });
  const lot = await item('lot', {
    type: 'auction',
    title: 'Brass table lamp, pair',
    source_url: 'https://bid.example-auctions.com/ui/auctions/1/2',
    source_domain: 'bid.example-auctions.com',
  });
  await image(account, lot, 900, 700, 30, 23, true, productPhoto);
  await account.write('product_details', lot, { site: 'generic' });
  await account.write('auction_details', lot, {
    kind: 'timed',
    currency: 'USD',
    refresh_capability: 'unattended',
    observed_status: 'open',
    observed_ends_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    observed_at: new Date(Date.now() - 3600_000).toISOString(),
    observed_by: 'capture',
    observed_current_bid: 12,
  });
  // A stack of three light pictures.
  const stackId = uuid7();
  ids.stack = stackId;
  await account.write('stacks', stackId, { origin: 'manual', name: 'Pale rooms' });
  for (const [i, ref] of ['stackA', 'stackB', 'stackC'].entries()) {
    const id = await item(ref, {
      type: 'image',
      title: `Pale room ${i + 1}`,
      source_url: `https://images.example.com/room-${i}`,
      source_domain: 'images.example.com',
    });
    await image(account, id, 1000, 800, 60 + i * 50, 30 + i, true, lightPage);
    await account.write('items', id, { stack_id: stackId, stack_key: 'FGH'[i] });
  }

  // "Card desk": a page with a feature card (a lone portrait picture with words in a short row),
  // and a pinned item in its pinned strip.
  const desk = uuid7();
  ids.desk = desk;
  await account.write('collections', desk, { name: 'Card desk', sort_key: 'V', parent_id: null });
  const feature = await item('feature', {
    type: 'image',
    title: 'Pegboard wall, finished',
    source_url: 'https://images.example.com/pegboard',
    source_domain: 'images.example.com',
  });
  await account.editNote(feature, 'The wall above the bench, every tool on its own hook.');
  await image(account, feature, 600, 900, 50, 41, true, lightPage);
  const pinned = await item('pinned', {
    type: 'image',
    title: 'Pinned: hall cupboard',
    source_url: 'https://images.example.com/cupboard',
    source_domain: 'images.example.com',
    pin_key: 'V',
  });
  await image(account, pinned, 900, 900, 160, 43, true, lightPage);
  await account.addToCollection(feature, desk);
  await account.addToCollection(pinned, desk);
  await account.write('page_blocks', pageBlockId(desk), {
    collection_id: desk,
    parent_id: null,
    kind: 'page',
    sort_key: null,
    block_props: {},
  });
  const row = uuid7();
  ids.featureRow = row;
  await account.write('page_blocks', row, {
    collection_id: desk,
    parent_id: null,
    kind: 'row',
    sort_key: 'V',
    block_props: { title: 'Projects', layout: 'row' },
  });
  await account.write('collection_places', placeId(desk, feature), {
    collection_id: desk,
    item_id: feature,
    block_id: row,
    sort_key: 'F',
  });

  await account.sync();
  await account.upload();
  await account.sync();
  return { user, mac, account, ids, desk };
}

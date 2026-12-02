// A library for e2e tests and local development: a simulated Mac ("Studio Mac") signs in to a test
// account on the local stack and saves one of everything, with real image bytes in Storage.
// Test code only.
import { createCanvas } from '@napi-rs/canvas';
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import { SimDevice } from '@saver/extension/sync/testing/runner';
import { TestStack, type ScenarioUser } from '@saver/extension/sync/testing/stack';

export interface Seeded {
  user: ScenarioUser;
  mac: SimDevice;
  account: Account;
  ids: Record<string, string>;
}

/** A JPEG of a soft gradient with a few shapes: something to look at, of a given size. */
export async function picture(
  width: number,
  height: number,
  hue: number,
  seed = 1,
): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, width, height);
  g.addColorStop(0, `hsl(${hue} 55% 62%)`);
  g.addColorStop(1, `hsl(${(hue + 40) % 360} 45% 32%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, width, height);
  let s = seed;
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = `hsla(${(hue + 180 + i * 25) % 360} 70% ${55 + i * 6}% / 0.55)`;
    ctx.beginPath();
    ctx.arc(
      rnd() * width,
      rnd() * height,
      (0.12 + rnd() * 0.25) * Math.min(width, height),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  return new Uint8Array(await canvas.encode('jpeg', 82));
}

/**
 * A JPEG of one object on a plain light backdrop, as a shop photographs a product: a vase-like
 * body with a neck and a foot, its shading and a soft contact shadow, in the given hue. Product and
 * lot fixtures use it, so their cut-outs (and the plates without one) look like a catalog, not like
 * an abstract blob (phase-7 QA: the bento row's "blurred purple blob" was the gradient picture).
 */
export async function productPhoto(
  width: number,
  height: number,
  hue: number,
  seed = 1,
): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f3f1ed';
  ctx.fillRect(0, 0, width, height);
  const m = Math.min(width, height);
  const cx = width / 2;
  const foot = height * 0.8;
  const bodyW = m * (0.3 + ((seed * 7) % 10) / 100);
  const bodyH = m * (0.36 + ((seed * 3) % 10) / 100);
  const neckW = bodyW * 0.38;
  const neckH = m * 0.14;
  const shadow = ctx.createRadialGradient(cx, foot, 0, cx, foot, bodyW * 0.75);
  shadow.addColorStop(0, 'rgba(0,0,0,0.22)');
  shadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = shadow;
  ctx.beginPath();
  ctx.ellipse(cx, foot, bodyW * 0.75, m * 0.04, 0, 0, Math.PI * 2);
  ctx.fill();
  const shade = ctx.createLinearGradient(cx - bodyW / 2, 0, cx + bodyW / 2, 0);
  shade.addColorStop(0, `hsl(${hue} 38% 34%)`);
  shade.addColorStop(0.35, `hsl(${hue} 42% 52%)`);
  shade.addColorStop(1, `hsl(${hue} 40% 28%)`);
  ctx.fillStyle = shade;
  const top = foot - bodyH;
  ctx.beginPath();
  ctx.moveTo(cx - neckW / 2, top - neckH);
  ctx.lineTo(cx + neckW / 2, top - neckH);
  ctx.lineTo(cx + neckW / 2, top);
  ctx.bezierCurveTo(
    cx + bodyW * 0.62,
    top + bodyH * 0.12,
    cx + bodyW * 0.6,
    foot - bodyH * 0.1,
    cx + bodyW * 0.32,
    foot,
  );
  ctx.lineTo(cx - bodyW * 0.32, foot);
  ctx.bezierCurveTo(
    cx - bodyW * 0.6,
    foot - bodyH * 0.1,
    cx - bodyW * 0.62,
    top + bodyH * 0.12,
    cx - neckW / 2,
    top,
  );
  ctx.closePath();
  ctx.fill();
  // The rim.
  ctx.fillStyle = `hsl(${hue} 35% 24%)`;
  ctx.beginPath();
  ctx.ellipse(cx, top - neckH, neckW / 2, m * 0.012, 0, 0, Math.PI * 2);
  ctx.fill();
  return new Uint8Array(await canvas.encode('jpeg', 88));
}

export async function image(
  account: Account,
  itemId: string,
  w: number,
  h: number,
  hue: number,
  seed: number,
  cover = false,
  draw: typeof picture = picture,
) {
  const original = await draw(w, h, hue, seed);
  const thumbW = 480;
  const thumb = await draw(thumbW, Math.round((h / w) * thumbW), hue, seed);
  await account.attachAsset(itemId, uuid7(), 'original', original, {
    fields: { width: w, height: h },
    cover,
  });
  await account.attachAsset(itemId, uuid7(), 'thumbnail', thumb, {
    fields: { width: thumbW, height: Math.round((h / w) * thumbW) },
  });
}

const enc = (s: string) => new TextEncoder().encode(s);

export async function seedLibrary(stack = new TestStack(), label = 'web-e2e'): Promise<Seeded> {
  const user = await stack.createUser(label);
  const mac = new SimDevice(stack, 'Studio Mac', 'mac');
  const account = await mac.install.signInWithPassword(user.email, user.password);
  const ids: Record<string, string> = {};
  const item = async (ref: string, fields: Record<string, unknown>) => {
    ids[ref] = uuid7();
    await account.write('items', ids[ref], fields);
    return ids[ref];
  };

  const home = uuid7();
  const kitchen = uuid7();
  const trip = uuid7();
  ids.home = home;
  ids.kitchen = kitchen;
  ids.trip = trip;
  await account.write('collections', home, { name: 'Home', sort_key: 'V', parent_id: null });
  await account.write('collections', kitchen, { name: 'Kitchen', sort_key: 'V', parent_id: home });
  await account.write('collections', trip, { name: 'Lisbon trip', sort_key: 'k', parent_id: null });

  const pictures: [string, string, number, number, number, string][] = [
    ['lamp', 'Brass reading lamp', 900, 1200, 38, '#b8862f'],
    ['tiles', 'Azulejo tiles, Alfama', 1200, 800, 205, '#2f6db8'],
    ['chair', 'Bent plywood chair', 800, 1000, 25, '#8a5a2b'],
    ['tram', 'Tram 28 at dusk', 1400, 900, 350, '#c0392b'],
    ['plant', 'Monstera by the window', 900, 900, 130, '#2e8b57'],
    ['rug', 'Kilim rug, faded red', 1000, 1300, 8, '#a83a32'],
  ];
  let n = 1;
  for (const [ref, title, w, h, hue, color] of pictures) {
    const id = await item(ref, {
      type: 'image',
      title,
      dominant_color: color,
      source_url: `https://images.example.com/${ref}`,
      source_domain: 'images.example.com',
    });
    await image(account, id, w, h, hue, n++, true);
  }
  await account.addToCollection(ids.lamp, home);
  await account.addToCollection(ids.chair, kitchen);
  await account.addToCollection(ids.tiles, trip);
  await account.addToCollection(ids.tram, trip);
  await account.addTag(ids.lamp, 'Brass');
  await account.addTag(ids.chair, 'mid century');
  await account.addTag(ids.rug, 'textile');
  await account.write('items', ids.lamp, { favorite: true, pin_key: 'V' });
  await account.write('items', ids.tiles, { pin_key: 'k' });

  const note = await item('note', { type: 'note', title: 'Packing list' });
  await account.editNote(note, 'socks\nchargers\nthe good camera');
  const idea = await item('idea', {
    type: 'text',
    title: null,
    source_title: 'Notes on interiors',
    source_url: 'https://interiors.example.org/notes',
    source_domain: 'interiors.example.org',
  });
  await account.editNote(idea, 'Light is the first thing a room says to you.');
  // A saved web page as the extension saves one (WP-10.12): the head's fields, a page screenshot
  // (the cover), the page's preview image and the site's icon.
  const bookmark = await item('bookmark', {
    type: 'bookmark',
    title: 'Lisbon tram map',
    source_url: 'https://www.carris.pt/en/map',
    source_domain: 'carris.pt',
    source_site_name: 'Carris',
    source_description: 'Every tram, bus and lift in Lisbon, with live times and the routes.',
    source_theme_color: '#f2b705',
    // Looked up at the save, so the web's preview queue (WP-10.12) does not ask again.
    preview_checked_at: '2026-11-01T09:00:00.000Z',
  });
  await account.attachAsset(bookmark, uuid7(), 'screenshot', await picture(1600, 2400, 48, 31), {
    fields: { width: 1600, height: 2400 },
    cover: true,
  });
  await account.attachAsset(bookmark, uuid7(), 'preview', await picture(1200, 630, 200, 32), {
    fields: { width: 1200, height: 630 },
  });
  await account.attachAsset(bookmark, uuid7(), 'icon', await picture(180, 180, 45, 33), {
    fields: { width: 180, height: 180 },
  });
  await account.addToCollection(ids.bookmark, trip);

  const article = await item('article', {
    type: 'article',
    title: 'How to light a small room',
    source_url: 'https://interiors.example.org/light',
    source_domain: 'interiors.example.org',
    preview_checked_at: '2026-11-01T09:00:00.000Z',
  });
  const figure = uuid7();
  await account.attachAsset(article, figure, 'article_image', await picture(800, 500, 45, 9), {
    fields: { width: 800, height: 500 },
  });
  const html = uuid7();
  await account.attachAsset(
    article,
    html,
    'article_html',
    enc(
      `<h1>How to light a small room</h1><p>Start with the windows. <a href="https://interiors.example.org/more">More</a></p><figure><img src="saver-asset://${figure}" alt="A lamp"><figcaption>Warm light, low.</figcaption></figure><p>Then add one lamp at eye level.</p>`,
    ),
    { fields: { mime: 'text/html' } },
  );
  // Clients create the row with its state; the server's archive step fills the rest. Here the
  // service role plays that step after the sync (below).
  await account.write('reading_content', article, { state: 'link_saved' });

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

  await item('trashed', {
    type: 'link',
    title: 'Old link',
    source_url: 'https://old.example.net/',
  });
  await account.delete('items', ids.trashed);

  await account.sync();
  await account.upload();
  await account.sync();
  await stack.request('PATCH', `/rest/v1/reading_content?id=eq.${article}`, {
    key: stack.serviceKey,
    token: stack.serviceKey,
    body: {
      state: 'available',
      extracted_by: 'extension_dom',
      html_asset_id: html,
      word_count: 24,
    },
  });
  ids.html = html;
  return { user, mac, account, ids };
}

/**
 * Three auction lots, as the extension saves them: a BidWrangler lot with its house color, one
 * saved before the color was recorded (its house comes from the domain), and an ended HiBid lot.
 * Not in seedLibrary, whose counts the other specs read.
 */
export async function seedLots(
  account: Account,
  now = Date.now(),
): Promise<Record<string, string>> {
  const day = 86_400_000;
  const lots: [string, string, string, Record<string, unknown>, number][] = [
    [
      'jacks',
      'Jack Stands',
      'https://bid.enlistedauctions.com/ui/auctions/172903/26890142',
      { house: 'Enlisted Auctions', house_color: '#be1e2e', observed_current_bid: 5 },
      3,
    ],
    [
      'lampLot',
      'Vintage Lamp and Ceiling Light',
      'https://bid.wattsara.com/ui/auctions/171964/26751467',
      { observed_current_bid: 1 },
      4,
    ],
    [
      'clock',
      'Acroprint Time Clock',
      'https://hibid.com/lot/323541439/acroprint-time-clock',
      { house: 'B & H Auction', observed_current_bid: 5, observed_status: 'closed' },
      -20,
    ],
  ];
  const ids: Record<string, string> = {};
  let hue = 10;
  for (const [ref, title, url, fields, days] of lots) {
    const id = uuid7();
    ids[ref] = id;
    await account.write('items', id, {
      type: 'auction',
      title,
      source_url: url,
      source_domain: new URL(url).hostname,
    });
    await image(account, id, 900, 700, (hue += 70), hue, true, productPhoto);
    await account.write('product_details', id, { site: 'generic' });
    await account.write('auction_details', id, {
      kind: 'timed',
      currency: 'USD',
      refresh_capability: 'unattended',
      observed_status: 'open',
      observed_ends_at: new Date(now + days * day).toISOString(),
      observed_at: new Date(now - 3600_000).toISOString(),
      observed_by: 'capture',
      ...fields,
    });
  }
  await account.sync();
  await account.upload();
  await account.sync();
  return ids;
}

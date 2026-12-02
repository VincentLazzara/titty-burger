// A real-shaped library for e2e:web_journeys (round 2 of 2026-11-29). Its counts and shapes are the
// user's library's as the local prod copy had them that night, its text is made up: no user
// content is copied here. What the shapes are for (the first-use bugs needed each of them):
//
//   - about 300 items of every kind in the copy's proportions, most of them without pictures;
//   - 10 collections, 3 of them nested: a parent ("Flat") with three subcollections, one of them
//     empty, and a page shaped like the user's most used one ("Workshop", inside Flat);
//   - Workshop's page: a whiteboard of 30 texts in groups (a header and its lines), and three tabs:
//     To Do (a title and five to-dos), Notes (about 50 lines in sections: an empty line, a heading
//     or a short line, then bullets; content above and below every gap; one key a line, as the
//     copy's 43 Notes lines had) and Shelf ideas (a line and eight bullets that share one sort
//     key, as the copy's third tab did), then its cards;
//   - Flat's page: rows of 1, 2 and 8 cards (the lone one a portrait picture with words);
//   - two stacks, one with a cover.
//
// Test code only.
import { uuid7 } from '@saver/extension/sync/hlc';
import { SimDevice } from '@saver/extension/sync/testing/runner';
import { TestStack } from '@saver/extension/sync/testing/stack';
import { nodeId } from '../src/core/page/board';
import { pageBlockId, placeId } from '../src/core/page/ids';
import { image, picture, productPhoto, type Seeded } from './seed';

/** The names and ids a journey needs, besides what it reads from the stack at run time. */
export interface JourneyLibrary extends Seeded {
  /** Workshop: the page with tabs. */
  page: string;
  board: string;
  /** Flat: the parent of three subcollections, with rows of 1, 2 and 8 cards. */
  parent: string;
}

const doc = (text: string, bold = false) =>
  text
    ? {
        type: 'paragraph',
        content: [{ type: 'text', text, ...(bold ? { marks: [{ type: 'bold' }] } : {}) }],
      }
    : { type: 'paragraph', content: [] };

/** The Notes tab: sections of an empty line, a heading or a short line, and bullets. */
export const NOTES_SECTIONS: { head: string; heading: boolean; bullets: string[] }[] = [
  {
    head: 'Workbench',
    heading: false,
    bullets: [
      'The bench stays against the north wall, away from the door swing',
      'A strip light above it, on its own switch',
      'Leave a hand width behind it for the cables',
      'Rubber feet so it does not walk when sanding',
      'A shallow shelf under the top for sandpaper',
      'Mark the studs before anything is drilled',
    ],
  },
  {
    head: 'Paint corner',
    heading: true,
    bullets: [
      'Tins on the lowest shelf, lids facing out',
      'A drop cloth that folds into one of the bins',
      'Brushes hang bristles down from a rail',
      'Keep the window side for drying',
      'One tray per colour family, labelled on the front',
      'The stirring sticks live in a jar by the tins',
      'Rags in a closed metal can, emptied each week',
    ],
  },
  {
    head: 'Under the stairs',
    heading: false,
    bullets: [
      'Only flat things here: boards, the folding table',
      'A hook for the long level',
      'Check the light reaches the back corner',
      'Nothing that needs to be reached often',
      'A bin for offcuts that are still useful',
    ],
  },
  {
    head: 'Garden tools',
    heading: true,
    bullets: [
      'Long handles upright in the tall bin by the back door',
      'Gloves and twine in the small drawer',
      'The hose reel goes outside the shed',
      'Oil the blades before winter',
      'A rack for the rake and the broom side by side',
      'Seeds in a tin, sorted by month',
    ],
  },
  {
    head: 'Bike wall',
    heading: false,
    bullets: [
      'Two hooks high enough to clear the bench',
      'The pump and the tube box on one shelf',
      'Keep the floor below clear for the mat',
      'A tray for the chain oil so it does not drip',
      'Lights charge on the shelf by the socket',
      'Helmets on the door hooks',
    ],
  },
  {
    head: 'Odds and ends',
    heading: true,
    bullets: [
      'Batteries in one box, sorted by size',
      'Picture hooks and wire in the small bin',
      'Spare keys on the board inside the cupboard',
      'Light bulbs on the top shelf, out of the way',
      'Tape of every kind in one drawer',
    ],
  },
];

const TODOS = [
  'Measure the alcove before buying shelves',
  'Order the pegboard and its hooks',
  'Fix the cupboard door that sticks',
  'Clear the corner by the window for the paint',
  'Book a skip for the old boards',
];

const SHELF = [
  'Clear boxes so the labels can be read from the door',
  'One shelf for each person, at their height',
  'Heavy things low, light things high',
  'Leave the top shelf for what comes in next',
  'Baskets for the small things that roll away',
  'A step stool that folds flat beside it',
  'Hooks under the bottom shelf for bags',
  'A strip of lights on a timer',
];

/** The whiteboard's groups: a header and its lines, as the copy's board held them. */
export const BOARD_GROUPS: string[][] = [
  ['Bench wall', '- Pegboard from end to end', '- A shelf at eye level', '- Lights under it'],
  ['Floor', '- Rubber mat by the bench', '- Bins on wheels', '- A clear path to the door'],
  ['Door side', '- Coats on the hooks', '- Boots on a tray', '- The broom in its clip'],
  ['Window side', '- Paint and brushes', '- A drying rack', '- The radio on the sill'],
  ['Ceiling', '- Racks for the long boards', '- One more light', '- Hooks for the bikes'],
  ['Later', '- A sink, one day', '- A second socket', '- Paint the walls white'],
];
/** Loose notes on the board, outside the groups. */
const BOARD_LOOSE = [
  'Measure twice',
  'Ask about the ceiling racks',
  'Everything has a place',
  'Keep the floor clear',
  'Lights first, then shelves',
  'Bins: clear, stackable, same size',
];

/** A text element as Excalidraw stores one (the board's font, size and line height). */
function textElement(id: string, text: string, x: number, y: number, index: string) {
  const fontSize = 20;
  const lineHeight = 1.35;
  return {
    id,
    type: 'text',
    x,
    y,
    width: Math.round(text.length * fontSize * 0.5),
    height: Math.round(fontSize * lineHeight),
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index,
    roundness: null,
    seed: 1000 + index.charCodeAt(1),
    version: 2,
    versionNonce: 4000 + index.charCodeAt(1),
    isDeleted: false,
    boundElements: null,
    updated: 1764400000000,
    link: null,
    locked: false,
    text,
    fontSize,
    fontFamily: 6,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    originalText: text,
    autoResize: true,
    lineHeight,
  };
}

/** Item kinds in the copy's proportions (of 495: 196 products, 135 pictures, 83 bookmarks, …). */
const KINDS: [string, number][] = [
  ['product', 118],
  ['image', 82],
  ['bookmark', 50],
  ['note', 28],
  ['article', 3],
  ['link', 2],
];
const NOUNS = [
  'lamp',
  'shelf',
  'basket',
  'hook',
  'tray',
  'bin',
  'rail',
  'jar',
  'crate',
  'stool',
  'rack',
  'box',
  'peg',
  'mat',
  'clip',
];
const ADJECTIVES = ['oak', 'linen', 'brass', 'clear', 'woven', 'enamel', 'steel', 'cork', 'pine'];

/** Collections in the copy's sizes: [name, items, parent]. */
const COLLECTIONS: [string, number, string | null][] = [
  ['Flat', 46, null],
  ['Workshop', 21, 'Flat'],
  ['Kitchen shelves', 6, 'Flat'],
  ['Hall', 0, 'Flat'],
  ['Lamps', 22, null],
  ['Prints', 19, null],
  ['Linen closet', 13, null],
  ['Gifts', 7, null],
  ['Reading', 5, null],
  ['Bench', 3, null],
];

export async function seedJourneys(
  stack = new TestStack(),
  label = 'web-journeys',
): Promise<JourneyLibrary> {
  const user = await stack.createUser(label);
  const mac = new SimDevice(stack, 'Studio Mac', 'mac');
  const account = await mac.install.signInWithPassword(user.email, user.password);
  const ids: Record<string, string> = {};

  // Collections, the parents first.
  for (const [i, [name, , parent]] of COLLECTIONS.entries()) {
    ids[name] = uuid7();
    await account.write('collections', ids[name], {
      name,
      sort_key: String.fromCharCode(66 + i),
      parent_id: parent ? ids[parent] : null,
    });
  }

  // Items: every kind, a few with pictures, most without (as most saved things are here).
  const items: string[] = [];
  let n = 0;
  for (const [type, count] of KINDS) {
    for (let k = 0; k < count; k++, n++) {
      const id = uuid7();
      const title = `${ADJECTIVES[n % ADJECTIVES.length]} ${NOUNS[(n * 7) % NOUNS.length]} ${n + 1}`;
      const fields: Record<string, unknown> = { type, title };
      if (type !== 'note' && type !== 'image') {
        fields.source_url = `https://shop${n % 5}.example.com/${type}/${n}`;
        fields.source_domain = `shop${n % 5}.example.com`;
        fields.preview_checked_at = '2026-11-01T09:00:00.000Z';
      }
      if (type === 'image') {
        fields.source_url = `https://images.example.com/${n}`;
        fields.source_domain = 'images.example.com';
      }
      await account.write('items', id, fields);
      if (type === 'note') await account.editNote(id, `${title}: a line or two of notes.`);
      if (type === 'product')
        await account.write('product_details', id, {
          site: 'generic',
          price: `${(n % 90) + 10}.00`,
          currency: 'USD',
          shop: `Shop ${n % 5}`,
        });
      items.push(id);
    }
  }
  // Pictures on the first 24 pictures and the first 8 products (small, so the seed stays quick).
  const images = items.slice(118, 200);
  const products = items.slice(0, 118);
  for (const [i, id] of images.slice(0, 24).entries())
    await image(account, id, 300 + (i % 3) * 90, 360 - (i % 4) * 50, (i * 37) % 360, i + 1, true);
  for (const [i, id] of products.slice(0, 8).entries())
    await image(account, id, 320, 320, (i * 53) % 360, 40 + i, true, productPhoto);

  // Memberships in the collections' sizes; the pictured items first, so pages have pictures, and
  // Workshop (the page the journeys use most) first of all.
  const pictured = [...images.slice(0, 24), ...products.slice(0, 8)];
  const rest = items.filter((id) => !pictured.includes(id));
  const pool = [...pictured, ...rest];
  let at = 0;
  const order = [...COLLECTIONS].sort((a, b) =>
    a[0] === 'Workshop' ? -1 : b[0] === 'Workshop' ? 1 : 0,
  );
  for (const [name, size] of order) {
    for (let k = 0; k < size; k++)
      await account.addToCollection(pool[(at + k) % pool.length], ids[name]);
    at += size;
  }
  ids.firstCard = pool[0];

  // Two stacks: four pictures with a cover, three products without.
  const covered = uuid7();
  await account.write('stacks', covered, { origin: 'manual', name: 'Shelf pictures' });
  for (const [i, id] of images.slice(30, 34).entries())
    await account.write('items', id, { stack_id: covered, stack_key: 'FGHI'[i] });
  await account.write('stacks', covered, { cover_item_id: images[32] });
  const plain = uuid7();
  await account.write('stacks', plain, { origin: 'manual', name: 'Three bins' });
  for (const [i, id] of products.slice(40, 43).entries())
    await account.write('items', id, { stack_id: plain, stack_key: 'FGH'[i] });
  ids.stack = covered;

  // Workshop's page: the whiteboard, then To Do, Notes and Shelf ideas.
  const page = ids.Workshop;
  const board = uuid7();
  const todo = uuid7();
  const notes = uuid7();
  const shelf = uuid7();
  Object.assign(ids, { board, todo, notes, shelf });
  const blocks: [string, Record<string, unknown>][] = [
    [pageBlockId(page), { parent_id: null, kind: 'page', sort_key: null, block_props: {} }],
    [
      board,
      {
        parent_id: null,
        kind: 'board',
        sort_key: 'zt',
        block_props: { title: 'Workshop plan', height: 480 },
      },
    ],
    [todo, { parent_id: null, kind: 'tab', sort_key: 'V', block_props: { name: 'To Do' } }],
    [notes, { parent_id: null, kind: 'tab', sort_key: 'l', block_props: { name: 'Notes' } }],
    [shelf, { parent_id: null, kind: 'tab', sort_key: 't', block_props: { name: 'Shelf ideas' } }],
  ];
  // Sort keys as the app makes them: base-62 digits, never ending in "0" (core/sortKey.ts).
  const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const key = (i: number) => `a${DIGITS[i + 1]}`;
  const text = (parent: string, sortKey: string, props: Record<string, unknown>) =>
    blocks.push([
      uuid7(),
      { parent_id: parent, kind: 'text', sort_key: sortKey, block_props: props },
    ]);
  text(todo, key(0), { style: 'title', doc: doc('This week in the workshop') });
  for (const [i, t] of TODOS.entries())
    text(todo, key(i + 1), { style: 'todo', checked: i === 0, doc: doc(t) });
  let line = 0;
  for (const [s, section] of NOTES_SECTIONS.entries()) {
    if (s > 0) text(notes, key(line++), { doc: doc('') });
    // A heading, or a short bold line over its list, as the user's own notes are written.
    text(notes, key(line++), {
      style: section.heading ? 'heading' : 'body',
      doc: doc(section.head, !section.heading),
    });
    for (const b of section.bullets) text(notes, key(line++), { style: 'bullet', doc: doc(b) });
  }
  // Shelf ideas: its bullets tie on one sort key, so the order shown is their ids' (as made).
  text(shelf, 'V', { style: 'body', doc: doc('Shelves for the hall cupboard') });
  for (const t of SHELF) text(shelf, 'l', { style: 'bullet', doc: doc(t) });
  // The whiteboard: six groups in two rows of three, and loose notes under them.
  let z = 0;
  for (const [g, group] of BOARD_GROUPS.entries()) {
    const x0 = 40 + (g % 3) * 380;
    const y0 = 40 + Math.floor(g / 3) * 200;
    for (const [i, t] of group.entries()) {
      const el = textElement(`seed-${g}-${i}`, t, x0 + (i ? 10 : 0), y0 + i * 36, key(z++));
      blocks.push([
        nodeId(board, el.id),
        { parent_id: board, kind: 'node', sort_key: el.index, block_props: { el } },
      ]);
    }
  }
  for (const [i, t] of BOARD_LOOSE.entries()) {
    const el = textElement(
      `seed-loose-${i}`,
      t,
      40 + (i % 3) * 380,
      470 + Math.floor(i / 3) * 60,
      key(z++),
    );
    blocks.push([
      nodeId(board, el.id),
      { parent_id: board, kind: 'node', sort_key: el.index, block_props: { el } },
    ]);
  }
  for (const [id, fields] of blocks)
    await account.write('page_blocks', id, { collection_id: page, ...fields });

  // Flat's page: rows of 1, 2 and 8 cards. The lone card is a portrait picture with words.
  const parent = ids.Flat;
  const lone = uuid7();
  await account.write('items', lone, {
    type: 'image',
    title: 'Pegboard wall, finished',
    source_url: 'https://images.example.com/pegboard',
    source_domain: 'images.example.com',
  });
  await account.editNote(lone, 'The wall above the bench, every tool on its own hook.');
  await image(account, lone, 600, 900, 30, 77, true, picture);
  await account.addToCollection(lone, parent);
  ids.lone = lone;
  const rows: [string, string, string[]][] = [
    ['Projects', 'V', [lone]],
    ['Pairs', 'l', images.slice(1, 3)],
    ['Moodboard', 't', images.slice(3, 11)],
  ];
  await account.write('page_blocks', pageBlockId(parent), {
    collection_id: parent,
    parent_id: null,
    kind: 'page',
    sort_key: null,
    block_props: {},
  });
  for (const [title, sortKey, members] of rows) {
    const row = uuid7();
    ids[`row:${title}`] = row;
    await account.write('page_blocks', row, {
      collection_id: parent,
      parent_id: null,
      kind: 'row',
      sort_key: sortKey,
      block_props: { title, layout: 'row' },
    });
    for (const [i, item] of members.entries()) {
      if (item !== lone) await account.addToCollection(item, parent);
      await account.write('collection_places', placeId(parent, item), {
        collection_id: parent,
        item_id: item,
        block_id: row,
        sort_key: String.fromCharCode(70 + i),
      });
    }
  }

  await account.sync();
  await account.upload();
  await account.sync();
  return { user, mac, account, ids, page, board, parent };
}

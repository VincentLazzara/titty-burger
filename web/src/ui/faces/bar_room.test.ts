// vitest:bar_room (round 3, v1-cards; V1a, V1b): on every face and look, at widths 120 to 480,
// the hover bar's box meets no words, the select circle or the saved date, and sits on no
// picture's edge: fully inside a picture, clear of its edges, or clear of it altogether (±4 px;
// the faces keep 8). The select circle and the saved date keep off picture edges the same way.
// The user's crop (2026-12-01) was the bar's end on a hero picture's rounded corner: Corners put
// every control at a fixed 8 px, and the site faces inset their picture by exactly 8 px, so the
// edges lay on each other. The tears investigation found the rest over 201 cards: the bar on a
// poster's and a tile's edge, over the select circle of short glass cards, over words on notepads,
// placards and covers, and over a fact on a flipped back.
//
// The boxes come from the layout (faceLayout's barBox, corner and controls; cardBoxes' pictures
// and words, as each face draws them); e2e:web_card_tears measures the same rule in the browser.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { asset, item } from './card_test_kit';
import { FACES, type CaptionStyle, type FaceId } from './ids';
import {
  BACK,
  backFacts,
  CARD_BAR,
  cardBoxes,
  faceLayout,
  type FaceLayout,
  type Rect,
} from './layout';

const NEAR = 4;
const WIDTHS = Array.from({ length: 19 }, (_, i) => 120 + i * 20);

const grow = (r: Rect, n: number): Rect => ({
  x: r.x - n,
  y: r.y - n,
  w: r.w + 2 * n,
  h: r.h + 2 * n,
});
const meets = (a: Rect, b: Rect) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 &&
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0;
const inside = (a: Rect, b: Rect) =>
  a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
const fmt = (r: Rect) => [r.x, r.y, r.x + r.w, r.y + r.h].map((v) => Math.round(v)).join(',');

/**
 * `c` keeps off picture `p`'s edges: fully inside it, `NEAR` px from every edge that is not the
 * card's own (the frame clips there), or `NEAR` px clear of it.
 */
function offEdges(c: Rect, p: Rect, frame: Rect): boolean {
  const onFrame = {
    l: Math.abs(p.x - frame.x) < 0.5,
    t: Math.abs(p.y - frame.y) < 0.5,
    r: Math.abs(p.x + p.w - frame.x - frame.w) < 0.5,
    b: Math.abs(p.y + p.h - frame.y - frame.h) < 0.5,
  };
  const big = 1e6;
  const shrunk = {
    x: onFrame.l ? -big : p.x + NEAR,
    y: onFrame.t ? -big : p.y + NEAR,
    w: 0,
    h: 0,
  };
  shrunk.w = (onFrame.r ? big : p.x + p.w - NEAR) - shrunk.x;
  shrunk.h = (onFrame.b ? big : p.y + p.h - NEAR) - shrunk.y;
  return inside(c, shrunk) || !meets(c, grow(p, NEAR));
}

/** Everything wrong with a layout's controls. */
function problems(L: FaceLayout, width: number): string[] {
  const B = cardBoxes(L, width);
  const out: string[] = [];
  if (!inside(B.bar, B.frame)) out.push(`bar ${fmt(B.bar)} leaves the card ${fmt(B.frame)}`);
  const near = grow(B.bar, NEAR);
  for (const w of B.words) if (meets(near, w)) out.push(`bar ${fmt(B.bar)} meets words ${fmt(w)}`);
  if (meets(near, B.select)) out.push(`bar ${fmt(B.bar)} meets the select circle ${fmt(B.select)}`);
  if (B.saved && meets(near, B.saved))
    out.push(`bar ${fmt(B.bar)} meets the saved date ${fmt(B.saved)}`);
  for (const p of B.pictures) {
    if (!offEdges(B.bar, p, B.frame)) out.push(`bar ${fmt(B.bar)} on picture edge ${fmt(p)}`);
    if (!offEdges(B.select, p, B.frame))
      out.push(`select circle ${fmt(B.select)} on picture edge ${fmt(p)}`);
    if (!offEdges(B.corner, p, B.frame))
      out.push(`corner row ${fmt(B.corner)} on picture edge ${fmt(p)}`);
    if (B.saved && !offEdges(B.saved, p, B.frame))
      out.push(`saved date ${fmt(B.saved)} on picture edge ${fmt(p)}`);
  }
  return out;
}

const page = (fields: Partial<Row> = {}) =>
  item({
    id: 'page',
    type: 'bookmark',
    title: 'Chromatic: visual testing for Storybook, a long title over two lines',
    source_url: 'https://www.chromatic.com/',
    source_domain: 'chromatic.com',
    source_site_name: 'Chromatic',
    source_description: 'Catch visual bugs before they ship, and keep every pixel crisp across.',
    ...fields,
  });

/** A card per face and look: [name, item, assets, face, caption]. */
type Case = [string, Row, Row[], FaceId | undefined, CaptionStyle | undefined];
const picture = asset('original', { width: 1200, height: 900 });
const wide = asset('original', { width: 2400, height: 900 });
const icon = asset('icon', { width: 180, height: 180, mime: 'image/png' });
const SITE_LOOKS: Case[] = [
  ['site:hero', page(), [asset('preview', { width: 1200, height: 630 }), icon], 'site', undefined],
  [
    'site:video',
    page({ source_url: 'https://www.youtube.com/watch?v=x', source_facts: { duration: 600 } }),
    [asset('preview', { width: 1280, height: 720 })],
    'site',
    undefined,
  ],
  [
    'site:screenshot',
    page(),
    [asset('screenshot', { width: 1600, height: 2400 }), icon],
    'site',
    undefined,
  ],
  ['site:tile', page(), [icon], 'site', undefined],
  ['site:poster', page(), [asset('preview', { width: 600, height: 820 })], 'site', undefined],
  [
    'site:avatar',
    page({ source_url: 'https://x.com/adalin', source_domain: 'x.com' }),
    [asset('preview', { width: 400, height: 400 })],
    'site',
    undefined,
  ],
  ['site:cover', page(), [], 'site', undefined],
  [
    'reading',
    page({ type: 'article', source_kind: 'article', source_author: 'Mara Quist' }),
    [asset('preview', { width: 1200, height: 800 })],
    'site',
    undefined,
  ],
  [
    'book',
    page({ source_kind: 'book', source_author: 'Mara Quist' }),
    [asset('preview', { width: 600, height: 900 })],
    'site',
    undefined,
  ],
  [
    'poster',
    page({ source_kind: 'movie' }),
    [asset('preview', { width: 600, height: 900 })],
    'site',
    undefined,
  ],
  [
    'recipe',
    page({ source_kind: 'recipe' }),
    [asset('preview', { width: 1200, height: 800 })],
    'site',
    undefined,
  ],
];

const image = item({ id: 'img', type: 'image', title: 'Pale kitchen, morning light' });
const note = item({
  id: 'note',
  type: 'note',
  title: 'Shelf brackets',
  body_md: 'Measure the wall twice\nBrass, not steel\nTwo per span of 80 cm\nAsk about the oak',
});
const idea = item({
  id: 'idea',
  type: 'text',
  body_md: 'Light is the first thing a room says to you, and the last thing it forgets.',
  source_title: 'Notes on interiors',
});
const file = item({ id: 'file', type: 'file', title: 'Shelf plan.pdf' });
const product = item({ id: 'prod', type: 'product', title: 'Linen curtain, oat' });
const lot = item({ id: 'lot', type: 'auction', title: 'Brass table lamp, pair' });

const BY_FACE: Case[] = [
  ...FACES.image.flatMap((face): Case[] =>
    (['plain', 'glass', 'placard', 'sticky'] as CaptionStyle[]).map((cap) => [
      `image ${face} ${cap}`,
      image,
      [picture],
      face,
      cap,
    ]),
  ),
  ['image glass wide', image, [wide], 'glass', 'glass'],
  ...FACES.note.map((face): Case => [`note ${face}`, note, [], face, undefined]),
  ...FACES.text.map((face): Case => [`text ${face}`, idea, [], face, undefined]),
  ...FACES.file.map((face): Case => [`file ${face}`, file, [], face, undefined]),
  ...FACES.product.map((face): Case => [`product ${face}`, product, [picture], face, undefined]),
  ...FACES.lot.map((face): Case => [`lot ${face}`, lot, [picture], face, undefined]),
  ['link placard', page(), [asset('preview', { width: 1200, height: 630 })], 'placard', undefined],
  ['link placard words', page(), [], 'placard', undefined],
  [
    'link postcard',
    page(),
    [asset('preview', { width: 1200, height: 630 })],
    'postcard',
    undefined,
  ],
  ['link editorial', page(), [], 'editorial', undefined],
  ['link glass', page(), [asset('preview', { width: 1200, height: 630 })], 'glass', undefined],
];

describe('the hover bar has room on every face (bar_room)', () => {
  for (const [name, row, assets, face, caption] of [...SITE_LOOKS, ...BY_FACE]) {
    it(name, () => {
      const all: string[] = [];
      for (const width of WIDTHS) {
        const L = faceLayout(row, assets, width, { face, caption });
        for (const p of problems(L, width)) all.push(`${width}: ${p}`);
      }
      expect(all).toEqual([]);
    });
  }

  it('the flipped back keeps the bar’s room under its facts; the bar docks at its foot', () => {
    const all: string[] = [];
    for (const [name, row, assets, face, caption] of [...SITE_LOOKS, ...BY_FACE]) {
      for (const width of WIDTHS) {
        const L = faceLayout(row, assets, width, { face, caption });
        if (!L.flips) continue;
        // Card.tsx Corners: while the back shows, the bar is 8 px from the card's right and foot.
        const bar = {
          x: width - CARD_BAR.inset - L.barBox.width,
          y: L.height - CARD_BAR.inset - CARD_BAR.height,
          w: L.barBox.width,
          h: CARD_BAR.height,
        };
        const facts = backFacts(L.height, true, true);
        const words = { x: BACK.pad, y: BACK.pad, w: width - 2 * BACK.pad, h: facts.height };
        if (meets(grow(bar, NEAR), words)) all.push(`${name} ${width}: bar meets the back's facts`);
      }
    }
    expect(all).toEqual([]);
  });

  it('the site looks are the ones asked for', () => {
    for (const [name, row, assets] of SITE_LOOKS) {
      const L = faceLayout(row, assets, 260, { face: 'site' });
      const got = L.face === 'site' ? `site:${L.site!.look}` : L.face;
      expect(got).toBe(name);
    }
  });
});

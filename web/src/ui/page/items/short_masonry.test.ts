// vitest:short_masonry (round 2, 2026-11-29, the user: "other stuff should resize too to optimal
// layout"): "Everything else" draws the library's own cards in masonry, and with fewer cards than
// columns it left the other columns empty (the user's "3D Printing Ideas": three notes and a
// fourth column of nothing). The cards share the row in fewer, wider columns: a note's card is as
// tall as its words at its new width; a lone picture is a feature card (its card whole, its words
// beside it); a masonry with a card for every column is as it was. A natural masonry row of tiles
// sizes a note to its words at the width it gets, too.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { cardHeight } from '@/ui/library/Card';
import { fieldGeometry, restLook } from './geometry';
import { tilePaperFrame } from './Tile';

const item = (id: string, fields: Partial<Row>): Row =>
  ({
    id,
    type: 'note',
    title: null,
    body_md: null,
    source_url: null,
    source_domain: null,
    cover_asset_id: null,
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    created_at: '2026-11-07T00:00:00Z',
    ...fields,
  }) as Row;

const note = (id: string, title: string) =>
  item(id, { title, body_md: `${title.toLowerCase()}, and a line more to wrap.` });
const notes = [
  note('n1', 'Juliett Doing Hand Thing'),
  note('n2', 'Emilia Clarke Getting Out of Tub'),
  note('n3', 'Circular Trim Around Ceiling Lights'),
];

const picture = (id: string, w: number, h: number): [Row, Row[]] => [
  item(id, { type: 'image', title: `Photo ${id}`, cover_asset_id: `${id}-original` }),
  [
    {
      id: `${id}-original`,
      item_id: id,
      role: 'original',
      state: 'uploaded',
      deleted_at: null,
      mime: 'image/jpeg',
      sha256: 'a'.repeat(64),
      width: w,
      height: h,
    } as Row,
  ],
];

const right = (boxes: { x: number; w: number }[]) => Math.max(...boxes.map((b) => b.x + b.w));

describe('"Everything else" in masonry with fewer cards than columns', () => {
  it.each([
    [3, 930],
    [3, 1100],
    [2, 700],
  ])('fills %i notes at %i px, each as tall as its words', (n, width) => {
    const list = notes.slice(0, n);
    const g = fieldGeometry(list, restLook('masonry', 2), width, new Map());
    expect(g.boxes.every((b) => b.y === 0)).toBe(true);
    expect(right(g.boxes)).toBe(width);
    const widths = g.boxes.map((b) => b.w);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    // Each card is drawn at its natural height for its width: its words laid out again.
    g.boxes.forEach((b, i) => expect(b.h).toBe(cardHeight(list[i], undefined, b.w)));
    expect(g.height).toBe(Math.max(...g.boxes.map((b) => b.h)));
  });

  it('draws a lone photo as a feature card: its card whole, its words beside it', () => {
    const [photo, assets] = picture('p1', 900, 1200);
    const g = fieldGeometry([photo], restLook('masonry', 2), 1100, new Map([['p1', assets]]));
    const [b] = g.boxes;
    expect(b).toMatchObject({ x: 0, y: 0, w: 1100 });
    expect(b.mw).toBeDefined();
    // The card at its own size for that width, uncropped.
    expect(b.h).toBe(cardHeight(photo, assets, b.mw!));
    expect(b.mw!).toBeLessThan(1100 * 0.6);
  });

  it('never draws a lone note as a feature card: its card has words of its own', () => {
    const g = fieldGeometry([notes[0]], restLook('masonry', 2), 1100, new Map());
    expect(g.boxes[0].mw).toBeUndefined();
    expect(g.boxes[0].w).toBeGreaterThan(300);
  });

  it('leaves a masonry with a card for every column as it was', () => {
    const many = [...notes, note('n4', 'Four'), note('n5', 'Five'), note('n6', 'Six')];
    const g = fieldGeometry(many, restLook('masonry', 2), 930, new Map());
    expect(new Set(g.boxes.map((b) => b.w)).size).toBe(1);
    expect(g.boxes[0].w).toBeLessThan(240);
  });
});

describe('a natural masonry row of tiles with fewer tiles than columns', () => {
  it('sizes a note to its words at the width it gets', () => {
    const g = fieldGeometry(
      notes.slice(0, 2),
      { layout: 'masonry', size: 2, aspect: 'natural', captions: false },
      700,
      new Map(),
    );
    expect(right(g.boxes)).toBe(700);
    g.boxes.forEach((b, i) =>
      expect(b.mh).toBe(Math.max(tilePaperFrame(notes[i], b.w, true), Math.round(b.w / 4))),
    );
  });
});

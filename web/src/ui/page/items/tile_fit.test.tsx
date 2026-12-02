// @vitest-environment jsdom
// vitest:tile_fit (phase-9 visual QA): cards are as tall as what they hold, and nothing on a card
// or a block covers its words. A note or quote in a masonry row of a collection page is as tall
// as the words its tile shows at that width (tilePaperFrame: the tile's own type and padding, and
// room at the foot for the hover bar), not a square or the library's larger paper; the library's quote card has
// room for every line it shows (its parts add up to its frame at each density, for one to four
// lines); a bento tile's catalog caption takes a second line for a long name where the plate
// keeps enough of the picture; and on a phone the row's header keeps clear of the block's handle
// and menu, which sit in its top right corner there.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DENSITY_WIDTHS } from '@/prefs/prefs';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { faceLayout, PLACARD } from '@/ui/faces';
import { CARD_BAR, CATALOG, Card, cardHeight } from '@/ui/library/Card';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { fieldGeometry, fitsPaperToWords } from './geometry';
import {
  bentoCaption,
  CATALOG_TILE_CAPTION,
  CATALOG_TILE_CAPTION_TWO,
  CATALOG_TILE_NAME_TWO,
  PAPER_PAD,
  SELECT_CORNER,
  Tile,
  TILE_CAPTION,
  TILE_PAPER,
  type TileProps,
  tilePaperFrame,
} from './Tile';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => null }));
vi.mock('@/data/previews', () => ({ usePreviews: () => null, usePreviewState: () => null }));

const css = readFileSync(join(import.meta.dirname, '../../../styles.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.cb([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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

const photo = item('i1', { type: 'image', title: 'Tram 28', cover_asset_id: 'i1-original' });
const ASSETS = new Map<string, Row[]>([
  [
    'i1',
    [
      {
        id: 'i1-original',
        item_id: 'i1',
        role: 'original',
        state: 'uploaded',
        deleted_at: null,
        mime: 'image/png',
        sha256: 'a'.repeat(64),
        width: 1200,
        height: 800,
      } as Row,
    ],
  ],
]);

describe('a note or quote in a masonry row (Q3)', () => {
  const packing = item('n1', { title: 'Packing list', body_md: 'socks chargers the good camera' });
  const quote = item('q1', {
    type: 'text',
    title: 'Notes on interiors',
    body_md: 'Light is the first thing a room says to you.',
  });
  const items = [packing, quote, photo];

  it.each([0, 2, 4])('is as tall as the words its tile shows (size %i)', (size) => {
    for (const captions of [false, true]) {
      const g = fieldGeometry(
        items,
        { layout: 'masonry', size, aspect: 'natural', captions },
        900,
        ASSETS,
      );
      for (const paper of [packing, quote]) {
        const box = g.boxes.find((b) => b.id === paper.id)!;
        // With a caption under it the title is the caption's, so the tile shows no heading.
        // (A box is never wider than four times its height: layouts.ts caps the proportion.)
        expect(box.mh).toBe(
          Math.max(tilePaperFrame(paper, box.w, !captions), Math.round(box.w / 4)),
        );
        expect(box.h - box.mh).toBe(captions ? TILE_CAPTION : 0);
        // Never more than the library's card, whose paper and larger type take more room.
        expect(box.mh).toBeLessThanOrEqual(cardHeight(paper, [], box.w));
      }
      // The quote: its padding, its heading (none under a caption; one line, which holds the
      // select circle's float), two lines at most at this width, and the bar's room.
      const q = g.boxes.find((b) => b.id === quote.id)!;
      if (size >= 2) {
        const float = SELECT_CORNER.inset + SELECT_CORNER.size - PAPER_PAD.y;
        const heading = captions
          ? 0
          : Math.max(TILE_PAPER.headingLine, float) + TILE_PAPER.headingGap;
        expect(q.mh).toBeLessThanOrEqual(
          Math.max(
            2 * PAPER_PAD.y + heading + 2 * TILE_PAPER.quoteLine + TILE_PAPER.foot + 1,
            Math.round(q.w / 4),
          ),
        );
      }
      // A heading and a line of words is far shorter than the square box it had.
      const note = g.boxes.find((b) => b.id === packing.id)!;
      if (size >= 2) expect(note.mh).toBeLessThan(note.w * 0.75);
      // A picture keeps its own proportions. With fewer cards than columns (sizes 0 and 2 at
      // 900 px; round 2, layouts.ts shortColumns) the line fills the row: past 1.25× the picture
      // keeps its height and is cropped wider, never past 2:1, never narrower than itself.
      const pic = g.boxes.find((b) => b.id === 'i1')!;
      if (size === 4) expect(pic.mh).toBe(Math.round(pic.w / 1.5));
      else {
        expect(pic.w / pic.mh).toBeGreaterThanOrEqual(1.49);
        expect(pic.w / pic.mh).toBeLessThanOrEqual(2.01);
      }
    }
  });

  it('keeps the row’s fixed shape when it asks for one', () => {
    const g = fieldGeometry(
      items,
      { layout: 'masonry', size: 2, aspect: 'square', captions: false },
      900,
      ASSETS,
    );
    for (const b of g.boxes) expect(b.mh).toBe(b.w);
  });
});

/** Draws `node` with the app and library a card needs. */
function inApp(node: ReactNode) {
  const app = {
    account: { write: vi.fn() },
    cache: { url: vi.fn(() => Promise.resolve('blob:x')) },
    library: {
      assets: new Map(),
      products: new Map(),
      auctions: new Map(),
      index: {
        collections: [],
        memberships: new Map(),
        reading: new Map(),
        transcripts: new Map(),
      },
    },
    organize: { setFavorite: vi.fn() },
    notify: vi.fn(),
    online: true,
    prefs: { collections: {} },
  } as unknown as AppState;
  return render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
        <TipProvider>{node}</TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
}

/** A row tile of `item`, `width` by `media` px (no caption under it unless `height` says so). */
function drawTile(item: Row, props: Partial<TileProps> & { width: number; media: number }) {
  return inApp(
    <Tile
      item={item}
      height={props.media}
      variant="tile"
      captions={false}
      selected={false}
      onPointer={() => {}}
      onOpen={() => {}}
      {...props}
    />,
  );
}

describe('a tile too small for full-size words and the hover bar (phase-10 R1)', () => {
  const packing = item('n1', {
    title: 'Packing list',
    body_md: 'socks chargers the good camera and the long cable for the train',
  });
  const short = item('n2', { body_md: 'socks' });
  const compact = (root: HTMLElement) => root.querySelector('[class*="text-[8px]"]') !== null;
  const bar = (root: HTMLElement) => root.querySelector('[data-card-bar]');

  it('keeps a short, wide bento slot compact, with no hover bar over a note’s words', () => {
    // A phone's bento at size 0: a 2x1 slot of 75 px cells, 164 by 75 px.
    const { container } = drawTile(packing, {
      width: 164,
      media: 75,
      variant: 'bento',
      captions: true,
    });
    expect(compact(container)).toBe(true);
    expect(bar(container)).toBeNull();
  });

  it('keeps a short tile of a fixed shape compact', () => {
    const { container } = drawTile(packing, { width: 200, media: 80 });
    expect(compact(container)).toBe(true);
    expect(bar(container)).toBeNull();
  });

  it('draws a note full size where the row sizes its tile to its words', () => {
    const width = 150;
    const media = tilePaperFrame(short, width, true);
    expect(media).toBeLessThan(96);
    const { container } = drawTile(short, { width, media, fitted: true });
    expect(compact(container)).toBe(false);
    expect(bar(container)).not.toBeNull();
  });

  it('sizes a note’s tile to its words in a natural masonry row only', () => {
    const look = { layout: 'masonry', size: 2, aspect: 'natural', captions: false } as const;
    expect(fitsPaperToWords(look)).toBe(true);
    expect(fitsPaperToWords({ ...look, captions: true })).toBe(true);
    expect(fitsPaperToWords({ ...look, aspect: 'square' })).toBe(false);
    expect(fitsPaperToWords({ ...look, layout: 'bento' })).toBe(false);
    expect(fitsPaperToWords({ ...look, layout: 'grid' })).toBe(false);
    // "Everything else" draws the library's own cards.
    expect(fitsPaperToWords({ ...look, libraryCards: true })).toBe(false);
  });
});

describe('a note in a natural masonry row with products (phase-10 R2)', () => {
  const note = item('n1', {
    title: 'Packing list',
    body_md:
      'Socks, chargers, the good camera, the long cable for the train, two books for the ' +
      'flight, a scarf for the evenings by the river, and the little brass key.',
  });
  const lamp = item('p1', { type: 'product', title: 'Linen curtain' });

  it.each([0, 2, 4])(
    'is as tall as its words on the inset plate its card draws them on (size %i)',
    (size) => {
      const g = fieldGeometry(
        [note, lamp],
        { layout: 'masonry', size, aspect: 'natural', captions: true },
        900,
        new Map(),
      );
      const box = g.boxes.find((b) => b.id === note.id)!;
      // The row keeps the products' caption under every tile: the note is a card (CardTile)
      // whose face sits on a plate inset on both sides and at the top, without a heading.
      expect(box.h - box.mh).toBeGreaterThanOrEqual(CATALOG_TILE_CAPTION);
      expect(box.mh).toBe(
        Math.max(
          tilePaperFrame(note, box.w - 2 * CATALOG.inset, false) + CATALOG.inset,
          Math.round(box.w / 4),
        ),
      );
    },
  );

  it('keeps the plain tile’s height in a row without products', () => {
    const g = fieldGeometry(
      [note, photo],
      { layout: 'masonry', size: 2, aspect: 'natural', captions: true },
      900,
      ASSETS,
    );
    const box = g.boxes.find((b) => b.id === note.id)!;
    expect(box.mh).toBe(Math.max(tilePaperFrame(note, box.w, false), Math.round(box.w / 4)));
  });
});

describe('the select circle’s corner beside a note’s first lines (phase-10 R3)', () => {
  const W = 164;
  const inner = W - 2 * PAPER_PAD.x;
  // The float TileFace keeps for the circle (top right, inside the padding).
  const floatH = SELECT_CORNER.inset + SELECT_CORNER.size - PAPER_PAD.y;
  const floatW = SELECT_CORNER.inset + SELECT_CORNER.size + 2 - PAPER_PAD.x;
  /** Lines `chars` characters take at `perLine` a line, the first `spans` of them `corner` short. */
  const fill = (chars: number, perLine: number, corner: number, spans: number) => {
    let n = 0;
    for (let left = chars; left > 0; n++) left -= perLine - (n < spans ? corner : 0);
    return Math.max(1, n);
  };
  const frame = (heading: number, lines: number, line: number) =>
    Math.ceil(2 * PAPER_PAD.y + heading + lines * line + TILE_PAPER.foot);

  it('narrows each line of a note’s text the float reaches', () => {
    // The float is taller than a line of a note: it narrows the second line too.
    const spans = Math.ceil(floatH / TILE_PAPER.noteLine);
    expect(spans).toBe(2);
    const perLine = Math.floor(inner / TILE_PAPER.charNote);
    const corner = Math.ceil(floatW / TILE_PAPER.charNote);
    // Two lines hold it with one line narrowed, not with two.
    const chars = 2 * perLine - corner;
    const lines = fill(chars, perLine, corner, spans);
    expect(lines).toBe(3);
    const note = item('n', { body_md: 'x'.repeat(chars) });
    expect(tilePaperFrame(note, W, false)).toBe(frame(0, lines, TILE_PAPER.noteLine));
  });

  it('narrows a quote’s first line only, by the width of its own characters', () => {
    expect(Math.ceil(floatH / TILE_PAPER.quoteLine)).toBe(1);
    const perLine = Math.floor(inner / TILE_PAPER.charQuote);
    const corner = Math.ceil(floatW / TILE_PAPER.charQuote);
    const chars = 2 * perLine - corner;
    expect(fill(chars, perLine, corner, 1)).toBe(2);
    const quote = item('q', { type: 'text', body_md: 'x'.repeat(chars) });
    expect(tilePaperFrame(quote, W, false)).toBe(frame(0, 2, TILE_PAPER.quoteLine));
  });

  it('narrows the heading’s lines where the float sits in it, and the heading is at least as tall as the float', () => {
    const perLine = Math.floor(inner / TILE_PAPER.charHeading);
    const corner = Math.ceil(floatW / TILE_PAPER.charHeading);
    const gap = TILE_PAPER.headingGap;
    // A title one line holds without the corner, but not beside it, takes two.
    const long = item('n', { title: 'x'.repeat(perLine - corner + 1), body_md: 'socks' });
    expect(tilePaperFrame(long, W, true)).toBe(
      frame(2 * TILE_PAPER.headingLine + gap, 1, TILE_PAPER.noteLine),
    );
    // The text under a heading keeps its full width.
    const words = item('n', {
      title: 'Packing',
      body_md: 'x'.repeat(Math.floor(inner / TILE_PAPER.charNote)),
    });
    // A one-line heading holds the float, which is taller than its line.
    expect(floatH).toBeGreaterThan(TILE_PAPER.headingLine);
    expect(tilePaperFrame(words, W, true)).toBe(frame(floatH + gap, 1, TILE_PAPER.noteLine));
  });
});

describe('the hover bar on a narrow tile (phase-10 QA 1)', () => {
  const link = item('l1', {
    type: 'bookmark',
    title: 'How to light a small room',
    source_url: 'https://interiors.example.org/light',
    source_domain: 'interiors.example.org',
  });

  it('sits above a bento tile’s caption, never over its words', () => {
    const { container } = drawTile(link, {
      width: 155,
      media: 155,
      variant: 'bento',
      captions: true,
    });
    const caption = container.querySelector<HTMLElement>('[data-overlay-caption]')!;
    expect(caption.textContent).toContain('How to light a small room');
    const bar = container.querySelector<HTMLElement>('[data-card-bar]')!;
    // It rides on the top edge of the caption's words, however many lines they take.
    const words = bar.parentElement!;
    expect(caption.contains(words)).toBe(true);
    expect(words.className).toMatch(/\brelative\b/);
    expect(words.textContent).toContain('How to light a small room');
    expect(bar.className).toMatch(/\bbottom-full\b/);
    expect(bar.className).not.toMatch(/\bbottom-2\b/);
  });

  it('sits above a tile’s site pill, never over it', () => {
    const { container } = drawTile(link, { width: 155, media: 155 });
    const pill = container.querySelector<HTMLElement>('[data-site-pill]')!;
    expect(pill.textContent).toContain('interiors.example.org');
    const bottom = parseFloat(getComputedStyle(pill).bottom || '8') || 8;
    const height = parseFloat(pill.style.height);
    expect(height).toBeGreaterThan(0);
    const bar = container.querySelector<HTMLElement>('[data-card-bar]')!;
    expect(bar.className).not.toMatch(/\bbottom-2\b/);
    expect(parseFloat(bar.style.bottom)).toBeGreaterThanOrEqual(bottom + height + 4);
  });

  it('keeps its corner where the tile has no words at its foot', () => {
    const { container } = drawTile(photo, { width: 155, media: 155 });
    const bar = container.querySelector<HTMLElement>('[data-card-bar]')!;
    expect(bar.className).toMatch(/\bbottom-2\b/);
  });
});

describe('the library’s quote card (Q2; a placard since WP-10.22)', () => {
  function draw(quote: Row, width: number) {
    const height = cardHeight(quote, [], width);
    return inApp(
      <Card
        item={quote}
        width={width}
        height={height}
        selected={false}
        onPointer={() => {}}
        onOpen={() => {}}
      />,
    );
  }
  const px = (v: string) => parseFloat(v || '0') || 0;

  it.each(DENSITY_WIDTHS.map((w) => [w]))(
    'holds one to four lines whole at %i px: its parts add up to its frame',
    (width) => {
      for (let n = 1; n <= 4; n++) {
        const quote = item(`q${n}`, { type: 'text', body_md: 'word '.repeat(n * 9) });
        const layout = faceLayout(quote, [], width);
        const { container, unmount } = draw(quote, width);
        const frame = container.querySelector<HTMLElement>('.card-frame')!;
        const title = container.querySelector<HTMLElement>('.face-placard-title')!;
        // Every line it counted is whole: the block is that many lines tall and clamps to them.
        expect(px(title.style.height)).toBe(layout.titleLines * PLACARD.title);
        expect(title.style.webkitLineClamp).toBe(String(layout.titleLines));
        const body = title.parentElement!;
        let used = px(body.style.paddingTop);
        for (const part of body.children) {
          const el = part as HTMLElement;
          expect(el.style.height, el.tagName).not.toBe('');
          used += px(el.style.height) + px(el.style.marginTop) + px(el.style.marginBottom);
        }
        // The hover bar's room under its last line.
        expect(used + CARD_BAR.room).toBe(px(frame.style.height));
        unmount();
      }
    },
  );
});

describe('a bento tile’s catalog caption (Q bento)', () => {
  const LONG = 'Linen curtain, oat';

  it('takes a second line for a long name where room allows', () => {
    // The tile in the QA shot, 154 px square: the name gets two lines in place of Brand ·
    // Category, so the plate keeps the size it had with one.
    expect(bentoCaption(154, 154, LONG, '$89')).toEqual({
      room: CATALOG_TILE_NAME_TWO,
      lines: 1,
      nameLines: 2,
    });
    expect(CATALOG_TILE_NAME_TWO).toBeLessThanOrEqual(CATALOG_TILE_CAPTION);
    // A taller tile has room for both: Brand · Category and two lines of name.
    expect(bentoCaption(230, 154, LONG, '$89')).toEqual({
      room: CATALOG_TILE_CAPTION_TWO,
      lines: 2,
      nameLines: 2,
    });
    // A short name keeps one line and the larger plate.
    expect(bentoCaption(154, 154, 'Vase', '$5')).toEqual({
      room: CATALOG_TILE_CAPTION,
      lines: 2,
      nameLines: 1,
    });
    // The same name fits one line of a wider tile.
    expect(bentoCaption(230, 230, LONG, '$89').nameLines).toBe(1);
    // Wherever a second line goes, the plate keeps at least half the tile, or the size it had.
    for (const media of [150, 154, 172, 200, 230, 442]) {
      const c = bentoCaption(media, 154, LONG, '$89');
      expect(c.nameLines).toBe(2);
      const plate = media - c.room - CATALOG.inset;
      expect(plate >= media / 2 || plate >= media - CATALOG_TILE_CAPTION - CATALOG.inset).toBe(
        true,
      );
    }
  });

  it('keeps the small tiles’ one line and the smallest bare', () => {
    expect(bentoCaption(120, 200, LONG, '$89')).toMatchObject({ lines: 1, nameLines: 1 });
    expect(bentoCaption(90, 200, LONG, '$89').room).toBe(0);
  });
});

describe('a row’s header on a phone (Q4)', () => {
  /** The declarations of `selector` inside the phone rule `@media (max-width: 767px), (hover: none)`. */
  function phone(selector: string): string {
    const blocks = [
      ...css.matchAll(/@media \(max-width: 767px\), \(hover: none\) \{([\s\S]*?)\n\}/g),
    ].map((m) => m[1]);
    const hits: string[] = [];
    for (const block of blocks) {
      for (const m of block.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const sels = m[1].split(',').map((s) => s.trim());
        if (sels.includes(selector)) hits.push(m[2]);
      }
    }
    return hits.join(';');
  }
  const decl = (body: string, prop: string) => {
    const all = [...body.matchAll(new RegExp(`(?:^|;|\\s)${prop}:\\s*(-?[\\d.]+)px`, 'g'))];
    return all.length ? parseFloat(all[all.length - 1][1]) : null;
  };

  it('keeps clear of the block’s handle and menu in its top right corner', () => {
    const handle = /\.page-handle,\s*\.page-block-more \{([^}]*)\}/.exec(css)![1];
    const width = decl(handle, 'width')!;
    // Where the phone rule puts the handle (gutter) and the menu: from the block's right edge.
    const gutter = decl(phone('.page-block-gutter'), 'right')!;
    const menu = decl(phone('.page-block-menu'), 'right')!;
    expect(gutter).not.toBeNull();
    expect(menu).not.toBeNull();
    const reach = Math.max(gutter, menu) + width;
    // The header runs 10 px past the block on each side (margin-inline: -10px).
    const header = /\n\.page-row-header \{([^}]*)\}/.exec(css)![1];
    expect(header).toMatch(/margin-inline: -10px/);
    const pad = decl(phone('.page-block .page-row-header'), 'padding-right');
    expect(pad).not.toBeNull();
    expect(pad! - 10).toBeGreaterThanOrEqual(reach + 4);
  });

  it('lines a toolbar on a line of its own up with the cards’ edge (phase-10 QA 2)', () => {
    // Only the title line keeps clear of the handle and menu: a toolbar that went under the title
    // (useToolbarFit's data-wrapped) takes the clearance back, to the header's own 10 px.
    const pad = decl(phone('.page-block .page-row-header'), 'padding-right')!;
    const tools = phone('.page-block .page-row-header[data-wrapped] .page-row-tools');
    expect(decl(tools, 'margin-right')).toBe(-(pad - 10));
    // And it keeps its own line: as wide as the header's, so the narrower margin never lets it
    // back up beside the title, under the menu.
    expect(tools).toMatch(new RegExp(`flex:\\s*0 0 calc\\(100% \\+ ${pad - 10}px\\)`));
  });
});

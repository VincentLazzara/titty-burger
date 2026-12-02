// @vitest-environment jsdom
// vitest:card_faces (WP-10.22, R-18, R-47, audit #8): each kind gets its Home face; every face's
// height is known before images load and its parts add up to its rendered box within 1 px; the
// words sit inside the card; the faces have light and dark tokens; a collection's faces render
// for their kinds and fall back to the Home face for a kind they do not support.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardHeight, CARD_BAR } from '@/ui/library/Card';
import { asset, draw, item, px, stacked, stubBrowser } from './card_test_kit';
import { FACES, HOME_FACES, type FaceId, type FaceKind } from './ids';
import { CATALOG, EDITORIAL_PRODUCT, faceLayout, TICKET } from './layout';
import { stickyColor, stickyTilt } from './text';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

beforeEach(() => stubBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LONG =
  'The light in this room changes everything about how it feels in the afternoon, warm and low.';

/** One item of each kind, with words enough to wrap. */
const KINDS: Record<FaceKind, { row: Row; assets: Row[] }> = {
  image: {
    row: item({ id: 'img', type: 'image', title: 'Monstera by the window' }),
    assets: [asset('original', { width: 900, height: 1200 })],
  },
  link: {
    row: item({
      id: 'lnk',
      type: 'bookmark',
      title: 'How to light a small room',
      source_url: 'https://bleep.is/rooms',
      source_site_name: 'Bleep',
      source_description: LONG,
    }),
    assets: [asset('preview', { width: 1200, height: 630 })],
  },
  note: {
    row: item({
      id: 'nte',
      type: 'note',
      title: 'Packing list',
      body_md:
        '- [ ] Passport\n- [x] Charger\nCall the hotel about a late check-in on Friday night.',
    }),
    assets: [],
  },
  text: {
    row: item({ id: 'txt', type: 'text', body_md: LONG, source_title: 'Notes on interiors' }),
    assets: [],
  },
  product: { row: item({ id: 'prd', type: 'product', title: 'Brass reading lamp' }), assets: [] },
  lot: { row: item({ id: 'lot', type: 'auction', title: 'Oak chest of drawers' }), assets: [] },
  file: {
    row: item({ id: 'fil', type: 'file', title: 'Lease agreement.pdf' }),
    assets: [asset('original', { mime: 'application/pdf', bytes: 182_000 })],
  },
};

const KIND_LIST = Object.keys(KINDS) as FaceKind[];

describe('card faces', () => {
  it('gives each kind its Home face (R-18)', () => {
    const want: Record<FaceKind, FaceId> = {
      image: 'glass',
      link: 'site',
      note: 'notepad',
      text: 'placard',
      product: 'catalog',
      lot: 'countdown',
      file: 'placard',
    };
    expect(HOME_FACES).toEqual(want);
    for (const kind of KIND_LIST) {
      const { row, assets } = KINDS[kind];
      const { host } = draw(row, { assets });
      expect(host.dataset.face, kind).toBe(want[kind]);
      cleanup();
    }
  });

  it('knows every face’s height before images load, and its parts add up to it', () => {
    for (const kind of KIND_LIST) {
      for (const face of FACES[kind]) {
        for (const width of [180, 260, 380]) {
          const { row, assets } = KINDS[kind];
          // Heights come from the rows alone: no image has loaded in jsdom.
          const height = cardHeight(row, assets, width, { face });
          expect(height, `${kind}/${face}@${width}`).toBeGreaterThan(40);
          const { frame, host } = draw(row, { assets, width, face });
          expect(px(host.style.height)).toBe(height);
          expect(px(frame.style.height)).toBe(height);
          const body = frame.querySelector<HTMLElement>('[data-face-body]')!;
          expect(body, `${kind}/${face}`).not.toBeNull();
          const layout = faceLayout(row, assets, width, { face });
          const used = stacked(body);
          // Faces of words keep the hover bar's room under their last line; catalog faces and
          // the editorial product their bottom padding; the rest are filled by their parts.
          const room =
            layout.face === 'catalog' || layout.face === 'countdown'
              ? CATALOG.bottom
              : layout.face === 'ticket'
                ? TICKET.bottom
                : layout.face === 'editorial' && kind === 'product'
                  ? EDITORIAL_PRODUCT.pad
                  : ['notepad', 'journal', 'editorial', 'placard'].includes(layout.face) &&
                      !layout.caption
                    ? CARD_BAR.room
                    : 0;
          if (layout.face === 'sticky') {
            expect(used, `${kind}/${face}@${width}`).toBeLessThanOrEqual(height + 1);
          } else if (layout.caption === 'glass' || layout.caption === 'sticky') {
            // The picture fills the card; the strip lies over it, inside it.
            const strip = body.querySelector<HTMLElement>('[data-caption]');
            if (strip) expect(px(strip.style.height) + 10).toBeLessThanOrEqual(height);
          } else {
            expect(Math.abs(used + room - height), `${kind}/${face}@${width}`).toBeLessThanOrEqual(
              1,
            );
          }
          cleanup();
        }
      }
    }
  });

  it('carries every word inside the card, left aligned (audit #8)', () => {
    for (const kind of KIND_LIST) {
      const { row, assets } = KINDS[kind];
      const { host, frame } = draw(row, { assets });
      // Nothing sits under the card: the host holds its frame only.
      expect([...host.children], kind).toEqual([frame]);
      for (const el of frame.querySelectorAll<HTMLElement>('[class*="text-center"]'))
        expect(el.textContent, kind).toBe('');
      cleanup();
    }
  });

  it('has light and dark tokens for its paper, placard and glass', () => {
    const css = readFileSync(join(import.meta.dirname, '../../styles/faces.css'), 'utf8');
    const block = (sel: string) => {
      const at = css.indexOf(sel);
      return css.slice(at, css.indexOf('}', at));
    };
    const light = block(':root {');
    const dark = block(":root[data-theme='dark']");
    for (const [token, l, d] of [
      ['--f-paper', '#fbf8f1', '#26241f'],
      ['--f-placard', '#faf8f5', '#242320'],
      ['--f-placard-back', '#e8edf3', '#1e2530'],
      ['--f-paper-rule', '#ece6d3', '#34312a'],
    ] as const) {
      expect(light).toMatch(new RegExp(`${token}: var\\(--[a-z-]+, ${l}\\)`));
      expect(dark).toMatch(new RegExp(`${token}: var\\(--[a-z-]+, ${d}\\)`));
    }
    // A plain tint, dark enough for white words without a backdrop blur (round 3, V1c).
    expect(light).toMatch(/--f-glass-tint: var\(--glass-tint, rgb\(18 18 20 \/ 0\.58\)\)/);
    expect(dark).toMatch(/--f-glass-tint: var\(--glass-tint, rgb\(10 10 12 \/ 0\.62\)\)/);
    expect(css).not.toMatch(/--f-glass-blur/);
  });

  it('renders a collection’s faces for their kinds, and the Home face for others', () => {
    const note = KINDS.note;
    expect(draw(note.row, { face: 'sticky' }).host.dataset.face).toBe('sticky');
    cleanup();
    expect(draw(note.row, { face: 'journal' }).host.dataset.face).toBe('journal');
    cleanup();
    // Images have no sticky face, lots no polaroid: their Home faces stand in.
    const img = KINDS.image;
    expect(draw(img.row, { face: 'sticky', assets: img.assets }).host.dataset.face).toBe('glass');
    cleanup();
    expect(draw(KINDS.lot.row, { face: 'polaroid' }).host.dataset.face).toBe('countdown');
    cleanup();
    expect(draw(KINDS.lot.row, { face: 'ticket' }).host.dataset.face).toBe('ticket');
  });

  it('sets a sticky note as a pad: its tint from its id, a sheet behind, a label, square to-dos', () => {
    expect(stickyColor('abc')).toBe(stickyColor('abc'));
    const tilts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(stickyTilt);
    for (const t of tilts) expect(Math.abs(t)).toBeLessThanOrEqual(1.5);
    const { frame } = draw(KINDS.note.row, { face: 'sticky' });
    const paper = frame.querySelector<HTMLElement>('.face-sticky-paper')!;
    expect(paper.dataset.sticky).toBe(stickyColor('nte'));
    expect(frame.querySelector('.face-sticky-sheet')).not.toBeNull();
    expect(paper.querySelector('.face-sticky-head')!.textContent).toMatch(/Nov 3 · Note/i);
    expect(paper.querySelectorAll('[data-todo]').length).toBe(2);
  });

  it('sets a notepad as ruled paper: a mono day header, to-dos as boxes, 24 px lines', () => {
    const { frame } = draw(KINDS.note.row);
    const body = frame.querySelector<HTMLElement>('[data-face-body="notepad"]')!;
    expect(body.querySelector('.face-notepad-head')!.textContent).toMatch(/Nov 3 · Note/i);
    expect(body.querySelector('h3')!.textContent).toBe('Packing list');
    const todos = body.querySelectorAll('[data-todo]');
    expect([...todos].map((t) => (t as HTMLElement).dataset.todo)).toEqual(['open', 'done']);
    for (const line of body.querySelectorAll<HTMLElement>('.face-rules [style*="height"]'))
      expect(px(line.style.height) % 24).toBe(0);
  });

  it('sets a placard’s inventory line in tracked mono with the saved date', () => {
    const { frame } = draw(KINDS.link.row, { assets: [], face: 'placard' });
    const inv = frame.querySelector('.face-inventory')!;
    expect(inv.textContent).toBe('Bleep · Saved 2026.11.03');
    cleanup();
    const file = draw(KINDS.file.row, { assets: KINDS.file.assets });
    expect(file.frame.querySelector('.face-inventory')!.textContent).toBe('PDF · Saved 2026.11.03');
    expect(file.frame.textContent).toMatch(/182 kB/);
    cleanup();
    const quote = draw(KINDS.text.row);
    expect(quote.frame.querySelector('.face-inventory')!.textContent).toMatch(/^Quote · /);
    expect(quote.frame.querySelector('.face-placard-title')!.className).toMatch(/italic/);
  });

  it('darkens the glass over a light picture', () => {
    const light = item({ id: 'l', type: 'image', title: 'Snow', dominant_color: '#f4f4f2' });
    expect(
      draw(light).frame.querySelector('[data-caption="glass"]')!.hasAttribute('data-light'),
    ).toBe(true);
    cleanup();
    const dark = item({ id: 'd', type: 'image', title: 'Night', dominant_color: '#1a1b22' });
    expect(
      draw(dark).frame.querySelector('[data-caption="glass"]')!.hasAttribute('data-light'),
    ).toBe(false);
  });

  it('shows an image’s title only on hover with Show names off (R-19)', () => {
    const { frame } = draw(KINDS.image.row, { assets: KINDS.image.assets, names: false });
    expect(frame.querySelector('[data-caption="glass"]')!.hasAttribute('data-hover-title')).toBe(
      true,
    );
  });

  it('leaves the title to the grid’s name line in a Grid cell with Show names on (QA)', () => {
    const { row, assets } = KINDS.image;
    const L = faceLayout(row, assets, 240, { fit: 'cell', box: 240, names: true });
    expect(L.title).toBeNull();
    expect(L.hoverTitle).toBe(false);
    const { frame } = draw(row, { assets, width: 240, height: 240, fit: 'cell', names: true });
    expect(frame.querySelector('[data-caption="glass"]')).toBeNull();
  });

  it('keeps the hover bar above a hover title, never over it (QA)', () => {
    const { row, assets } = KINDS.image;
    const L = faceLayout(row, assets, 240, { names: false });
    expect(L.hoverTitle).toBe(true);
    expect(L.bar).toBeGreaterThanOrEqual(L.foot);
  });

  it('fits a grid cell: a square, the picture contained', () => {
    const { row, assets } = KINDS.image;
    expect(cardHeight(row, 240, { fit: 'cell', assets })).toBe(240);
    const { frame } = draw(row, { assets, width: 240, height: 240, fit: 'cell' });
    expect(px(frame.style.height)).toBe(240);
    expect(faceLayout(row, assets, 240, { fit: 'cell', box: 240 }).picFit).toBe('contain');
  });

  it('shows one hover bar at a time: the card under the pointer wins over focus (R-23)', () => {
    const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
    const rule =
      /:root:has\(\.card-host:hover\)\s+\.card-host:focus-visible:not\(:hover\)\s+\.card-bar[^{]*\{([^}]*)\}/.exec(
        css,
      );
    expect(rule?.[1]).toMatch(/opacity: 0/);
    expect(rule?.[1]).toMatch(/pointer-events: none/);
  });

  it('draws the select circle as a white ring over a dark disc, no blur (audit #13, V1c)', () => {
    const { host } = draw(KINDS.image.row, { assets: KINDS.image.assets });
    const select = host.querySelector<HTMLElement>('[data-select-circle]')!;
    expect(select.className).toMatch(/card-select/);
    expect(select.hasAttribute('title')).toBe(false);
    const css = readFileSync(join(import.meta.dirname, '../../styles/faces.css'), 'utf8');
    const ring = /\.card-select \{([^}]*)\}/.exec(css)![1];
    expect(ring).toMatch(/border: 1\.5px solid #fff/);
    expect(ring).toMatch(/0 0 0 1px rgb\(0 0 0 \/ 0\.18\)/);
    expect(ring).toMatch(/0 1px 3px rgb\(0 0 0 \/ 0\.25\)/);
    const disc = /\.card-select::before \{([^}]*)\}/.exec(css)![1];
    expect(disc).toMatch(/background: rgb\(0 0 0 \/ 0\.28\)/);
    expect(disc).not.toMatch(/backdrop-filter/);
  });

  it('offers Restore in the hover bar of a trashed item (audit #58)', () => {
    const trashed = item({ id: 'tr', type: 'image', deleted_at: '2026-11-07T00:00:00Z' });
    const { host, organize } = draw(trashed);
    const restore = host.querySelector<HTMLElement>('[data-card-bar] [data-action="restore"]')!;
    expect(restore.getAttribute('aria-label')).toBe('Restore');
    restore.click();
    expect(organize.restoreFromTrash).toHaveBeenCalledWith(['tr']);
  });

  it('rings a lot’s plate in its last ten minutes', () => {
    const lot = KINDS.lot.row;
    const auction = {
      item_id: 'lot',
      observed_ends_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      observed_current_bid: 120,
      user_overrides: {},
    } as unknown as Row;
    const { frame } = draw(lot, { auctions: [auction] });
    expect(frame.querySelector('[data-urgency-ring]')).not.toBeNull();
    expect(frame.querySelector('[data-countdown][data-urgency="now"]')).not.toBeNull();
  });
});

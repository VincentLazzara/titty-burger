// @vitest-environment jsdom
// vitest:catalog_card (WP-10.19, cut-outs brief ruling 5): products and auction lots are catalog
// cards (curated.supply look on Saver tokens): the newest cut-out on a plate, else the original
// contained on the same plate; the hover lifts the image, not the card; the caption says Brand ·
// Category, then the name and the price (a lot: its current bid and time left). The overlay has
// the cut-out controls (Re-run, padding, shadow) and its state. Also the phase-3
// card findings: article cards use their article image, one control per corner, the hover bar
// never covers a title or a quote, and a page without a picture is a tinted panel of words.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { MediaPane } from '@/ui/content/MediaPane';
import { TipProvider } from '@/ui/kit/popover';
import { faceLayout, NOTEPAD } from '@/ui/faces';
import { SITE } from '@/ui/faces';
import { CARD_BAR, CATALOG, Card, cardHeight, catalogLayout, timeLeft } from './Card';
import {
  cardAsset,
  catalogAsset,
  cutoutState,
  fullAsset,
  polishedAsset,
  previewAsset,
  setCutoutRunning,
  thumbnailOf,
} from './media';
import { CutoutPanel } from './Overlay';
import { UiContext, type UiState } from './ui-state';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => null }));
vi.mock('@/data/previews', () => ({ usePreviews: () => null, usePreviewState: () => null }));

const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');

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
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCutoutRunning(null);
});

let n = 0;
function asset(role: string, fields: Partial<Row> = {}): Row {
  n += 1;
  return {
    id: `${role}-${n}`,
    item_id: 'item-1',
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/png',
    sha256: `${role}${n}`.padEnd(64, '0'),
    bucket: role === 'original' ? 'originals' : 'derived',
    storage_path: `u/${role}${n}`,
    width: 900,
    height: 900,
    created_at: `2026-11-0${Math.min(n, 9)}T00:00:00Z`,
    ...fields,
  } as Row;
}

const product = (fields: Partial<Row> = {}) =>
  ({
    id: 'item-1',
    type: 'product',
    title: 'Linen curtain, oat',
    source_url: 'https://shop.example.com/curtain',
    source_domain: 'shop.example.com',
    cover_asset_id: null,
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    ...fields,
  }) as Row;

function setup(
  item: Row,
  { assets = [], details, auction }: { assets?: Row[]; details?: Row; auction?: Row } = {},
  width = 260,
) {
  const write = vi.fn(() => Promise.resolve());
  const app = {
    account: { write },
    cache: { url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)) },
    library: {
      assets: new Map([[item.id, assets]]),
      products: new Map(details ? [[item.id, details]] : []),
      auctions: new Map(auction ? [[item.id, auction]] : []),
      index: {
        collections: [],
        memberships: new Map(),
        reading: new Map(),
        transcripts: new Map(),
      },
    },
    organize: { setFavorite: vi.fn(() => Promise.resolve()) },
    notify: vi.fn(),
    online: true,
    prefs: { collections: {} },
  } as unknown as AppState;
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  const height = cardHeight(item, assets, width);
  const view = render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <Card
            item={item}
            width={width}
            height={height}
            selected={false}
            onPointer={vi.fn()}
            onOpen={vi.fn()}
          />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return { app, write, view, height };
}

const flush = () => act(() => Promise.resolve());

describe('cut-out images (media.tsx)', () => {
  it('picks the newest polished asset, never a failed or deleted one', () => {
    const old = asset('polished', { created_at: '2026-11-01T00:00:00Z' });
    const newest = asset('polished', { created_at: '2026-11-05T00:00:00Z' });
    const failed = asset('polished', { created_at: '2026-11-06T00:00:00Z', state: 'failed' });
    const gone = asset('polished', { created_at: '2026-11-07T00:00:00Z', deleted_at: 'x' });
    expect(polishedAsset([old, newest, failed, gone])?.id).toBe(newest.id);
    expect(polishedAsset([asset('original')])).toBeNull();
  });

  it('shows the cut-out unless the item uses its original, then the original', () => {
    const original = asset('original');
    const cut = asset('polished');
    const item = product({ cover_asset_id: original.id });
    expect(catalogAsset(item, [original, cut], { id: item.id })).toEqual({
      asset: cut,
      polished: true,
    });
    const keep = { id: item.id, polish_params: { use_original: true } };
    expect(catalogAsset(item, [original, cut], keep)).toEqual({ asset: original, polished: false });
    // Before a cut-out exists: the original, so the grid is the same plate either way.
    expect(catalogAsset(item, [original], undefined)).toEqual({ asset: original, polished: false });
    // The grid's small image and the overlay's large one follow the same choice.
    expect(cardAsset(item, [original, cut], { id: item.id })?.id).toBe(cut.id);
    expect(cardAsset(item, [original, cut], keep)?.id).toBe(original.id);
    expect(fullAsset(item, [original, cut], { id: item.id })?.id).toBe(cut.id);
    expect(fullAsset(item, [original, cut], keep)?.id).toBe(original.id);
  });

  it('says where the cut-out is: waiting, queued, cutting out, failed, ready or original', () => {
    const original = asset('original');
    const item = product({ cover_asset_id: original.id });
    const state = (polish_state: string, extra: Partial<Row> = {}, running = false) =>
      cutoutState(item, { id: item.id, polish_state, ...extra }, [original], running);
    expect(state('waiting_for_input')).toBe('waiting');
    expect(state('pending')).toBe('queued');
    expect(state('pending', {}, true)).toBe('running');
    expect(state('failed')).toBe('failed');
    expect(state('ready')).toBe('ready');
    expect(state('none')).toBe('none');
    expect(state('pending', { polish_params: { use_original: true } })).toBe('original');
    expect(cutoutState(product(), undefined, [], false)).toBeNull();
    expect(cutoutState({ ...item, type: 'image' }, undefined, [original], false)).toBeNull();
  });

  it("loads a page card from its screenshot's thumbnail, never the full image (review 2026-11-08)", async () => {
    const page = product({
      type: 'bookmark',
      title: 'Walnut prices',
      source_url: 'https://news.example.com/walnut',
      source_domain: 'news.example.com',
    });
    // A preview, its thumbnail, then the screenshot that became the cover and its thumbnail
    // (the same aspect as the preview's: only the order tells them apart).
    const preview = asset('preview', {
      id: '019a0000-0000-7000-8000-000000000001',
      width: 1200,
      height: 675,
    });
    const previewThumb = asset('thumbnail', {
      id: '019a0000-0000-7000-8000-000000000002',
      width: 512,
      height: 288,
    });
    const shot = asset('screenshot', {
      id: '019a0000-0000-7000-8000-000000000003',
      width: 1600,
      height: 900,
      bucket: 'originals',
    });
    const shotThumb = asset('thumbnail', {
      id: '019a0000-0000-7000-8000-000000000004',
      width: 512,
      height: 288,
    });
    page.cover_asset_id = shot.id;
    const assets = [preview, previewThumb, shot, shotThumb];
    expect(thumbnailOf(shot, assets)?.id).toBe(shotThumb.id);
    expect(thumbnailOf(preview, assets)?.id).toBe(previewThumb.id);
    // A thumbnail of another picture (another shape), or one not uploaded yet, is not used.
    const square = asset('thumbnail', {
      id: '019a0000-0000-7000-8000-000000000005',
      width: 512,
      height: 512,
    });
    expect(thumbnailOf(shot, [shot, square])).toBeNull();
    expect(thumbnailOf(shot, [shot, { ...shotThumb, state: 'pending_upload' }])).toBeNull();
    // The card still knows it shows a screenshot (anchored at the top), and loads the thumbnail.
    expect(cardAsset(page, assets)?.id).toBe(shot.id);
    const { app } = setup(page, { assets });
    await flush();
    const url = app.cache.url as unknown as { mock: { calls: [{ sha256: string }][] } };
    const loaded = url.mock.calls.map(([a]) => a.sha256);
    expect(loaded).toContain(shotThumb.sha256);
    expect(loaded).not.toContain(shot.sha256);
  });

  it('gives an article card its article image (phase 3 finding 6)', () => {
    const article = product({ type: 'article', title: 'How to light a small room' });
    const lead = asset('article_image', { width: 1200, height: 800 });
    const small = asset('article_image', { width: 40, height: 40 });
    expect(previewAsset(article, [small, lead])?.id).toBe(lead.id);
    expect(cardAsset(article, [small, lead])?.id).toBe(lead.id);
    expect(previewAsset(article, [lead, asset('screenshot')])?.role).toBe('screenshot');
  });
});

describe('catalog card', () => {
  const lot = (fields: Partial<Row> = {}) =>
    product({
      type: 'auction',
      title: 'Jack Stands',
      source_url: 'https://bid.enlistedauctions.com/ui/auctions/1/2',
      ...fields,
    });

  it('is a square plate and a caption inside one card, its height known before loading', () => {
    const { plate, height } = catalogLayout(260);
    expect(plate).toBe(260 - 2 * CATALOG.inset);
    expect(height).toBe(CATALOG.inset + plate + CATALOG.caption);
    expect(cardHeight(product(), [asset('original', { width: 400, height: 1200 })], 260)).toBe(
      height,
    );
    expect(cardHeight(lot(), [], 160)).toBe(catalogLayout(160).height);
  });

  it('says "Cutting out…" on the plate while this tab cuts the item out (phase-7 QA #1)', async () => {
    const original = asset('original');
    setup(product({ cover_asset_id: original.id }), {
      assets: [original],
      details: { id: 'item-1', polish_state: 'pending' },
    });
    await flush();
    const card = document.querySelector<HTMLElement>('[data-item="item-1"]')!;
    expect(card.querySelector('[data-cutout-running]')).toBeNull();
    act(() => setCutoutRunning('item-1'));
    const badge = card.querySelector<HTMLElement>('.catalog-plate [data-cutout-running]');
    expect(badge).not.toBeNull();
    expect(badge!.getAttribute('aria-label')).toBe('Cutting out…');
    act(() => setCutoutRunning('item-2'));
    expect(card.querySelector('[data-cutout-running]')).toBeNull();
    act(() => setCutoutRunning(null));
    expect(card.querySelector('[data-cutout-running]')).toBeNull();
  });

  it('shows the cut-out contained on the plate and its caption: brand · category, name, price', async () => {
    const original = asset('original');
    const cut = asset('polished');
    setup(product({ cover_asset_id: original.id }), {
      assets: [original, cut],
      details: {
        id: 'item-1',
        shop: 'Example Linens',
        category: 'Curtains',
        price: '89.00',
        currency: 'USD',
        seen_at: new Date().toISOString(),
      },
    });
    await flush();
    const card = document.querySelector<HTMLElement>('[data-item="item-1"]')!;
    expect(card.dataset.kind).toBe('listing');
    expect(card.querySelector('.catalog-frame')).not.toBeNull();
    const img = card.querySelector<HTMLImageElement>('.catalog-plate img')!;
    expect(img.getAttribute('src')).toBe(`blob:${String(cut.sha256)}`);
    expect(img.className).toMatch(/object-contain/);
    expect(card.querySelector('[data-cutout]')?.getAttribute('data-cutout')).toBe('polished');
    const caption = card.querySelector<HTMLElement>('[data-catalog-caption]')!;
    expect(within(caption).getByText('Example Linens · Curtains')).toBeTruthy();
    expect(within(caption).getByText('Linen curtain, oat')).toBeTruthy();
    // The price lives in the caption, never as a chip on the picture.
    // A whole price without ".00" (phase-6 QA 8).
    expect(caption.querySelector('[data-price]')?.textContent).toBe('$89');
    expect(card.querySelector('.catalog-plate [data-price]')).toBeNull();
  });

  it('sets its caption as curated.supply does: a 13 px gray meta line over a 14 px name', () => {
    setup(product(), {
      details: { id: 'item-1', shop: 'Example Linens', category: 'Curtains', price: 89.5 },
    });
    const caption = document.querySelector<HTMLElement>('[data-catalog-caption]')!;
    const meta = within(caption).getByText('Example Linens · Curtains');
    expect(meta.parentElement!.className).toMatch(/text-\[13px\]/);
    expect(meta.parentElement!.className).toMatch(/text-muted/);
    expect(meta.getAttribute('title')).toBe('Example Linens · Curtains');
    const name = within(caption).getByText('Linen curtain, oat');
    expect(name.className).toMatch(/text-\[14px\]/);
    expect(name.getAttribute('title')).toBe('Linen curtain, oat');
    expect(caption.querySelector('[data-price]')?.textContent).toBe('$89.50');
    expect(CATALOG.meta).toBeGreaterThanOrEqual(18);
  });

  it('shows the original contained on the same plate before a cut-out exists', async () => {
    const original = asset('original');
    setup(product({ cover_asset_id: original.id }), { assets: [original] });
    await flush();
    const plate = document.querySelector<HTMLElement>('.catalog-plate')!;
    expect(plate.querySelector('[data-cutout]')?.getAttribute('data-cutout')).toBe('original');
    expect(plate.querySelector('img')!.className).toMatch(/object-contain/);
    // The brand falls back to the site; no category, no dot.
    const caption = document.querySelector<HTMLElement>('[data-catalog-caption]')!;
    expect(within(caption).getByText('shop.example.com')).toBeTruthy();
  });

  it('shows a lot’s house, its current bid and its time left', async () => {
    const now = Date.now();
    setup(lot(), {
      auction: {
        id: 'item-1',
        house: 'Enlisted Auctions',
        house_color: '#be1e2e',
        currency: 'USD',
        observed_current_bid: 5,
        observed_ends_at: new Date(now + (3 * 24 + 4) * 3600_000 + 60_000).toISOString(),
        last_refreshed_at: new Date(now).toISOString(),
      },
    });
    await flush();
    const caption = document.querySelector<HTMLElement>('[data-catalog-caption]')!;
    // Home's countdown card (WP-10.22, audit #12): the house as a muted name with its colored
    // dot, and the time left as the urgency chip.
    const house = within(caption).getByText('Enlisted Auctions');
    const dot = house.previousElementSibling as HTMLElement;
    expect(dot.style.background).toBe('rgb(190, 30, 46)');
    expect(caption.querySelector('[data-price]')?.textContent).toBe('$5');
    expect(caption.querySelector('[data-countdown]')?.textContent).toMatch(/3d 4h/);
  });

  it('counts the time left down to minutes, and says when a lot has ended', () => {
    const now = Date.parse('2026-11-07T12:00:00Z');
    expect(timeLeft(now + 3 * 86_400_000 + 4 * 3600_000, null, now)).toBe('3d 4h left');
    expect(timeLeft(now + 5 * 3600_000 + 12 * 60_000, null, now)).toBe('5h 12m left');
    expect(timeLeft(now + 7 * 60_000, null, now)).toBe('7m left');
    expect(timeLeft(now - 1000, null, now)).toBe('Ended');
    expect(timeLeft(now + 3600_000, 'closed', now)).toBe('Ended');
    expect(timeLeft(null, null, now)).toBeNull();
  });

  it('keeps one control per corner: the select circle never sits under a price (finding 7)', () => {
    setup(product(), {
      details: { id: 'item-1', price: '89.00', currency: 'USD', seen_at: new Date().toISOString() },
    });
    const select = screen.getByRole('button', { name: 'Select' });
    expect(select.className).toMatch(/\btop-2\b/);
    expect(select.className).toMatch(/\bright-2\b/);
    expect(select.className).not.toMatch(/top-9/);
    // Marks top left, select top right, sync bottom left, hover bar bottom right.
    const plate = document.querySelector('.catalog-plate')!;
    expect(plate.querySelector('[data-card-bar]')).not.toBeNull();
  });

  it('lifts the image 3px under a fine pointer, never the card, and keeps still with reduced motion', () => {
    const fine = /@media \(hover: hover\) and \(pointer: fine\) \{([\s\S]*?)\n\}/.exec(css)?.[1];
    expect(fine).toMatch(/\.card-host:hover \.catalog-lift \{\s*transform: translateY\(-3px\);/);
    expect(css).toMatch(
      /\.catalog-lift \{[^}]*transition: transform var\(--dur\) var\(--ease-out\)/,
    );
    // The card itself does not move.
    expect(css).toMatch(/\.card-host:hover \.card-frame\.catalog-frame[^{]*\{[^}]*transform: none/);
    // Every reduced-motion block (other sections keep their own).
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)]
      .map((m) => m[1])
      .join('\n');
    expect(reduced).toMatch(/\.card-host:hover \.catalog-lift/);
  });

  it('has a plate token in light and dark themes', () => {
    expect(css).toMatch(/\.catalog-frame \{[^}]*--catalog-plate:/);
    expect(css).toMatch(/:root\[data-theme='dark'\] \.catalog-frame[^{]*\{[^}]*--catalog-plate:/);
  });
});

describe('the hover bar never covers words (finding 8)', () => {
  it('sits over a web page’s picture, above its placard caption', () => {
    const page = product({ type: 'bookmark', title: 'How to light a small room' });
    const preview = asset('preview', { width: 1200, height: 630 });
    setup(page, { assets: [preview] }, 300);
    const layout = faceLayout(page, [preview], 300);
    const bar = document.querySelector<HTMLElement>('[data-card-bar]')!;
    // Its foot is over the picture: above the caption, with a margin.
    const bottom = parseFloat(bar.style.bottom);
    expect(bottom).toBeGreaterThanOrEqual(layout.foot);
    expect(bottom + CARD_BAR.height).toBeLessThanOrEqual(layout.height);
  });

  it('a page without a picture is a typeset cover with room for the bar at its foot', () => {
    const page = product({
      type: 'link',
      title: 'Carris timetables',
      source_url: 'https://www.carris.pt/horarios',
      source_domain: 'carris.pt',
      source_description: 'Buses and trams in Lisbon, by line and stop.',
    });
    setup(page, { assets: [] }, 260);
    const panel = document.querySelector<HTMLElement>('[data-panel="cover"]')!;
    expect(panel).not.toBeNull();
    expect(within(panel).getByText('Carris timetables')).toBeTruthy();
    expect(panel.textContent).toContain('carris.pt');
    expect(within(panel).getByText('Buses and trams in Lisbon, by line and stop.')).toBeTruthy();
    const layout = faceLayout(page, [], 260);
    expect(layout.face).toBe('site');
    expect(layout.site?.look).toBe('cover');
    // The bar sits in the cover's foot, under the words.
    const bar = document.querySelector<HTMLElement>('[data-card-bar]')!;
    expect(parseFloat(bar.style.bottom) + CARD_BAR.height).toBeLessThanOrEqual(
      layout.site!.coverFoot + SITE.coverPad,
    );
  });

  it('a quote keeps room for the bar under its last line, and fits its lines at phone width', () => {
    const quote = product({
      type: 'text',
      title: null,
      body_md: 'The details are not the details. They make the design. '.repeat(4),
    });
    for (const width of [160, 200, 300]) {
      const p = faceLayout(quote, [], width);
      expect(p.titleLines).toBeGreaterThan(0);
      expect(p.height).toBeLessThanOrEqual(Math.round(width * 1.6));
    }
    setup(quote, {}, 160);
    const block = document.querySelector<HTMLElement>('.face-placard-title')!;
    expect(block.style.webkitLineClamp).toBe(String(faceLayout(quote, [], 160).titleLines));
  });

  it('a short note keeps its words above the bar', () => {
    const note = product({ type: 'note', title: 'Shopping', body_md: 'Milk' });
    const p = faceLayout(note, [], 260);
    expect(p.height).toBe(NOTEPAD.top + NOTEPAD.header + 2 * NOTEPAD.line + CARD_BAR.room);
  });
});

describe('overlay cut-out controls', () => {
  function panel(details: Row, assets: Row[], running = false) {
    const original = assets.find((a) => a.role === 'original')!;
    const item = product({ cover_asset_id: original?.id ?? null });
    const write = vi.fn(() => Promise.resolve());
    const sync = vi.fn(() => Promise.resolve());
    const app = {
      account: { write },
      sync: { sync },
      cache: { url: vi.fn(() => Promise.resolve('blob:x')) },
      library: {
        assets: new Map([[item.id, assets]]),
        products: new Map([[item.id, details]]),
        auctions: new Map(),
        index: { reading: new Map(), transcripts: new Map() },
      },
      notify: vi.fn(),
    } as unknown as AppState;
    if (running) setCutoutRunning(item.id);
    render(
      <AppContext.Provider value={app}>
        <CutoutPanel item={item} />
      </AppContext.Provider>,
    );
    return { write, sync, item };
  }

  it('pushes a padding change at once, so the new cut-out does not wait for the push delay (phase-7)', async () => {
    const { write, sync } = panel({ id: 'item-1', polish_state: 'ready' }, [
      asset('original'),
      asset('polished'),
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Roomy' }));
    });
    expect(write).toHaveBeenCalledWith('product_details', 'item-1', {
      polish_params: { padding_pct: 20 },
    });
    expect(sync).toHaveBeenCalledTimes(1);
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]);
  });

  it('says the cut-out failed, and Re-run asks for a new one through polish_params', async () => {
    const { write } = panel({ id: 'item-1', polish_state: 'failed', polish_params: { run: 2 } }, [
      asset('original'),
    ]);
    expect(screen.getByText("Couldn't isolate the item")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Re-run' }));
    });
    expect(write).toHaveBeenCalledWith('product_details', 'item-1', {
      polish_params: { run: 3 },
    });
  });

  it('says when it is queued and when this tab is cutting it out', () => {
    panel({ id: 'item-1', polish_state: 'pending' }, [asset('original')]);
    expect(screen.getByText('Queued for a cut-out')).toBeTruthy();
    cleanup();
    panel({ id: 'item-1', polish_state: 'pending' }, [asset('original')], true);
    expect(screen.getByText('Cutting out…')).toBeTruthy();
  });

  it('keeps its header the same height when Re-run hides while a job waits (phase-6 QA 9)', () => {
    const header = () => screen.getByText('Cut-out').parentElement!;
    panel({ id: 'item-1', polish_state: 'ready' }, [asset('original'), asset('polished')]);
    expect(screen.getByRole('button', { name: 'Re-run' })).toBeTruthy();
    const ready = header().className;
    cleanup();
    panel({ id: 'item-1', polish_state: 'pending' }, [asset('original')]);
    expect(screen.queryByRole('button', { name: 'Re-run' })).toBeNull();
    // A fixed line as tall as the button's (h-7 less its -my-1), with or without it.
    expect(header().className).toBe(ready);
    expect(header().className).toMatch(/(^|\s)h-5(\s|$)/);
  });

  it('has no Use original switch: the picture panel picks the version (ADR-0021 §3)', () => {
    panel({ id: 'item-1', polish_state: 'ready' }, [asset('original'), asset('polished')]);
    expect(screen.queryByRole('switch', { name: 'Use original' })).toBeNull();
  });

  it('an item that chose its original the older way can start its cut-outs again', async () => {
    const { write } = panel(
      { id: 'item-1', polish_state: 'none', polish_params: { use_original: true } },
      [asset('original')],
    );
    expect(screen.getByText(t('cutout.state.original'))).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Roomy' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cut out' }));
    });
    expect(write).toHaveBeenCalledWith('product_details', 'item-1', {
      polish_params: { use_original: null },
    });
  });

  it('sets padding and shadow as polish_params keys', async () => {
    const { write } = panel({ id: 'item-1', polish_state: 'ready' }, [
      asset('original'),
      asset('polished'),
    ]);
    // Defaults as the worker reads them: 12% and a soft shadow.
    expect(screen.getByRole('radio', { name: 'Normal' }).getAttribute('data-state')).toBe('on');
    expect(screen.getByRole('radio', { name: 'Soft' }).getAttribute('data-state')).toBe('on');
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Roomy' }));
    });
    expect(write).toHaveBeenCalledWith('product_details', 'item-1', {
      polish_params: { padding_pct: 20 },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'None' }));
    });
    expect(write).toHaveBeenCalledWith('product_details', 'item-1', {
      polish_params: { shadow: 'none' },
    });
  });
});

describe('overlay media', () => {
  function pane(item: Row, assets: Row[], details?: Row) {
    const app = {
      cache: { url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)) },
      library: {
        assets: new Map([[item.id, assets]]),
        products: new Map(details ? [[item.id, details]] : []),
        auctions: new Map(),
        index: { reading: new Map(), transcripts: new Map() },
      },
      notify: vi.fn(),
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <TipProvider>
          <MediaPane item={item} />
        </TipProvider>
      </AppContext.Provider>,
    );
  }

  it('shows the cut-out, and the original is always one press away', async () => {
    const original = asset('original');
    const cut = asset('polished');
    pane(product({ cover_asset_id: original.id }), [original, cut], { id: 'item-1' });
    await flush();
    const img = () => document.querySelector<HTMLImageElement>('[data-pane="image"] img')!;
    expect(img().getAttribute('src')).toBe(`blob:${String(cut.sha256)}`);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Original' }));
    });
    await flush();
    expect(img().getAttribute('src')).toBe(`blob:${String(original.sha256)}`);
  });

  it('shows a page without a picture as a tinted panel of words, not a letter tile', () => {
    pane(
      product({
        type: 'link',
        title: 'Carris timetables',
        source_url: 'https://www.carris.pt/horarios',
        source_domain: 'carris.pt',
        source_description: 'Buses and trams in Lisbon.',
      }),
      [],
    );
    const panel = document.querySelector<HTMLElement>('[data-pane="link"] [data-panel="text"]')!;
    expect(panel).not.toBeNull();
    expect(within(panel).getByText('Carris timetables')).toBeTruthy();
    expect(within(panel).getByText('Buses and trams in Lisbon.')).toBeTruthy();
    expect(document.querySelector('[data-pane="link"] .ring-inset')).toBeNull();
  });
});

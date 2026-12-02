// vitest:board_cutouts (phase-6 QA 2 and 4): a product or lot pinned on a whiteboard shows its
// transparent cut-out once it is ready, unless the item uses its original; its picture is made
// again when that choice or the cut-out changes. "Add from collection" lists every member of the
// collection, in page order: the rows of the tab on show, then the rows of the other tabs, then
// "Everything else", not only the containers of the tab on show. A picture of another shape (a
// square cut-out where the original photo was 4:3) re-fits the element to it, centred, its long
// side kept, instead of being stretched into the old box (phase-6 verification).
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { itemFileId, type BoardElement } from '@/core/page/board';
import type { Page } from '@/core/page/model';
import type { Container } from '../controller';
import {
  pictureKey,
  pictureKnown,
  pictureShapes,
  refitItems,
  type ItemPicture,
  type RefitContext,
} from './files';
import { pickerItems } from './ItemPicker';
import { itemElement } from './scene';

const asset = (role: string, sha: string): Row =>
  ({
    id: `a-${role}`,
    item_id: 'p1',
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/png',
    sha256: sha,
    bucket: 'b',
    storage_path: `p/${sha}`,
    created_at: '2026-11-07T00:00:00Z',
  }) as Row;

describe('a product on a whiteboard', () => {
  const item = { id: 'p1', type: 'product', title: 'Teapot', cover_asset_id: 'a-original' } as Row;
  const assets = [asset('original', 'orig'), asset('polished', 'cut')];

  it('shows its cut-out when it is ready', () => {
    const ready = { id: 'p1', polish_state: 'ready' } as Row;
    expect(pictureKey('p1', item, assets, 'light', ready)).toBe('p1:cut');
    // Without its details row nothing says "use the original": the cut-out still shows.
    expect(pictureKey('p1', item, assets, 'light')).toBe('p1:cut');
  });

  it('shows its original when the item uses it, and when there is no cut-out yet', () => {
    const keep = { id: 'p1', polish_params: { use_original: true } } as Row;
    expect(pictureKey('p1', item, assets, 'light', keep)).toBe('p1:orig');
    expect(pictureKey('p1', item, [asset('original', 'orig')], 'light')).toBe('p1:orig');
  });

  it('keeps an image its own picture', () => {
    const image = { id: 'i1', type: 'image', cover_asset_id: 'a-original' } as Row;
    expect(pictureKey('i1', image, [asset('original', 'orig')], 'light')).toBe('i1:orig');
  });
});

describe('"Add from collection"', () => {
  const row = (id: string) => ({ id, type: 'image', title: id }) as Row;
  const container = (id: string, items: Row[]): Container => ({ id, block: null, items });

  it('lists every member of the collection, the tab on show first, each once', () => {
    const a = row('a');
    const b = row('b');
    const c = row('c');
    const d = row('d');
    // The tab on show holds only a whiteboard: "Everything else" is empty, the items sit in rows
    // of another tab.
    const containers = [container('rest', [])];
    const page = {
      rows: new Map([
        ['r1', [a, b]],
        ['r2', [c, a]],
      ]),
      rest: [d],
    } as unknown as Page;
    expect(pickerItems(containers, page).map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
    // Items of the tab on show come first, in its order.
    const shown = [container('r2', [c, a]), container('rest', [d])];
    expect(pickerItems(shown, page).map((i) => i.id)).toEqual(['c', 'a', 'd', 'b']);
  });
});

describe('a picture of another shape', () => {
  const P1 = '01920000-0000-7000-8000-0000000000c1';
  const P2 = '01920000-0000-7000-8000-0000000000c2';
  const pic = (aspect: number, card = false): ItemPicture => ({
    key: `k${aspect}`,
    dataURL: `data:image/png;base64,${aspect}`,
    mimeType: 'image/png',
    aspect,
    ...(card ? { card: true } : {}),
  });
  /** Refits with the held picture being the one the item shows now, unless `keyOf` says not. */
  const fit = (
    els: BoardElement[],
    p: ItemPicture,
    ctx: Partial<RefitContext> = {},
  ): BoardElement[] => refitItems(els, new Map([[P1, p]]), { keyOf: () => p.key, now: 50, ...ctx });
  // Pinned while the original 4:3 photo showed: 240 × 180, centred on (100, 100).
  const pinned = (extra: Partial<BoardElement> = {}): BoardElement =>
    ({
      ...itemElement(P1, 4 / 3, { x: 100, y: 100 }, { id: 'e1', seed: 7, now: 1 }),
      ...extra,
    }) as BoardElement;
  /** Pinned before elements recorded their shape (no `customData.aspect`). */
  const old = (extra: Partial<BoardElement> = {}) => pinned({ customData: { item: P1 }, ...extra });

  it('re-fits the element to the new picture, centred, its long side kept', () => {
    const [out] = fit([pinned()], pic(1));
    expect(out).toMatchObject({ id: 'e1', width: 240, height: 240, x: -20, y: -20, updated: 50 });
    expect(out.version).toBe(2);
    expect(out.versionNonce).not.toBe(pinned().versionNonce);
    // What it was fitted to is kept, so a later look does not fit it again.
    expect(out.customData).toEqual({ item: P1, aspect: 1, fit: 'k1' });
    expect(fit([out], pic(1), { now: 60 })).toEqual([]);
  });

  it('keeps a tall element tall', () => {
    const tall = itemElement(P1, 0.5, { x: 0, y: 0 }, { id: 'e2', seed: 7, now: 1 });
    const [out] = fit([tall as BoardElement], pic(1));
    expect(out).toMatchObject({ width: 240, height: 240 });
  });

  it('keeps an element the user resized evenly re-fittable, its long side kept', () => {
    const [out] = fit([pinned({ width: 480, height: 360, x: -140, y: -80 })], pic(1));
    expect(out).toMatchObject({ width: 480, height: 480 });
  });

  it('leaves an element alone when the picture has its shape', () => {
    expect(fit([pinned()], pic(4 / 3))).toEqual([]);
    // An element the user has stretched on purpose keeps that shape: it was fitted to this picture.
    const stretched = pinned({ width: 400, customData: { item: P1, aspect: 4 / 3 } });
    expect(fit([stretched], pic(4 / 3))).toEqual([]);
  });

  it('never reshapes an element the user stretched, even for a new picture', () => {
    const stretched = pinned({ width: 400, customData: { item: P1, aspect: 4 / 3 } });
    expect(fit([stretched], pic(1))).toEqual([]);
  });

  it('never moves a locked or cropped element, or one arrows are bound to', () => {
    expect(fit([pinned({ locked: true })], pic(1))).toEqual([]);
    expect(fit([pinned({ crop: { x: 0, y: 0, width: 10, height: 10 } })], pic(1))).toEqual([]);
    expect(fit([pinned({ boundElements: [{ id: 'arrow1', type: 'arrow' }] })], pic(1))).toEqual([]);
    // An empty list (Excalidraw leaves one after an arrow is unbound) binds nothing.
    expect(fit([pinned({ boundElements: [] })], pic(1))).toHaveLength(1);
  });

  it('re-fits an element made before shapes were recorded only when its box is a shape its pinning gave', () => {
    // Its box is the item's photo (4:3), as pinning made it: the square cut-out re-fits it.
    const [out] = fit([old()], pic(1), { shapesOf: () => [4 / 3] });
    expect(out).toMatchObject({
      width: 240,
      height: 240,
      customData: { item: P1, aspect: 1, fit: 'k1' },
    });
    // An index card's shape was a pinning too (no picture then).
    const card = itemElement(P1, null, { x: 0, y: 0 }, { id: 'e4', seed: 7, now: 1 });
    expect(fit([card as BoardElement], pic(1))).toHaveLength(1);
    // A box no pinning gave (the user stretched it): left as it is, and so is one nothing is
    // known about.
    expect(fit([old({ width: 300 })], pic(1), { shapesOf: () => [4 / 3] })).toEqual([]);
    expect(fit([old()], pic(1))).toEqual([]);
    // Locked stays locked here too.
    expect(fit([old({ locked: true })], pic(1), { shapesOf: () => [4 / 3] })).toEqual([]);
  });

  it('never re-fits to a picture the item no longer shows (two browsers would flip it)', () => {
    // This browser still holds the 4:3 photo while the item shows its square cut-out now: the
    // element another browser fitted to the cut-out stays as it is.
    const square = pinned({ width: 240, height: 240, customData: { item: P1, aspect: 1 } });
    expect(fit([square], pic(4 / 3), { keyOf: () => 'k1' })).toEqual([]);
  });

  it('leaves an element fitted elsewhere to a picture this browser does not know yet', () => {
    // Another browser fitted it to the cut-out; this one has not pulled the cut-out's asset row,
    // so the photo is still the picture the item shows here.
    const fitted = pinned({
      width: 240,
      height: 240,
      customData: { item: P1, aspect: 1, fit: `${P1}:cut` },
    });
    expect(fit([fitted], pic(4 / 3), { knows: () => false })).toEqual([]);
    // It knows the cut-out and shows the photo anyway (the item uses its original now): re-fit.
    const [back] = fit([fitted], pic(4 / 3), { knows: (key) => key === `${P1}:cut` });
    expect(back).toMatchObject({ width: 240, height: 180 });
    expect(back.customData).toEqual({ item: P1, aspect: 4 / 3, fit: 'k1.3333333333333333' });
  });

  it('never re-fits to an index card (a picture this browser could not load)', () => {
    expect(fit([pinned()], pic(1.6, true))).toEqual([]);
  });

  it('skips deleted elements, elements of other items and items without a picture', () => {
    const other = pinned({ id: 'e3', customData: { item: P2 }, fileId: itemFileId(P2) });
    expect(fit([pinned({ isDeleted: true }), other], pic(1))).toEqual([]);
  });

  it('knows the pictures and shapes of an item’s own assets', () => {
    const sized = (role: string, sha: string, width: number, height: number, deleted = false) =>
      ({ ...asset(role, sha), width, height, deleted_at: deleted ? 'x' : null }) as Row;
    const list = [sized('original', 'orig', 400, 300), sized('icon', 'ico', 32, 32)];
    expect(pictureKnown('p1:orig', 'p1', list)).toBe(true);
    expect(pictureKnown('p1:cut', 'p1', list)).toBe(false);
    expect(pictureKnown('p2:orig', 'p1', list)).toBe(false);
    expect(pictureShapes([...list, sized('polished', 'cut', 10, 10, true)])).toEqual([4 / 3]);
  });

  it('records the shape an element is made for', () => {
    expect(itemElement(P1, 1, { x: 0, y: 0 }, { id: 'e', seed: 1, now: 1 }).customData).toEqual({
      item: P1,
      aspect: 1,
    });
    expect(itemElement(P1, null, { x: 0, y: 0 }, { id: 'e', seed: 1, now: 1 }).customData).toEqual({
      item: P1,
    });
  });
});

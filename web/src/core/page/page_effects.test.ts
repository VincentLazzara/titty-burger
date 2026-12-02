// vitest:page_effects (WP-10.65, ADR-0021 §4): effects on a collection page's header and
// background. The readability check (WCAG contrast of the page's text on the background's mean
// colour faded into the paper, 4.5:1); the page-colour inks; the specs the pickers bake (as the
// approved mockups draw them) and the choices read back from a saved one; the props (a `media`
// backdrop with its fade and provenance, `cover_fx`) validated on read; and the save paths: the
// baked file's collection_media row is written before the page names it, in one undo step, the
// previous header row is kept, and a replaced baked background goes (Undo brings it back).
import { describe, expect, it, vi } from 'vitest';
import { REF_SIDE, type EffectSpec, type Rgba } from '@/core/effects/types';
import { offlineAccount, seed } from '../../test/account';
import { PageEditor } from './editor';
import { pageBlockId } from './ids';
import { readMediaFx } from './media_fx';
import { buildPage, type Page } from './model';
import {
  BACKGROUND_EFFECTS,
  HEADER_EFFECTS,
  READABLE_RATIO,
  averageColor,
  backgroundChoiceOf,
  backgroundSpec,
  copyAsHeader,
  fadeToRead,
  headerChoiceOf,
  headerSpec,
  mediaBackdrop,
  mixHex,
  pageInks,
  photoBackdrop,
  readability,
  saveStyledBackground,
  saveStyledHeader,
  thumbSpec,
  type Bake,
} from './page_effects';
import {
  backdropCss,
  backdropDark,
  contrastRatio,
  normalizePageStyle,
  readPageProps,
  styleValue,
} from './style';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const P = pageBlockId(C);
const ITEM = '01920000-0000-7000-8000-0000000000a1';
const ASSET = '01920000-0000-7000-8000-0000000000b1';
const M1 = '01920000-0000-7000-8000-0000000000d1';
const M2 = '01920000-0000-7000-8000-0000000000d2';
const M3 = '01920000-0000-7000-8000-0000000000d3';

const INKS = { ink: '#24304a', accent: '#e2553f', paper: '#efe9dc' };

// -- readability ---------------------------------------------------------------------------------

describe('the readability check', () => {
  it('mixes in sRGB as the wash does', () => {
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000');
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#ff0000', '#0000ff', 0.25)).toBe('#bf0040');
  });

  it('is the WCAG contrast of the text on the mean colour faded into the paper', () => {
    // The mockup's case: a mid-tone dither of the page ink on its paper, faded 62%.
    const average = mixHex(INKS.ink, INKS.paper, 0.5);
    const r = readability({ text: INKS.ink, average, paper: INKS.paper, fade: 62 });
    expect(r.ground).toBe(mixHex(average, INKS.paper, 0.62));
    expect(r.ratio).toBeCloseTo(contrastRatio(INKS.ink, r.ground), 10);
    expect(r.ratio).toBeGreaterThanOrEqual(READABLE_RATIO);
    expect(r.ok).toBe(true);
    // Unfaded, the same picture is too dark under dark text.
    const raw = readability({ text: INKS.ink, average, paper: INKS.paper, fade: 0 });
    expect(raw.ground).toBe(average);
    expect(raw.ok).toBe(false);
    expect(raw.ratio).toBeLessThan(READABLE_RATIO);
  });

  it('warns exactly below 4.5:1, and caps the fade at 95%', () => {
    const black = readability({ text: '#000000', average: '#000000', paper: '#ffffff', fade: 100 });
    expect(black.ground).toBe(mixHex('#000000', '#ffffff', 0.95));
    for (let f = 0; f <= 95; f += 5) {
      const r = readability({ text: '#000000', average: '#000000', paper: '#ffffff', fade: f });
      expect(r.ok).toBe(r.ratio >= 4.5);
    }
  });

  it('finds the least fade that reads, or none', () => {
    const input = { text: INKS.ink, average: mixHex(INKS.ink, INKS.paper, 0.5), paper: INKS.paper };
    const f = fadeToRead(input)!;
    expect(f).toBeGreaterThan(0);
    expect(readability({ ...input, fade: f }).ok).toBe(true);
    expect(readability({ ...input, fade: f - 1 }).ok).toBe(false);
    // Text the colour of the paper never reads, however faded.
    expect(fadeToRead({ text: '#efe9dc', average: '#efe9dc', paper: '#efe9dc' })).toBeNull();
  });

  it('averages a picture as it lies on the paper (alpha composed over it)', () => {
    const img = (pixels: number[][]): Rgba => ({
      width: pixels.length,
      height: 1,
      data: new Uint8ClampedArray(pixels.flat()),
    });
    expect(
      averageColor(
        img([
          [0, 0, 0, 255],
          [255, 255, 255, 255],
        ]),
      ),
    ).toBe('#808080');
    // A transparent pixel is the paper.
    expect(averageColor(img([[0, 0, 0, 0]]), '#efe9dc')).toBe('#efe9dc');
    expect(
      averageColor(
        img([
          [255, 0, 0, 255],
          [0, 0, 255, 255],
        ]),
      ),
    ).toBe('#800080');
    expect(averageColor({ width: 0, height: 0, data: new Uint8ClampedArray() }, '#ABCDEF')).toBe(
      '#abcdef',
    );
  });
});

// -- inks ----------------------------------------------------------------------------------------

describe('page colours', () => {
  const fallback = { ink: '#17191c', paper: '#ffffff' };

  it('are the page’s own ink, accent and paper', () => {
    expect(
      pageInks({ docColor: '#EFE9DC', textColor: '#24304A', accent: '#E2553F' }, fallback),
    ).toEqual(INKS);
  });

  it('take the library’s ink and paper when the page sets none, and the ink as accent', () => {
    expect(pageInks({ docColor: null, textColor: null, accent: null }, fallback)).toEqual({
      ink: '#17191c',
      accent: '#17191c',
      paper: '#ffffff',
    });
  });

  it('swap an ink that would not show on the paper for black or white', () => {
    expect(
      pageInks({ docColor: '#f4f4f4', textColor: '#eeeeee', accent: null }, fallback).ink,
    ).toBe('#111111');
    expect(
      pageInks({ docColor: '#101215', textColor: '#1a1a1a', accent: null }, fallback).ink,
    ).toBe('#ffffff');
  });

  it('use the ink for an accent that vanishes on the paper', () => {
    expect(
      pageInks({ docColor: '#ffffff', textColor: '#222222', accent: '#fefefe' }, fallback).accent,
    ).toBe('#222222');
  });
});

// -- specs ---------------------------------------------------------------------------------------

describe('the specs the pickers bake', () => {
  it('offers the mockups’ tiles, in order', () => {
    expect(HEADER_EFFECTS).toEqual([
      'none',
      'halftone',
      'riso',
      'noisy_halftone',
      'dither',
      'overprint',
    ]);
    expect(BACKGROUND_EFFECTS).toEqual([
      'none',
      'dither',
      'halftone',
      'noisy_halftone',
      'ascii',
      'bitmap',
    ]);
  });

  it('draws the header in the page’s colours, or in riso inks', () => {
    expect(headerSpec('none', { mode: 'page', size: 7, inks: INKS })).toBeNull();
    expect(headerSpec('halftone', { mode: 'page', size: 7, inks: INKS })).toEqual({
      effect: 'halftone',
      preset: null,
      params: {
        shape: 'dot',
        cell: 7,
        angle: 45,
        contrast: 1.15,
        inks: [INKS.ink],
        paper: INKS.paper,
      },
      v: 1,
    });
    expect(headerSpec('riso', { mode: 'page', size: 7, inks: INKS })!.params).toMatchObject({
      inks: [INKS.accent, INKS.ink],
      paper: INKS.paper,
      cell: 2,
    });
    // No accent of its own (accent = ink): the second ink is the riso pink, not a second copy.
    const plain = { ...INKS, accent: INKS.ink };
    expect(headerSpec('riso', { mode: 'page', size: 7, inks: plain })!.params.inks).toEqual([
      '#ff48b0',
      INKS.ink,
    ]);
    expect(headerSpec('riso', { mode: 'riso', size: 7, inks: INKS })!.params).toMatchObject({
      inks: ['#ff48b0', '#0078bf'],
      paper: '#f4efe4',
    });
    expect(headerSpec('overprint', { mode: 'riso', size: 9, inks: INKS })!.params.inks).toEqual([
      '#00a0e9',
      '#e4007f',
      '#ffe100',
    ]);
    expect(headerSpec('dither', { mode: 'page', size: 12, inks: INKS })!.params).toMatchObject({
      method: 'bayer4',
      scale: 4,
    });
  });

  it('keeps the size within the control', () => {
    // On a dark page the multiplied prints turn the page's colours around, so they still show.
    const dark = { ink: '#ecebe8', accent: '#f2683a', paper: '#1d1f22' };
    expect(headerSpec('riso', { mode: 'page', size: 7, inks: dark })!.params).toMatchObject({
      inks: ['#f2683a', '#1d1f22'],
      paper: '#ecebe8',
    });
    expect(headerSpec('overprint', { mode: 'page', size: 7, inks: dark })!.params).toMatchObject({
      paper: '#ecebe8',
    });
    expect(headerSpec('halftone', { mode: 'page', size: 7, inks: dark })!.params).toMatchObject({
      inks: ['#ecebe8'],
      paper: '#1d1f22',
    });
    expect(headerSpec('halftone', { mode: 'page', size: 99, inks: INKS })!.params.cell).toBe(18);
    expect(headerSpec('halftone', { mode: 'page', size: -3, inks: INKS })!.params.cell).toBe(2);
    expect(backgroundSpec('bitmap', { scale: 50, inks: INKS })!.params.scale).toBe(10);
  });

  it('draws the background in the page ink on its paper, sized by the pattern size', () => {
    expect(backgroundSpec('none', { scale: 4, inks: INKS })).toBeNull();
    const params = (e: (typeof BACKGROUND_EFFECTS)[number]) =>
      backgroundSpec(e, { scale: 4, inks: INKS })!.params;
    expect(params('dither')).toEqual({
      method: 'bayer8',
      scale: 4,
      inks: [INKS.ink],
      paper: INKS.paper,
      contrast: 1,
    });
    expect(params('halftone').cell).toBe(12);
    expect(params('noisy_halftone').cell).toBe(8);
    expect(params('ascii')).toMatchObject({ cell: 12, color: 'ink' });
    expect(params('bitmap')).toMatchObject({ scale: 4, threshold: 0.6 });
  });

  it('reads a saved spec back as the picker’s choices', () => {
    for (const effect of HEADER_EFFECTS.filter((e) => e !== 'none')) {
      for (const mode of ['page', 'riso'] as const) {
        const s = headerSpec(effect, { mode, size: 9, inks: INKS });
        expect(headerChoiceOf(s)).toEqual({ effect, mode, size: 9 });
      }
    }
    for (const effect of BACKGROUND_EFFECTS.filter((e) => e !== 'none')) {
      expect(backgroundChoiceOf(backgroundSpec(effect, { scale: 3, inks: INKS }))).toEqual({
        effect,
        scale: 3,
      });
    }
    const crt: EffectSpec = { effect: 'crt', preset: 'arcade', params: {}, v: 1 };
    expect(headerChoiceOf(crt)).toBeNull();
    expect(backgroundChoiceOf(null)).toBeNull();
  });

  it('draws a tile’s pattern at 0.6 of its page size, scaling only pixel sizes', () => {
    const s = headerSpec('riso', { mode: 'page', size: 9, inks: INKS })!;
    const tile = thumbSpec(s, 96);
    const k = (0.6 * REF_SIDE) / 96;
    expect(tile.params.cell).toBeCloseTo((s.params.cell as number) * k, 2);
    expect(tile.params.misreg).toBeCloseTo((s.params.misreg as number) * k, 2);
    expect(tile.params.grain).toBe(s.params.grain);
    expect(tile.params.inks).toEqual(s.params.inks);
    // The spec itself is untouched.
    expect(s.params.cell).toBe(3);
  });
});

// -- props ---------------------------------------------------------------------------------------

const SPEC = headerSpec('halftone', { mode: 'page', size: 7, inks: INKS })!;

describe('props', () => {
  it('read a media backdrop with its fade and provenance', () => {
    const props = readPageProps({
      backdrop: {
        kind: 'media',
        value: M1.toUpperCase(),
        mode: 'faded',
        blur: 0,
        fade: 62.4,
        fx: { source: { kind: 'item', id: ITEM }, spec: SPEC },
      },
    });
    expect(props.backdrop).toEqual({
      kind: 'media',
      value: M1,
      mode: 'faded',
      blur: 0,
      fade: 62,
      fx: { source: { kind: 'item', id: ITEM }, spec: SPEC },
    });
  });

  it('drop what is not valid: no id, a fade out of range clamps, a bad fx goes', () => {
    expect(readPageProps({ backdrop: { kind: 'media', value: 'nope', mode: 'faded' } })).toEqual(
      {},
    );
    expect(
      readPageProps({ backdrop: { kind: 'media', value: M1, mode: 'faded', fade: 300 } }).backdrop
        ?.fade,
    ).toBe(95);
    const bad = readPageProps({
      backdrop: { kind: 'media', value: M1, fx: { source: { kind: 'web', id: ITEM } } },
    });
    expect(bad.backdrop).toEqual({ kind: 'media', value: M1, mode: 'immersive', blur: 0 });
    // A fade means nothing on a color.
    expect(
      readPageProps({ backdrop: { kind: 'color', value: '#ffffff', fade: 40 } }).backdrop,
    ).toEqual({ kind: 'color', value: '#ffffff', mode: 'immersive', blur: 0 });
    // An image backdrop keeps its fade (Photo with "Fade into page colour").
    expect(photoBackdrop(ITEM, 40)).toEqual({
      kind: 'image',
      value: ITEM,
      mode: 'faded',
      blur: 0,
      fade: 40,
    });
    expect(readPageProps({ backdrop: photoBackdrop(ITEM, 40) }).backdrop).toEqual(
      photoBackdrop(ITEM, 40),
    );
  });

  it('read cover_fx, which only describes an uploaded cover', () => {
    const fx = { source: { kind: 'media', id: M1 }, spec: SPEC };
    expect(readPageProps({ cover_media: M2, cover_fx: fx }).cover_fx).toEqual(fx);
    expect(normalizePageStyle({ cover_media: M2, cover_fx: fx }).coverFx).toEqual(fx);
    expect(normalizePageStyle({ cover: ITEM, cover_fx: fx }).coverFx).toBeNull();
    expect(styleValue('cover_fx', null)).toBeNull();
    expect(
      styleValue('cover_fx', { spec: { effect: 'sparkles', v: 1, params: {} } }),
    ).toBeUndefined();
  });

  it('validate provenance: sources by kind, a spec this build draws, a small spec', () => {
    expect(
      readMediaFx({ source: { kind: 'asset', id: ASSET, item_id: ITEM }, spec: null }),
    ).toEqual({
      source: { kind: 'asset', id: ASSET, item_id: ITEM },
      spec: null,
    });
    expect(readMediaFx({ source: { kind: 'asset', id: ASSET } })).toBeUndefined();
    expect(readMediaFx({ spec: { ...SPEC, v: 2 } })).toBeUndefined();
    expect(readMediaFx({ spec: { ...SPEC, params: { junk: 'x'.repeat(5000) } } })).toBeUndefined();
    expect(readMediaFx({ spec: SPEC })).toEqual({ source: null, spec: SPEC });
    expect(readMediaFx({})).toBeUndefined();
  });

  it('draw a media backdrop as an image, washed by its fade', () => {
    const style = normalizePageStyle({
      doc_color: '#efe9dc',
      backdrop: mediaBackdrop(M1, 40, { source: { kind: 'item', id: ITEM }, spec: SPEC }),
    });
    const css = backdropCss(style, 'blob:http://localhost/abc');
    expect(css.backgroundImage).toBe(
      'linear-gradient(rgba(239, 233, 220, 0.4), rgba(239, 233, 220, 0.4)), url("blob:http://localhost/abc")',
    );
    expect(css.backgroundSize).toBe('cover');
    // No URL from elsewhere reaches the CSS.
    expect(backdropCss(style, 'https://example.com/x.png')).toEqual({});
    expect(backdropDark(style)).toBe(false);
    // Unfaded: immersive.
    expect(mediaBackdrop(M1, 0, { source: null, spec: SPEC }).mode).toBe('immersive');
  });
});

// -- saving --------------------------------------------------------------------------------------

const baked = (text: string): Awaited<ReturnType<Bake>> => ({
  blob: new Blob([text], { type: 'image/webp' }),
  mime: 'image/webp',
  width: 2048,
  height: 1152,
  sha256: text.charCodeAt(0).toString(16).padStart(2, '0').repeat(32),
});

async function editor() {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Shoes', deleted_at: null, field_versions: {} } },
  ]);
  const writes: { op: string; entity: string; id: string; fields?: Record<string, unknown> }[] = [];
  const write = account.write.bind(account);
  const del = account.delete.bind(account);
  account.write = (entity, id, fields) => {
    writes.push({ op: 'write', entity, id, fields: structuredClone(fields) });
    return write(entity, id, fields);
  };
  account.delete = (entity, id) => {
    writes.push({ op: 'delete', entity, id });
    return del(entity, id);
  };
  let page: Page = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  const refresh = async () => {
    page = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: await account.store.rows('collection_places'),
      members: [],
    });
  };
  const ed = new PageEditor(account, C, () => page, { seed: () => null });
  const run = async (fn: (e: PageEditor) => Promise<unknown>) => {
    await fn(ed);
    await refresh();
  };
  await run((e) => e.ensurePage());
  writes.length = 0;
  const style = async () =>
    normalizePageStyle((await account.store.row('page_blocks', P))?.block_props);
  const live = async () =>
    (await account.store.rows('collection_media')).filter((r) => r.deleted_at == null);
  return { account, ed, run, writes, style, live };
}

const upload = {
  bytes: new TextEncoder().encode('upload'),
  mime: 'image/png',
  width: 1600,
  height: 900,
};

describe('Save header', () => {
  it('bakes from the source, writes the row first, then names it with its provenance', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, upload));
    h.writes.length = 0;
    const source = new Blob(['source']);
    const bake = vi.fn<Bake>(async () => baked('a'));
    await h.run((e) =>
      saveStyledHeader(e, { id: M2, source, from: { kind: 'media', id: M1 }, spec: SPEC, bake }),
    );
    expect(bake).toHaveBeenCalledWith(source, SPEC);
    expect(h.writes.map((w) => `${w.op} ${w.entity}`)).toEqual([
      'write collection_media',
      'write page_blocks',
    ]);
    expect(h.writes[0]).toMatchObject({
      id: M2,
      fields: {
        collection_id: C,
        role: 'cover',
        mime: 'image/webp',
        width: 2048,
        height: 1152,
        sha256: baked('a').sha256,
        state: 'pending_upload',
      },
    });
    expect(h.writes[1].fields).toEqual({
      block_props: {
        cover_media: M2,
        cover_fx: { source: { kind: 'media', id: M1 }, spec: SPEC },
      },
    });
    // The previous header row is kept: switch back with Plain, or Undo.
    expect((await h.live()).map((r) => r.id).sort()).toEqual([M1, M2]);
    expect(await h.style()).toMatchObject({
      coverMedia: M2,
      coverFx: { source: { kind: 'media', id: M1 }, spec: SPEC },
    });
    // The bytes and the upload queue entry are the baked file's.
    expect(new TextDecoder().decode((await h.account.store.getBytes(M2))!)).toBe('a');
    expect((await h.account.store.uploads()).map((u) => u.assetId)).toContain(M2);
  });

  it('is one undo step: Undo puts the old header back and deletes the new row', async () => {
    const h = await editor();
    await h.run((e) => e.setStyle({ cover: ITEM }));
    await h.run((e) =>
      saveStyledHeader(e, {
        id: M2,
        source: new Blob(['s']),
        from: { kind: 'item', id: ITEM },
        spec: SPEC,
        bake: async () => baked('b'),
      }),
    );
    expect(await h.style()).toMatchObject({ cover: null, coverMedia: M2 });
    await h.run((e) => e.undo());
    expect(await h.style()).toMatchObject({ cover: ITEM, coverMedia: null, coverFx: null });
    expect(await h.live()).toEqual([]);
  });

  it('writes nothing when the bake fails', async () => {
    const h = await editor();
    await expect(
      h.run((e) =>
        saveStyledHeader(e, {
          id: M2,
          source: new Blob(['s']),
          from: null,
          spec: SPEC,
          bake: async () => {
            throw new Error('crashed');
          },
        }),
      ),
    ).rejects.toThrow('crashed');
    expect(h.writes).toEqual([]);
  });

  it('Plain (back to the source) and any other cover change clear cover_fx', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, upload));
    await h.run((e) =>
      saveStyledHeader(e, {
        id: M2,
        source: new Blob(['s']),
        from: { kind: 'media', id: M1 },
        spec: SPEC,
        bake: async () => baked('c'),
      }),
    );
    h.writes.length = 0;
    await h.run((e) => e.setStyle({ cover_media: M1 }));
    expect(h.writes.find((w) => w.entity === 'page_blocks')?.fields).toEqual({
      block_props: { cover_media: M1, cover_fx: null },
    });
    expect(await h.style()).toMatchObject({ coverMedia: M1, coverFx: null });
  });

  it('"Use as page header" copies a version’s bytes into a new header, keeping the old one', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, upload));
    h.writes.length = 0;
    await h.run((e) =>
      copyAsHeader(e, {
        id: M2,
        file: {
          bytes: new TextEncoder().encode('version'),
          mime: 'image/png',
          width: 800,
          height: 600,
        },
        from: { kind: 'asset', id: ASSET, item_id: ITEM },
        spec: SPEC,
      }),
    );
    expect(h.writes.map((w) => `${w.op} ${w.entity}`)).toEqual([
      'write collection_media',
      'write page_blocks',
    ]);
    expect((await h.live()).map((r) => r.id).sort()).toEqual([M1, M2]);
    expect((await h.style()).coverFx).toEqual({
      source: { kind: 'asset', id: ASSET, item_id: ITEM },
      spec: SPEC,
    });
  });
});

describe('Save background', () => {
  const BG = backgroundSpec('dither', { scale: 4, inks: INKS })!;
  const save = (h: Awaited<ReturnType<typeof editor>>, id: string, text: string, fade = 62) =>
    h.run((e) =>
      saveStyledBackground(e, {
        id,
        source: new Blob(['photo']),
        from: { kind: 'item', id: ITEM },
        spec: BG,
        fade,
        bake: async () => baked(text),
      }),
    );

  it('writes the row, then a faded media backdrop that names it', async () => {
    const h = await editor();
    await save(h, M1, 'd');
    expect(h.writes.map((w) => `${w.op} ${w.entity}`)).toEqual([
      'write collection_media',
      'write page_blocks',
    ]);
    expect(h.writes[1].fields).toEqual({
      block_props: {
        backdrop: {
          kind: 'media',
          value: M1,
          mode: 'faded',
          blur: 0,
          fade: 62,
          fx: { source: { kind: 'item', id: ITEM }, spec: BG },
        },
      },
    });
    expect((await h.style()).backdrop).toMatchObject({ kind: 'media', value: M1, fade: 62 });
  });

  it('replacing a baked background deletes its row; Undo brings both back', async () => {
    const h = await editor();
    await save(h, M1, 'e');
    h.writes.length = 0;
    await save(h, M2, 'f', 30);
    expect(h.writes.map((w) => `${w.op} ${w.entity}`)).toEqual([
      'write collection_media',
      'write page_blocks',
      'delete collection_media',
    ]);
    expect((await h.live()).map((r) => r.id)).toEqual([M2]);
    await h.run((e) => e.undo());
    const live = await h.live();
    expect(live).toHaveLength(1);
    // The old row comes back under a new id with the same bytes, and the backdrop follows it.
    const first = await h.account.store.row('collection_media', M1);
    expect(live[0].sha256).toBe(first?.sha256);
    expect((await h.style()).backdrop).toMatchObject({
      kind: 'media',
      value: live[0].id,
      fade: 62,
    });
  });

  it('a change of mode or blur keeps the same baked picture', async () => {
    const h = await editor();
    await save(h, M1, 'g');
    const b = (await h.style()).backdrop;
    h.writes.length = 0;
    await h.run((e) => e.setStyle({ backdrop: { ...b, blur: 18 } }));
    expect(h.writes.map((w) => `${w.op} ${w.entity}`)).toEqual(['write page_blocks']);
    expect((await h.live()).map((r) => r.id)).toEqual([M1]);
  });

  it('Photo writes the item backdrop with its fade, and the baked row goes', async () => {
    const h = await editor();
    await save(h, M3, 'h');
    await h.run((e) => e.setStyle({ backdrop: photoBackdrop(ITEM, 50) }));
    expect((await h.style()).backdrop).toEqual(photoBackdrop(ITEM, 50));
    expect(await h.live()).toEqual([]);
  });
});

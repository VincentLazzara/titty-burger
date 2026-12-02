// vitest:page_style_faces (WP-10.27, R-42 to R-47, ADR-0015 §2): a collection page's look keys
// (backdrop.live and its motion, texture, card_faces, caption_style, spacing) are validated on
// read and on write; `live` stays only on a gradient with a live preset, and an older build that
// knows none of this still draws the gradient; a patch of one key leaves the others (a map
// write); faces are validated per kind; the new backdrops and the live presets are data.
import { describe, expect, it } from 'vitest';
import { hasMessage } from '@/messages/t';
import { offlineAccount, seed } from '../../test/account';
import { PageEditor } from './editor';
import {
  CAPTION_STYLES,
  FACES,
  FACE_IDS,
  FACE_KINDS,
  HOME_FACES,
  SPACINGS,
  faceFor,
  faceKind,
} from './faces';
import { pageBlockId } from './ids';
import { buildPage, type Page } from './model';
import {
  BACKDROPS,
  DEFAULT_STYLE,
  LIVE_PRESETS,
  PRESETS,
  TEXTURES,
  backdropCss,
  liveSpeed,
  livePreset,
  normalizePageStyle,
  presetPatch,
  readPageProps,
  styleValue,
} from './style';

describe('faces (C9)', () => {
  it('lists the faces of R-47 per kind, each with its Home face', () => {
    expect(FACES).toEqual({
      image: ['plain', 'polaroid', 'slow_polaroid', 'postcard', 'glass'],
      link: ['site', 'placard', 'postcard', 'editorial', 'glass'],
      note: ['notepad', 'journal', 'sticky', 'placard'],
      text: ['placard', 'editorial', 'sticky', 'notepad'],
      product: ['catalog', 'editorial', 'polaroid'],
      lot: ['countdown', 'ticket', 'catalog'],
      file: ['placard', 'plain'],
    });
    expect(HOME_FACES).toEqual({
      image: 'glass',
      link: 'site',
      note: 'notepad',
      text: 'placard',
      product: 'catalog',
      lot: 'countdown',
      file: 'placard',
    });
    for (const kind of FACE_KINDS) {
      expect(FACES[kind]).toContain(HOME_FACES[kind]);
      for (const f of FACES[kind]) expect(FACE_IDS).toContain(f);
    }
    expect(new Set(Object.values(FACES).flat())).toEqual(new Set(FACE_IDS));
    expect(CAPTION_STYLES).toEqual(['plain', 'glass', 'placard', 'sticky']);
    expect(SPACINGS).toEqual({ compact: 12, regular: 20, airy: 32 });
  });

  it.each([
    ['image', 'image'],
    ['snip', 'image'],
    ['link', 'link'],
    ['bookmark', 'link'],
    ['article', 'link'],
    ['video', 'link'],
    ['note', 'note'],
    ['text', 'text'],
    ['product', 'product'],
    ['auction', 'lot'],
    ['file', 'file'],
  ])('a %s item has the %s face kind', (type, kind) => {
    expect(faceKind({ type })).toBe(kind);
  });

  it('gives an unknown type a face kind', () => {
    expect(faceKind({ type: 'hologram', url: 'https://example.com' })).toBe('link');
    expect(faceKind({ type: 'hologram' })).toBe('text');
    expect(faceKind({})).toBe('text');
  });

  it('uses the Home face for a kind the page leaves unset', () => {
    expect(faceFor({}, 'image')).toBe('glass');
    expect(faceFor({ image: 'polaroid' }, 'image')).toBe('polaroid');
    expect(faceFor({ image: 'polaroid' }, 'lot')).toBe('countdown');
  });

  it('names every face, kind, caption style and spacing', () => {
    for (const id of FACE_IDS) expect(hasMessage(`customize.face.${id}`), id).toBe(true);
    for (const kind of FACE_KINDS) expect(hasMessage(`customize.kind.${kind}`), kind).toBe(true);
    for (const c of CAPTION_STYLES) expect(hasMessage(`customize.caption.${c}`), c).toBe(true);
    for (const s of Object.keys(SPACINGS))
      expect(hasMessage(`customize.spacing.${s}`), s).toBe(true);
    for (const x of TEXTURES) expect(hasMessage(`customize.texture.${x}`), x).toBe(true);
  });
});

describe('the look keys on read', () => {
  it('keeps valid values', () => {
    expect(
      readPageProps({
        texture: 'grain',
        card_faces: { image: 'polaroid', lot: 'ticket', note: 'sticky' },
        caption_style: 'glass',
        spacing: 'airy',
      }),
    ).toEqual({
      texture: 'grain',
      card_faces: { image: 'polaroid', note: 'sticky', lot: 'ticket' },
      caption_style: 'glass',
      spacing: 'airy',
    });
  });

  it.each([
    ['texture', 'sparkles'],
    ['texture', 3],
    ['caption_style', 'neon'],
    ['spacing', 'cozy'],
    ['spacing', 20],
    ['card_faces', 'polaroid'],
    ['card_faces', ['polaroid']],
    ['card_faces', {}],
    ['card_faces', { image: 'countdown' }],
    ['card_faces', { hologram: 'plain' }],
  ])('drops an invalid %s (%j)', (key, value) => {
    expect(readPageProps({ [key]: value })).toEqual({});
  });

  it('validates faces per kind, keeping the valid ones', () => {
    expect(
      readPageProps({ card_faces: { image: 'notepad', lot: 'ticket', file: 'plain', x: 1 } })
        .card_faces,
    ).toEqual({ lot: 'ticket', file: 'plain' });
  });

  it('shows the defaults on a page without them', () => {
    const style = normalizePageStyle({});
    expect(style).toMatchObject({
      texture: 'none',
      cardFaces: {},
      captionStyle: null,
      spacing: 'regular',
    });
    expect(DEFAULT_STYLE).toMatchObject({
      texture: 'none',
      cardFaces: {},
      captionStyle: null,
      spacing: 'regular',
    });
    expect(
      normalizePageStyle({
        texture: 'dots',
        card_faces: { text: 'editorial' },
        caption_style: 'sticky',
        spacing: 'compact',
      }),
    ).toMatchObject({
      texture: 'dots',
      cardFaces: { text: 'editorial' },
      captionStyle: 'sticky',
      spacing: 'compact',
    });
  });

  it('validates each key for a write; null clears it', () => {
    expect(styleValue('texture', 'graph')).toBe('graph');
    expect(styleValue('texture', 'paper')).toBeUndefined();
    expect(styleValue('texture', 'velvet')).toBeUndefined();
    expect(styleValue('texture', null)).toBeNull();
    expect(styleValue('card_faces', { image: 'postcard' })).toEqual({ image: 'postcard' });
    expect(styleValue('card_faces', { image: 'ticket' })).toBeUndefined();
    expect(styleValue('caption_style', 'placard')).toBe('placard');
    expect(styleValue('spacing', 'airy')).toBe('airy');
  });
});

/** Every color in a CSS value as "r,g,b": hex colors and rgb()/rgba() alike. */
function rgbs(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/#([0-9a-f]{6})\b|rgba?\((\d+),\s*(\d+),\s*(\d+)/gi)) {
    if (m[1]) out.push([0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).join(','));
    else out.push([m[2], m[3], m[4]].join(','));
  }
  return out;
}

describe('live backdrops (R-42, R-43)', () => {
  const read = (backdrop: unknown) => readPageProps({ backdrop }).backdrop;

  it('keeps live on a gradient with a live preset, with its motion', () => {
    expect(read({ kind: 'gradient', value: 'sunrise', live: true })).toEqual({
      kind: 'gradient',
      value: 'sunrise',
      mode: 'immersive',
      blur: 0,
      live: true,
    });
    expect(read({ kind: 'gradient', value: 'aurora', live: true, motion: 'slow' })).toEqual({
      kind: 'gradient',
      value: 'aurora',
      mode: 'immersive',
      blur: 0,
      live: true,
      motion: 'slow',
    });
  });

  it.each([
    ['a gradient without a preset', { kind: 'gradient', value: 'golden_hour', live: true }],
    ['a custom gradient', { kind: 'gradient', value: 'linear:90:#112233:#445566', live: true }],
    ['a pattern', { kind: 'pattern', value: 'paper', live: true }],
    ['a color', { kind: 'color', value: '#123456', live: true }],
    ['a live flag that is not true', { kind: 'gradient', value: 'sunrise', live: 'yes' }],
  ])('drops live on %s', (_, backdrop) => {
    const b = read(backdrop)!;
    expect(b).toBeDefined();
    expect(b.live).toBeUndefined();
    expect(b.motion).toBeUndefined();
    expect(livePreset(b)).toBeNull();
  });

  it('drops a motion without live, or an unknown one', () => {
    expect(read({ kind: 'gradient', value: 'sunrise', motion: 'slow' })!.motion).toBeUndefined();
    expect(
      read({ kind: 'gradient', value: 'sunrise', live: true, motion: 'wild' })!.motion,
    ).toBeUndefined();
  });

  it('an older build keeps the gradient: the stored backdrop is the old one plus the flag', () => {
    const stored = { kind: 'gradient', value: 'dusk', mode: 'faded', blur: 18, live: true };
    // What a build before WP-10.27 kept of a backdrop: these four keys, nothing else.
    const old = (b: object) => {
      const { kind, value, mode, blur } = b as Record<string, unknown>;
      return { kind, value, mode, blur };
    };
    const now = read(stored)!;
    expect(old(now)).toEqual(old(stored));
    // Without WebGL, and on an older build, the page shows the gradient's own CSS.
    const live = normalizePageStyle({ backdrop: stored });
    const plain = normalizePageStyle({ backdrop: old(stored) });
    expect(backdropCss(live)).toEqual(backdropCss(plain));
    expect(backdropCss(live).backgroundImage).toContain(BACKDROPS.dusk.image);
  });

  it('names the live preset only when live', () => {
    expect(livePreset({ kind: 'gradient', value: 'tide', mode: 'immersive', blur: 0 })).toBeNull();
    expect(
      livePreset({ kind: 'gradient', value: 'tide', mode: 'immersive', blur: 0, live: true }),
    ).toBe('tide');
  });

  it('has the nine presets of R-43, each a gradient, slow, with the gradient’s own colors', () => {
    expect(Object.keys(LIVE_PRESETS).sort()).toEqual(
      [
        'aurora',
        'darkroom',
        'dusk',
        'meadow',
        'midnight_mesh',
        'sakura',
        'sunrise',
        'sunset',
        'tide',
      ].sort(),
    );
    const shaders = Object.fromEntries(
      Object.entries(LIVE_PRESETS).map(([id, p]) => [
        id,
        p.shader + (p.shape ? `:${p.shape}` : ''),
      ]),
    );
    expect(shaders).toEqual({
      sunrise: 'mesh',
      sunset: 'mesh',
      sakura: 'mesh',
      meadow: 'grain:wave',
      tide: 'grain:ripple',
      aurora: 'mesh',
      dusk: 'mesh',
      darkroom: 'warp',
      midnight_mesh: 'mesh',
    });
    for (const [id, p] of Object.entries(LIVE_PRESETS)) {
      const def = BACKDROPS[id];
      expect(def?.kind, id).toBe('gradient');
      expect(p.dark, id).toBe(def.dark);
      for (const motion of ['calm', 'slow'] as const) {
        const s = liveSpeed(id, motion);
        expect(s, `${id} ${motion}`).toBeGreaterThanOrEqual(0.15);
        expect(s, `${id} ${motion}`).toBeLessThanOrEqual(0.35);
      }
      expect(liveSpeed(id, 'slow')).toBeLessThan(liveSpeed(id, 'calm'));
      const stops = rgbs(`${def.color} ${def.image}`);
      for (const c of [...p.colors, ...(p.colorBack ? [p.colorBack] : [])]) {
        expect(stops, `${id} ${c}`).toContain(rgbs(c)[0]);
      }
    }
  });
});

describe('the new backdrops (R-45)', () => {
  it('ports the opensourceui backdrops as data, named', () => {
    const gradients = [
      'frost_mesh',
      'mint_lagoon',
      'sand_drift',
      'midnight_mesh',
      'ember',
      'teal_depth',
    ];
    const patterns = ['terrazzo', 'linen_weave', 'fine_grain'];
    for (const id of gradients) expect(BACKDROPS[id]?.kind, id).toBe('gradient');
    for (const id of patterns) expect(BACKDROPS[id]?.kind, id).toBe('pattern');
    for (const id of [...gradients, ...patterns]) {
      expect(hasMessage(`page.backdrop.${id}`), id).toBe(true);
      // Layers of gradients, not blurred boxes: no filter, nothing but CSS images.
      expect(BACKDROPS[id].image).toMatch(/gradient\(/);
    }
    for (const id of ['midnight_mesh', 'ember', 'teal_depth'])
      expect(BACKDROPS[id].dark).toBe(true);
    for (const id of ['frost_mesh', 'mint_lagoon', 'sand_drift', 'terrazzo', 'linen_weave'])
      expect(BACKDROPS[id].dark).toBe(false);
  });

  it('gives every layer list a size and position per layer when it has any', () => {
    for (const [id, b] of Object.entries(BACKDROPS)) {
      const layers = b.image.split(/,(?![^(]*\))/).length;
      if (b.size) expect(b.size.split(',').length, id).toBeLessThanOrEqual(layers);
    }
  });
});

describe('presets and the look keys', () => {
  it('a preset pick clears the page’s texture with its look, not its faces or spacing', () => {
    const patch = presetPatch('ink');
    expect(patch.texture).toBeNull();
    expect('card_faces' in patch).toBe(false);
    expect('caption_style' in patch).toBe(false);
    expect('spacing' in patch).toBe(false);
  });

  it('every preset’s texture is valid and names a preset of its own', () => {
    for (const p of PRESETS) expect(TEXTURES).toContain(p.texture);
    expect(PRESETS.some((p) => p.texture !== 'none')).toBe(true);
  });
});

// -- a patch of one key is a map write -------------------------------------------------------

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const P = pageBlockId(C);

async function editor() {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
  ]);
  const writes: Record<string, unknown>[] = [];
  const write = account.write.bind(account);
  account.write = (entity, id, fields) => {
    if (entity === 'page_blocks') writes.push(structuredClone(fields));
    return write(entity, id, fields);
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
  const run = async (fn: (e: PageEditor) => Promise<void>) => {
    await fn(ed);
    await refresh();
  };
  await run((e) => e.ensurePage());
  writes.length = 0;
  return { account, run, writes, page: () => page };
}

describe('writes', () => {
  it('a patch of one look key writes that key only and leaves the others', async () => {
    const h = await editor();
    await h.run((e) =>
      e.setStyle({
        preset: 'dusk',
        texture: 'grain',
        spacing: 'airy',
        backdrop: { kind: 'gradient', value: 'dusk', mode: 'immersive', blur: 0, live: true },
      }),
    );
    h.writes.length = 0;
    await h.run((e) => e.setStyle({ card_faces: { image: 'polaroid' } }));
    expect(h.writes).toEqual([{ block_props: { card_faces: { image: 'polaroid' } } }]);
    await h.run((e) => e.setStyle({ caption_style: 'glass' }));
    expect(h.writes.at(-1)).toEqual({ block_props: { caption_style: 'glass' } });
    const row = await h.account.store.row('page_blocks', P);
    expect(row?.block_props).toMatchObject({
      preset: 'dusk',
      texture: 'grain',
      spacing: 'airy',
      card_faces: { image: 'polaroid' },
      caption_style: 'glass',
      backdrop: { kind: 'gradient', value: 'dusk', live: true },
    });
    expect(h.page().style).toMatchObject({
      texture: 'grain',
      spacing: 'airy',
      cardFaces: { image: 'polaroid' },
      captionStyle: 'glass',
      backdrop: { live: true },
    });
  });

  it('drops an invalid look value from a write', async () => {
    const h = await editor();
    await h.run((e) => e.setStyle({ texture: 'velvet', card_faces: { lot: 'polaroid' } }));
    expect(h.writes).toEqual([]);
  });
});

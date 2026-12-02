// @vitest-environment jsdom
// vitest:collection_icon (collection icons and title styles, 2026-11-21): the `icon` and
// `title_style` page props are validated on read (good and bad values, oversize data: URIs,
// non-hex colors, unknown kinds) and kept by a preset pick; a collection without an icon gets a
// keyword's glyph or its monogram; IconTile draws letters and emoji without text nodes and a
// picture only through <img> or a mask; writeCollectionProps writes the page block from outside
// the page, created as the page editor creates it.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { offlineAccount, seed } from '../../test/account';
import {
  defaultIcon,
  KEYWORD_GLYPHS,
  MAX_ICON_SRC,
  monogram,
  readIcon,
  readTitleStyle,
  resolveIcon,
  suggestedGlyphs,
  type CollectionIcon,
} from '@/core/page/identity_props';
import { pageBlockId } from '@/core/page/ids';
import {
  contrastRatio,
  normalizePageStyle,
  presetPatch,
  readPageProps,
  styleValue,
} from '@/core/page/style';
import { writeCollectionProps } from '@/data/collection_props';
import { IconTile, tintOver } from './CollectionIcon';
import { glyphNow, loadGlyph, STATIC_GLYPHS } from './glyphs';

afterEach(cleanup);

// The lazy Lucide set, with a switch to make its next load fail (a dropped network, or a deploy
// that removed the old chunk).
const lucide = vi.hoisted(() => ({ failNext: false }));
vi.mock('lucide-react/dynamicIconImports', async (importOriginal) => {
  const real = await importOriginal<{ default: unknown }>();
  return {
    get default() {
      if (lucide.failNext) {
        lucide.failNext = false;
        throw new Error('chunk failed to load');
      }
      return real.default;
    },
  };
});

const PNG = `data:image/png;base64,${'iVBORw0KGgo'.padEnd(64, 'A')}=`;
const SVG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')}`;

describe('the icon prop', () => {
  it('keeps valid icons and their hex colors', () => {
    expect(readIcon({ kind: 'glyph', name: 'disc-3', fg: '#AA3300', bg: null })).toEqual({
      kind: 'glyph',
      name: 'disc-3',
      fg: '#aa3300',
      bg: null,
    });
    expect(readIcon({ kind: 'emoji', value: ' 🛁 ' })).toEqual({ kind: 'emoji', value: '🛁' });
    expect(readIcon({ kind: 'emoji', value: '👩‍👩‍👧‍👦' })).toEqual({ kind: 'emoji', value: '👩‍👩‍👧‍👦' });
    expect(readIcon({ kind: 'letters', value: 'Wd', bg: '#ffeedd' })).toEqual({
      kind: 'letters',
      value: 'Wd',
      bg: '#ffeedd',
    });
    expect(readIcon({ kind: 'image', src: PNG })).toEqual({ kind: 'image', src: PNG });
    expect(readIcon({ kind: 'image', src: SVG, mono: true })).toEqual({
      kind: 'image',
      src: SVG,
      mono: true,
    });
  });

  it('drops invalid icons and invalid fields', () => {
    const bad: unknown[] = [
      null,
      'house',
      [],
      { kind: 'svg', src: SVG },
      { kind: 'glyph' },
      { kind: 'glyph', name: 'House' },
      { kind: 'glyph', name: '../x' },
      { kind: 'glyph', name: 'a'.repeat(49) },
      { kind: 'emoji', value: '' },
      { kind: 'emoji', value: 'x'.repeat(17) },
      { kind: 'letters', value: 'ABCD' },
      { kind: 'letters', value: '   ' },
      { kind: 'letters', value: 'a\nb' },
      { kind: 'image', src: 'https://example.com/i.png' },
      { kind: 'image', src: 'data:image/jpeg;base64,AAAA' },
      { kind: 'image', src: 'data:text/html;base64,AAAA' },
      { kind: 'image', src: `data:image/svg+xml,<svg onload="x"/>` },
      { kind: 'image', src: `data:image/png;base64,${'A'.repeat(MAX_ICON_SRC)}` },
    ];
    for (const v of bad) expect(readIcon(v), JSON.stringify(v)?.slice(0, 60)).toBeUndefined();
    // Non-hex colors are left out; the icon stays.
    expect(readIcon({ kind: 'glyph', name: 'gift', fg: 'red', bg: 'rgb(0,0,0)' })).toEqual({
      kind: 'glyph',
      name: 'gift',
    });
    // mono describes only an SVG.
    expect(readIcon({ kind: 'image', src: PNG, mono: true })).toEqual({ kind: 'image', src: PNG });
  });

  it('reads through the page props, writes through styleValue, and survives a preset pick', () => {
    const icon = { kind: 'glyph', name: 'bath' };
    const title = { font: 'fraunces', weight: 612, effect: 'ink' };
    expect(readPageProps({ icon, title_style: title, junk: 1 })).toEqual({
      icon,
      title_style: { font: 'fraunces', weight: 600, effect: 'ink' },
    });
    expect(readPageProps({ icon: { kind: 'nope' }, title_style: 'bold' })).toEqual({});
    const style = normalizePageStyle(JSON.stringify({ icon, title_style: title }));
    expect(style.icon).toEqual(icon);
    expect(style.titleStyle).toEqual({ font: 'fraunces', weight: 600, effect: 'ink' });
    expect(normalizePageStyle(null)).toMatchObject({ icon: null, titleStyle: null });
    expect(styleValue('icon', icon)).toEqual(icon);
    expect(styleValue('icon', null)).toBeNull();
    expect(styleValue('icon', { kind: 'glyph', name: 'X X' })).toBeUndefined();
    expect(styleValue('title_style', null)).toBeNull();
    const patch = presetPatch('original');
    expect('icon' in patch).toBe(false);
    expect('title_style' in patch).toBe(false);
  });
});

describe('the title_style prop', () => {
  it('rounds and clamps numbers, and keeps only valid fields', () => {
    expect(
      readTitleStyle({
        look: 'ink-soft',
        font: 'bodoni-moda',
        weight: 1200,
        tracking: -9.4,
        case: 'upper',
        italic: true,
        color: '#ABCDEF',
        gradient: ['#111111', '#222222', '#333333'],
        effect: 'extrude',
        intro: 'word-rise',
      }),
    ).toEqual({
      look: 'ink-soft',
      font: 'bodoni-moda',
      weight: 900,
      tracking: -6,
      case: 'upper',
      italic: true,
      color: '#abcdef',
      gradient: ['#111111', '#222222', '#333333'],
      effect: 'extrude',
      intro: 'word-rise',
    });
    expect(readTitleStyle({ weight: 120, tracking: 30 })).toEqual({ weight: 300, tracking: 14 });
    expect(readTitleStyle({ color: null, gradient: null, look: null })).toEqual({
      color: null,
      gradient: null,
      look: null,
    });
    expect(
      readTitleStyle({
        font: 'comic-sans',
        weight: 'bold',
        case: 'title',
        italic: 'yes',
        color: 'red',
        gradient: ['#111111'],
        effect: 'glow',
        intro: 'handwriting',
        look: 'Bad Look!',
      }),
    ).toBeUndefined();
    expect(readTitleStyle({ gradient: ['#111111', 'nope'], font: 'syne' })).toEqual({
      font: 'syne',
    });
    expect(readTitleStyle({ gradient: ['#1', '#2', '#3', '#4'] })).toBeUndefined();
    expect(readTitleStyle([])).toBeUndefined();
  });
});

describe('the default icon', () => {
  it('takes the glyph of the name’s first keyword, in the name’s order', () => {
    const cases: [string, string][] = [
      ['Apartment', 'house'],
      ['Bathroom', 'bath'],
      ['Wall decor', 'frame'],
      ['walldecor', 'frame'],
      ['3D prints', 'box'],
      ['Records', 'disc-3'],
      ['Vinyl wishlist', 'disc-3'],
      ['Books to read', 'book-open'],
      ['Garden', 'sprout'],
      ['Kitchen', 'utensils'],
      ['Recipes', 'chef-hat'],
      ['Japan trip', 'plane'],
      ['Gift ideas', 'gift'],
      ['Outfits', 'shirt'],
      ['Shoes', 'footprints'],
      ['Auctions', 'gavel'],
    ];
    for (const [name, glyph] of cases) {
      expect(defaultIcon(name), name).toEqual({ kind: 'glyph', name: glyph });
    }
    expect(suggestedGlyphs('Kitchen art prints')).toEqual(['utensils', 'image']);
    expect(defaultIcon('Bathroom')).toEqual(defaultIcon('Bathroom'));
  });

  it('falls back to a monogram of one or two words', () => {
    expect(defaultIcon('Zebra')).toEqual({ kind: 'letters', value: 'Z' });
    expect(defaultIcon('quirky stuff here')).toEqual({ kind: 'letters', value: 'QS' });
    expect(monogram('élan vital')).toBe('ÉV');
    expect(monogram('  ')).toBe('·');
    expect(readIcon(defaultIcon(''))).toBeDefined();
  });

  it('draws every keyword glyph without a lazy load', () => {
    for (const g of KEYWORD_GLYPHS) expect(STATIC_GLYPHS[g], g).toBeDefined();
  });

  it('resolves colors: its own, else the accent on a tint', () => {
    expect(resolveIcon(null, 'Garden', '#2f855a')).toEqual({
      icon: { kind: 'glyph', name: 'sprout' },
      fg: '#2f855a',
      bg: null,
      own: false,
    });
    const own = { kind: 'emoji', value: '🌿', fg: '#112233', bg: '#ddeeff' };
    expect(resolveIcon(own, 'Garden', '#2f855a')).toMatchObject({
      fg: '#112233',
      bg: '#ddeeff',
      own: true,
    });
    expect(resolveIcon({ kind: 'bogus' }, 'Zed', '#000000').icon).toEqual({
      kind: 'letters',
      value: 'Z',
    });
  });
});

const textNodes = (el: Element) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  while (walker.nextNode()) out.push(walker.currentNode.textContent ?? '');
  return out;
};
const colors = { fg: '#aa3300', bg: null };

describe('IconTile', () => {
  it('draws letters and emoji from data-text, with no text nodes', () => {
    for (const icon of [
      { kind: 'letters', value: 'WD' },
      { kind: 'emoji', value: '🛁' },
    ] as CollectionIcon[]) {
      const { container, unmount } = render(
        <a href="#/c/x">
          <IconTile icon={icon} colors={colors} />
          Bathroom
        </a>,
      );
      const tile = container.querySelector('.ci-tile')!;
      expect(textNodes(tile)).toEqual([]);
      expect(container.querySelector('a')!.textContent).toBe('Bathroom');
      expect(tile.querySelector('.ci-text')!.getAttribute('data-text')).toBe(
        icon.kind === 'image' || icon.kind === 'glyph' ? null : icon.value,
      );
      expect(tile.getAttribute('aria-hidden')).toBe('true');
      expect(tile.getAttribute('data-kind')).toBe(icon.kind);
      unmount();
    }
  });

  it('sets its colors and size as custom properties, tinted without a fill', () => {
    const { container } = render(
      <IconTile icon={{ kind: 'glyph', name: 'gift' }} colors={colors} size={40} variant="tile" />,
    );
    const tile = container.querySelector<HTMLElement>('.ci-tile')!;
    expect(tile.style.getPropertyValue('--ci-fg')).toBe('#aa3300');
    expect(tile.style.getPropertyValue('--ci-size')).toBe('40px');
    expect(tile.style.getPropertyValue('--ci-bg')).toBe('');
    expect(tile.hasAttribute('data-tint')).toBe(true);
    expect(tile.querySelector('svg')).not.toBeNull();
    expect(textNodes(tile)).toEqual([]);
  });

  it('draws the glyph in a colour that reads at 3:1 on its tint; the tint keeps the picked one', () => {
    // Gold on its own 18% tint over the sidebar's light ground is 2.4:1 as picked.
    const { container } = render(
      <IconTile icon={{ kind: 'glyph', name: 'gift' }} colors={{ fg: '#b8860b', bg: null }} />,
    );
    const tile = container.querySelector<HTMLElement>('.ci-tile')!;
    expect(tile.style.getPropertyValue('--ci-fg')).toBe('#b8860b');
    const ink = tile.style.getPropertyValue('--ci-ink');
    expect(contrastRatio(ink, tintOver('#b8860b', '#f0f1f3'))).toBeGreaterThanOrEqual(3);
    cleanup();
    // With a fill of its own the glyph is the fg as picked.
    const own = render(
      <IconTile icon={{ kind: 'glyph', name: 'gift' }} colors={{ fg: '#b8860b', bg: '#1d1f22' }} />,
    );
    const filled = own.container.querySelector<HTMLElement>('.ci-tile')!;
    expect(filled.style.getPropertyValue('--ci-ink')).toBe('#b8860b');
  });

  it('draws a picture only as <img> or, for a one-colour SVG, as a mask', () => {
    const { container, rerender } = render(
      <IconTile icon={{ kind: 'image', src: PNG }} colors={{ fg: '#000000', bg: '#ffffff' }} />,
    );
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe(PNG);
    expect(img.getAttribute('alt')).toBe('');
    expect(container.querySelector('svg')).toBeNull();
    rerender(<IconTile icon={{ kind: 'image', src: SVG, mono: true }} colors={colors} />);
    expect(container.querySelector('img')).toBeNull();
    const mask = container.querySelector<HTMLElement>('.ci-mask')!;
    expect(mask.style.maskImage || mask.style.getPropertyValue('-webkit-mask-image')).toContain(
      'data:image/svg+xml;base64,',
    );
    // Never as markup.
    expect(container.querySelector('.ci-tile')!.children).toHaveLength(1);
    expect(container.innerHTML).not.toContain('<svg xmlns');
  });

  it('shows the monogram while a lazy glyph loads, and for an unknown one', async () => {
    const { container } = render(
      <IconTile
        icon={{ kind: 'glyph', name: 'not-a-lucide-icon' }}
        colors={colors}
        name="Odd things"
      />,
    );
    expect(container.querySelector('.ci-text')!.getAttribute('data-text')).toBe('OT');
    await act(() => loadGlyph('not-a-lucide-icon'));
    expect(glyphNow('not-a-lucide-icon')).toBeNull();
    expect(container.querySelector('.ci-text')!.getAttribute('data-text')).toBe('OT');
  });

  it('tries a lazy glyph again after a failed load, rather than remembering it as unknown', async () => {
    vi.resetModules();
    const fresh = await import('./glyphs');
    lucide.failNext = true;
    expect(await fresh.loadGlyph('rocket')).toBeNull();
    expect(fresh.glyphNow('rocket')).toBeUndefined();
    expect(await fresh.loadGlyph('rocket')).not.toBeNull();
    expect(fresh.glyphNow('rocket')).not.toBeNull();
    expect(await fresh.glyphNames()).toContain('rocket');
  });

  it('loads any other Lucide glyph lazily', async () => {
    expect(glyphNow('anchor')).toBeUndefined();
    const { container } = render(
      <IconTile icon={{ kind: 'glyph', name: 'anchor' }} colors={colors} name="Boats" />,
    );
    expect(container.querySelector('svg')).toBeNull();
    await act(() => loadGlyph('anchor'));
    expect(glyphNow('anchor')).not.toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
    expect(textNodes(container)).toEqual([]);
  });
});

describe('writeCollectionProps', () => {
  const USER = '01920000-0000-7000-8000-00000000000f';
  const C = '01920000-0000-7000-8000-0000000000c1';
  const P = pageBlockId(C);

  async function setup() {
    const { account } = await offlineAccount(USER);
    await seed(account, [
      {
        entity: 'collections',
        row: { id: C, name: 'Bathroom', deleted_at: null, field_versions: {} },
      },
    ]);
    const writes: { id: string; fields: Record<string, unknown> }[] = [];
    const write = account.write.bind(account);
    account.write = (entity, id, fields) => {
      if (entity === 'page_blocks') writes.push({ id, fields: structuredClone(fields) });
      return write(entity, id, fields);
    };
    return { account, writes };
  }

  it('creates the page block as the editor does, seeded from the old local style', async () => {
    const { account, writes } = await setup();
    const prefs = { collections: { [C]: { accent: '#BE185D', view: 'film' as const } } };
    await writeCollectionProps({ account, prefs }, C, {
      icon: { kind: 'glyph', name: 'bath', fg: '#123456' },
    });
    expect(writes[0]).toEqual({
      id: P,
      fields: {
        collection_id: C,
        parent_id: null,
        kind: 'page',
        sort_key: null,
        block_props: { accent: '#be185d', rest_layout: 'film' },
      },
    });
    expect(writes[1]).toEqual({
      id: P,
      fields: { block_props: { icon: { kind: 'glyph', name: 'bath', fg: '#123456' } } },
    });
    const row = await account.store.row('page_blocks', P);
    expect(row!.kind).toBe('page');
    expect(normalizePageStyle(row!.block_props)).toMatchObject({
      accent: '#be185d',
      icon: { kind: 'glyph', name: 'bath', fg: '#123456' },
    });
    // The seed keys lose to any style chosen elsewhere (version 0), as the editor's seed does.
    const [op] = await account.store.outboxFor('page_blocks', P);
    expect((op.change.versions as Record<string, string>)['block_props.accent']).toMatch(/^0{15}:/);
  });

  it('writes only valid values, null clears a key, and an existing block is not created again', async () => {
    const { account, writes } = await setup();
    const app = { account, prefs: { collections: {} } };
    await writeCollectionProps(app, C, { title_style: { font: 'syne', weight: 700 } });
    await writeCollectionProps(app, C, {
      icon: { kind: 'glyph', name: 'Not Valid' } as never,
      title_style: null,
    });
    expect(writes.map((w) => w.fields)).toEqual([
      { collection_id: C, parent_id: null, kind: 'page', sort_key: null, block_props: {} },
      { block_props: { title_style: { font: 'syne', weight: 700 } } },
      { block_props: { title_style: null } },
    ]);
    const row = await account.store.row('page_blocks', P);
    expect(normalizePageStyle(row!.block_props).titleStyle).toBeNull();
  });
});

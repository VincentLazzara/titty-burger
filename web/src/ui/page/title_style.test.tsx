// @vitest-environment jsdom
// vitest:title_style (styled collection titles, 2026-11-21, mockups E and G): the eight looks read
// at 3:1 on light and dark grounds and follow the ground; an adjusted colour is kept as picked and
// a low-contrast one gets a warning with a Fix that nudges it; small surfaces make the colours read
// on what is behind them and draw no extrude or shadow. The editor writes every change (a look
// sets every field and its id; Adjust lets the look go), Reset removes the style. On the page the
// title stays the textbox named "Collection name" (rename still works), a styled copy lies over it
// aria-hidden, the "Aa" button follows it in tab order, and writes go through the page editor;
// its icon (the identity mark) opens the icon picker.
// StyledTitle is a plain span without a style and the styled name with one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import type { TitleStyle } from '@/core/page/identity_props';
import { contrastRatio, luminance, normalizePageStyle, type PageStyle } from '@/core/page/style';
import { cardGround } from '@/ui/home/CollectionStrip';
import { AppContext } from '@/ui/app/context';
import { fakeApp, shellLibrary } from '@/ui/home/test_shell';
import { LooksContext, shellLook } from '@/ui/home/useShellLook';
import { TipProvider } from '@/ui/kit/popover';
import { collectionLook, washStops } from '@/ui/look/identity';
import { PageContext, type PageContextValue } from './context';
import { readTitleStyle } from '@/core/page/identity_props';
import {
  adjustable,
  baseTitleStyle,
  edit,
  fixContrast,
  isEdited,
  lookStyle,
  pickLook,
  TITLE_SIZE_PX,
  titleSize,
  paintOn,
  titleContrast,
  TITLE_LOOKS,
  TITLE_SWATCHES,
  titleCss,
  titleLook,
  titlePaint,
  titleReads,
} from './style/title_looks';
import { TitleStyleEditor } from './style/TitleStyleEditor';
import { resetIntros } from './title_intro';
import { PageTitle, StyledTitle } from './TitleDisplay';

const LIGHT = ['#ffffff', '#fffefb', '#f6f5f1'];
const DARK = ['#1d1f22', '#120f0d', '#141517'];

beforeEach(() => {
  resetIntros();
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('looks and colours', () => {
  it('every look and swatch reads at 3:1 on light and on dark grounds', () => {
    for (const ground of [...LIGHT, ...DARK]) {
      for (const look of TITLE_LOOKS) {
        expect(titleReads(lookStyle(look, ground), ground), `${look.id} on ${ground}`).toBe(true);
      }
      for (const sw of TITLE_SWATCHES) {
        const c = contrastRatio(sw.pair[0], ground) >= contrastRatio(sw.pair[1], ground);
        const shown = c ? sw.pair[0] : sw.pair[1];
        expect(contrastRatio(shown, ground), `${sw.id} on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('has the eight looks of the mockup, each setting every field and its id', () => {
    expect(TITLE_LOOKS.map((l) => l.id)).toEqual([
      'editorial',
      'ink-soft',
      'magazine-caps',
      'italic-note',
      'poster',
      'label',
      'outline',
      'sunset',
    ]);
    const s = lookStyle(titleLook('magazine-caps')!, '#ffffff');
    expect(s).toMatchObject({
      look: 'magazine-caps',
      font: 'bodoni-moda',
      weight: 800,
      tracking: 6,
      case: 'upper',
      italic: false,
      effect: 'none',
      intro: 'word-rise',
    });
    expect(lookStyle(titleLook('sunset')!, '#ffffff').gradient).toHaveLength(3);
  });

  it('a look follows the ground it is shown on; an adjusted colour stays as picked', () => {
    const picked = lookStyle(titleLook('editorial')!, '#ffffff');
    expect(titlePaint(picked, '#ffffff').color).toBe('#2a2118');
    // The theme turned dark: the look shows its dark colour.
    expect(titlePaint(picked, '#1d1f22').color).toBe('#f5ecdf');
    const own: TitleStyle = { ...picked, look: null, color: '#2a2118' };
    expect(titlePaint(own, '#1d1f22').color).toBe('#2a2118');
    expect(titleReads(own, '#1d1f22')).toBe(false);
  });

  it('an edited look keeps its id and shows its own colours, not the look’s for the ground', () => {
    const picked = lookStyle(titleLook('editorial')!, '#ffffff');
    expect(isEdited(picked)).toBe(false);
    const changed = edit(adjustable(picked, 'default', '#ffffff'), { weight: 700 });
    expect(changed).toMatchObject({ look: 'editorial', edited: true, weight: 700 });
    expect(isEdited(changed)).toBe(true);
    // Kept as it was on the light page, not swapped for the look's dark colour.
    expect(titlePaint(changed, '#1d1f22').color).toBe('#2a2118');
    // A style that never was a look is not "edited".
    expect(edit({ font: 'gloock' }, { weight: 500 }).edited).toBeUndefined();
  });

  it('a look picked keeps the title’s size and fit', () => {
    const prev: TitleStyle = { ...lookStyle(titleLook('poster')!, '#fff'), size: 'xl', fit: false };
    expect(pickLook(titleLook('label')!, '#fff', prev)).toMatchObject({
      look: 'label',
      size: 'xl',
      fit: false,
    });
    expect(pickLook(titleLook('label')!, '#fff', prev).edited).toBeUndefined();
  });

  it('sizes: M is the title as before; Fit steps a long name down and balances it', () => {
    expect(titleSize(null, 'Apartment')).toEqual({
      fontSize: 'clamp(32px, 4.6vw, 48px)',
      balance: true,
    });
    expect(titleSize({ size: 'xl' }, 'Apartment').fontSize).toBe(TITLE_SIZE_PX.xl);
    expect(titleSize({ size: 'l' }, 'Mid-century furniture ideas').fontSize).toBe(
      `max(26px, calc(${TITLE_SIZE_PX.l} * 0.86))`,
    );
    expect(titleSize({ size: 'l' }, 'Mid-century furniture and lighting ideas').fontSize).toBe(
      `max(26px, calc(${TITLE_SIZE_PX.l} * 0.74))`,
    );
    expect(
      titleSize({ size: 'l', fit: false }, 'Mid-century furniture and lighting ideas'),
    ).toEqual({ fontSize: TITLE_SIZE_PX.l, balance: false });
  });

  it('an effect’s strength reaches the CSS; a style keeps its new fields through a read', () => {
    const s: TitleStyle = { effect: 'extrude', amount: 80 };
    expect(
      (titleCss(s, { color: '#000000', gradient: null }, 'page').style as Record<string, unknown>)[
        '--ts-amt'
      ],
    ).toBe(0.8);
    expect(
      readTitleStyle({
        look: 'poster',
        edited: true,
        size: 'xl',
        fit: false,
        amount: 83,
        combo: 'v1-193',
      }),
    ).toEqual({
      look: 'poster',
      edited: true,
      size: 'xl',
      fit: false,
      amount: 85,
      combo: 'v1-193',
    });
    expect(readTitleStyle({ size: 'huge', amount: 'x', combo: '<b>' })).toBeUndefined();
  });

  it('Fix nudges each colour until it reads; on a look it is an edit', () => {
    const own: TitleStyle = { font: 'fraunces', color: '#2a2118', look: null };
    const fixed = fixContrast(own, '#1d1f22');
    expect(fixed.look).toBeNull();
    expect(fixed.edited).toBeUndefined();
    const look = {
      ...lookStyle(titleLook('editorial')!, '#ffffff'),
      edited: true,
      color: '#2a2118',
    };
    expect(fixContrast(look, '#1d1f22')).toMatchObject({ look: 'editorial', edited: true });
    expect(contrastRatio(fixed.color!, '#1d1f22')).toBeGreaterThanOrEqual(3);
    const grad: TitleStyle = { gradient: ['#222222', '#333333'] };
    const g = fixContrast(grad, '#1d1f22').gradient!;
    for (const s of g) expect(contrastRatio(s, '#1d1f22')).toBeGreaterThanOrEqual(3);
  });

  it('small surfaces make the colours read on what is behind them and drop extrude', () => {
    const paint = paintOn({ color: '#f5ecdf', gradient: null }, '#faf8f5');
    expect(contrastRatio(paint.color!, '#faf8f5')).toBeGreaterThanOrEqual(3);
    const poster = lookStyle(titleLook('poster')!, '#ffffff');
    expect(titleCss(poster, titlePaint(poster, '#fff'), 'page')['data-effect']).toBe('extrude');
    expect(titleCss(poster, titlePaint(poster, '#fff'), 'card')['data-effect']).toBe('none');
    const outline = lookStyle(titleLook('outline')!, '#ffffff');
    expect(titleCss(outline, titlePaint(outline, '#fff'), 'card')['data-effect']).toBe('outline');
  });

  it('an outline with no colour of its own strokes in the surface’s ink, not in transparent', () => {
    // Outline on a title with no style: Adjust's base has no colour, so the paint is 'inherit'.
    const style: TitleStyle = { ...adjustable(null, 'default', '#ffffff'), effect: 'outline' };
    const css = titleCss(style, paintOn(titlePaint(style, '#fff'), '#fff'), 'card');
    expect(css['data-paint']).toBe('inherit');
    expect(css['data-effect']).toBe('outline');
    expect(css.style.color).toBeUndefined();
    expect((css.style as Record<string, unknown>)['--ts-color']).toBeUndefined();
    // So the outline rule must leave `color` (the stroke's currentColor fallback) alone.
    const sheet = readFileSync(join(import.meta.dirname, '../../styles/title_style.css'), 'utf8');
    const at = sheet.indexOf("[data-title-styled][data-effect='outline'] {");
    const rule = sheet.slice(at, sheet.indexOf('}', at));
    expect(rule).toContain('-webkit-text-fill-color: transparent');
    expect(rule).not.toMatch(/(^|[\s;{])color:\s*transparent/);
    expect(rule).toMatch(/-webkit-text-stroke:[\s\S]*currentColor/);
  });

  it('Adjust starts from the face the page font gives the title today', () => {
    expect(baseTitleStyle('default')).toMatchObject({
      font: 'newsreader',
      italic: true,
      weight: 400,
    });
    expect(baseTitleStyle('mono').font).toBe('jetbrains-mono');
    expect(adjustable(null, 'rounded', '#fff').font).toBe('nunito');
    // A look's colour is fixed for the ground being edited on.
    const picked = lookStyle(titleLook('label')!, '#ffffff');
    expect(adjustable(picked, 'default', '#1d1f22').color).toBe('#b7c9a8');
  });

  it('CSS: the face and paint inline, a gradient as a background', () => {
    const s = lookStyle(titleLook('sunset')!, '#1d1f22');
    const css = titleCss(s, titlePaint(s, '#1d1f22'), 'page');
    expect(css['data-paint']).toBe('gradient');
    expect(String(css.style.backgroundImage)).toMatch(/^linear-gradient\(100deg, #f2aa52 0%/);
    expect(String(css.style.fontFamily)).toMatch(/^'Fraunces Variable'/);
    expect(css.style.fontWeight).toBe(800);
    expect(css.style.letterSpacing).toBe('-0.03em');
  });
});

// -- the editor ---------------------------------------------------------------------------------

function editor(props: Partial<Parameters<typeof TitleStyleEditor>[0]> = {}) {
  const onWrite = vi.fn();
  const onPreview = vi.fn();
  render(
    <TipProvider>
      <TitleStyleEditor
        name="Apartment"
        stored={null}
        ground="#ffffff"
        pageFont="default"
        onWrite={onWrite}
        onPreview={onPreview}
        {...props}
      />
    </TipProvider>,
  );
  return { onWrite, onPreview };
}

/** Opens one of the editor's tabs (Radix activates a tab on mouse down). */
function openTab(name: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
}

describe('the title style editor', () => {
  it('names each look in that look, previews it on hover and writes it whole on a click', () => {
    const { onWrite, onPreview } = editor();
    const looks = document.querySelectorAll<HTMLElement>('[data-look]');
    expect(looks).toHaveLength(8);
    expect(looks[2].querySelector('.ts-look-sample')!.textContent).toBe('Caps');
    expect(looks[2].getAttribute('aria-label')).toBe('Magazine caps');
    const sunset = screen.getByRole('button', { name: 'Sunset' });
    expect(sunset.querySelector<HTMLElement>('.ts-look-sample')!.dataset.paint).toBe('gradient');
    fireEvent.pointerEnter(sunset, { pointerType: 'mouse' });
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ look: 'sunset' }));
    fireEvent.pointerLeave(sunset);
    expect(onPreview).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(sunset);
    expect(onWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        look: 'sunset',
        font: 'fraunces',
        weight: 800,
        gradient: expect.any(Array),
      }),
    );
    expect(screen.getByText('No style')).toBeTruthy();
  });

  it('while a look is hovered (and the title shows it) the editor keeps the applied one', () => {
    const poster = lookStyle(titleLook('poster')!, '#ffffff');
    const onPreview = vi.fn();
    const props = {
      name: 'Apartment',
      ground: '#ffffff',
      pageFont: 'default' as const,
      onWrite: vi.fn(),
      onPreview,
    };
    const { rerender } = render(
      <TipProvider>
        <TitleStyleEditor {...props} stored={poster} />
      </TipProvider>,
    );
    const label = screen.getByRole('button', { name: 'Label' });
    fireEvent.pointerEnter(label, { pointerType: 'mouse' });
    // The page passes the previewed look back as the shown style.
    rerender(
      <TipProvider>
        <TitleStyleEditor {...props} stored={onPreview.mock.calls.at(-1)![0]} />
      </TipProvider>,
    );
    expect(label.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Poster' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(document.querySelector('[data-title-style-name]')!.textContent).toBe('Poster');
  });

  it('marks the look in use and names it in the header', () => {
    editor({ stored: lookStyle(titleLook('poster')!, '#ffffff') });
    expect(screen.getByRole('button', { name: 'Poster' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(document.querySelector('[data-title-style-name]')!.textContent).toBe('Poster');
    expect(document.querySelector('[data-title-style-edited]')).toBeNull();
  });

  it('a change keeps the look as edited, and Revert puts the look back with the size kept', () => {
    const stored = lookStyle(titleLook('editorial')!, '#ffffff');
    const { onWrite } = editor({ stored });
    openTab('Type');
    fireEvent.click(screen.getByRole('button', { name: 'Gloock' }));
    expect(onWrite).toHaveBeenLastCalledWith({ ...stored, font: 'gloock', edited: true });
    cleanup();
    const edited = { ...stored, font: 'gloock' as const, edited: true, size: 'l' as const };
    const second = editor({ stored: edited });
    expect(document.querySelector('[data-title-style-edited]')!.textContent).toBe('Edited');
    fireEvent.click(screen.getByRole('button', { name: 'Revert to Editorial' }));
    expect(second.onWrite).toHaveBeenLastCalledWith({ ...stored, size: 'l' });
  });

  it('Type writes size and fit without editing the look, and each other field as an edit', () => {
    const stored = lookStyle(titleLook('editorial')!, '#ffffff');
    const { onWrite } = editor({ stored });
    openTab('Type');
    fireEvent.click(screen.getByRole('button', { name: 'Extra large' }));
    expect(onWrite).toHaveBeenLastCalledWith({ ...stored, size: 'xl' });
    fireEvent.click(screen.getByRole('switch', { name: 'Fit long titles' }));
    expect(onWrite).toHaveBeenLastCalledWith({ ...stored, fit: false });
    fireEvent.click(screen.getByRole('button', { name: 'Capitals' }));
    expect(onWrite).toHaveBeenLastCalledWith(
      expect.objectContaining({ case: 'upper', edited: true }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Italic' }));
    expect(onWrite).toHaveBeenLastCalledWith(expect.objectContaining({ italic: true }));
    // Every face is in view at once, each in its own family.
    expect(screen.getByRole('group', { name: 'Font' }).querySelectorAll('button')).toHaveLength(13);
  });

  it('the weight slider previews while moved and writes when let go', async () => {
    const { onWrite, onPreview } = editor({ stored: { font: 'fraunces', weight: 500 } });
    openTab('Type');
    const thumb = screen.getByRole('slider', { name: 'Weight' });
    act(() => thumb.focus());
    fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ weight: 550 }));
    await waitFor(() =>
      expect(onWrite).toHaveBeenLastCalledWith(expect.objectContaining({ weight: 550 })),
    );
    expect(onPreview).toHaveBeenLastCalledWith(undefined);
  });

  it('Color: a swatch, a custom hex, and the contrast with a Fix when it does not read', () => {
    const stored: TitleStyle = { font: 'newsreader', color: '#f5ecdf' };
    const { onWrite } = editor({ stored, ground: '#ffffff' });
    openTab('Color');
    const status = screen.getByRole('status');
    expect(status.textContent).toContain(t('titleStyle.lowContrast'));
    expect(document.querySelector('[data-title-style-ratio]')!.textContent).toMatch(/^1\.\d:1$/);
    fireEvent.click(screen.getByRole('button', { name: t('titleStyle.fixLabel') }));
    const fixed = onWrite.mock.calls.at(-1)![0] as TitleStyle;
    expect(contrastRatio(fixed.color!, '#ffffff')).toBeGreaterThanOrEqual(3);
    fireEvent.click(screen.getByRole('button', { name: 'Rose' }));
    expect(onWrite).toHaveBeenLastCalledWith(
      expect.objectContaining({ color: '#a8475b', gradient: null, combo: null }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Custom color' }));
    fireEvent.change(document.querySelector('[data-title-style-hex]')!, {
      target: { value: '#3A5F2B' },
    });
    expect(onWrite).toHaveBeenLastCalledWith(expect.objectContaining({ color: '#3a5f2b' }));
  });

  it('no warning for a colour that reads; Remove takes the style off', () => {
    const { onWrite } = editor({ stored: { color: '#2a2118' } });
    openTab('Color');
    expect(screen.getByRole('status').textContent).toContain(t('titleStyle.contrastOk'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove title style' }));
    expect(onWrite).toHaveBeenLastCalledWith(null);
  });

  it('Wada: one colour of a combination in Solid, its blend in Gradient, kept by id', async () => {
    const { onWrite } = editor({ stored: { color: '#2a2118' } });
    openTab('Color');
    await waitFor(() =>
      expect(document.querySelectorAll('.ts-combo-blocks').length).toBeGreaterThan(0),
    );
    const combo = document.querySelector<HTMLElement>('.ts-combo-blocks')!;
    const blocks = combo.querySelectorAll<HTMLButtonElement>('button');
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(blocks[1]);
    const solid = onWrite.mock.calls.at(-1)![0] as TitleStyle;
    expect(solid).toMatchObject({ gradient: null, combo: combo.dataset.combo });
    expect(contrastRatio(solid.color!, '#ffffff')).toBeGreaterThanOrEqual(3);
    cleanup();
    const next = editor({ stored: solid });
    openTab('Color');
    await waitFor(() => expect(document.querySelector('.ts-combo-blocks')).toBeTruthy());
    // Reopened: the picked colour of that combination is still marked.
    expect(
      document.querySelector(`[data-combo="${solid.combo}"] [aria-pressed="true"]`),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gradient' }));
    const grad = next.onWrite.mock.calls.at(-1)![0] as TitleStyle;
    expect(grad).toMatchObject({ color: null, combo: solid.combo });
    expect(grad.gradient!.length).toBeGreaterThanOrEqual(2);
    expect(grad.gradient).toContain(solid.color);
  });

  it('Gradient shows its stops and reverses them', () => {
    const { onWrite } = editor({ stored: { gradient: ['#111111', '#204080'] } });
    openTab('Color');
    expect(document.querySelectorAll('.ts-grad-stop')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Reverse the gradient' }));
    expect(onWrite).toHaveBeenLastCalledWith(
      expect.objectContaining({ gradient: ['#204080', '#111111'] }),
    );
  });

  it('Effect tiles show each effect; the strength slider names what it changes', () => {
    const { onWrite } = editor({ stored: { effect: 'extrude', color: '#2a2118' } });
    openTab('Effect');
    const tile = document.querySelector<HTMLElement>('[data-effect-tile="outline"] .ts-styled')!;
    expect(tile.dataset.effect).toBe('outline');
    expect(screen.getByRole('slider', { name: 'Depth' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Soft shadow/ }));
    expect(onWrite).toHaveBeenLastCalledWith(expect.objectContaining({ effect: 'shadow' }));
  });

  it('Motion: an intro tile writes the intro; Replay plays it on the title', () => {
    const onReplay = vi.fn();
    const { onWrite } = editor({ stored: { intro: 'word-rise' }, onReplay });
    openTab('Motion');
    fireEvent.click(screen.getByRole('button', { name: /Underline draw/ }));
    expect(onWrite).toHaveBeenLastCalledWith(expect.objectContaining({ intro: 'underline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replay on title' }));
    expect(onReplay).toHaveBeenCalledTimes(1);
  });
});

// -- the page title and small surfaces ----------------------------------------------------------

const lib = shellLibrary(1);
const C = lib.collections[0].id;

function styleWith(title: TitleStyle | null): PageStyle {
  return normalizePageStyle(title ? { title_style: title } : {});
}

function Providers({ title, children }: { title: TitleStyle | null; children: ReactNode }) {
  const looks = new Map([
    [C, collectionLook({ id: C, name: 'Lisbon trip', style: styleWith(title) }, 'light')],
  ]);
  return (
    <AppContext.Provider value={fakeApp(lib.index)}>
      <LooksContext.Provider value={looks}>
        <TipProvider>{children}</TipProvider>
      </LooksContext.Provider>
    </AppContext.Provider>
  );
}

function pageTitle(title: TitleStyle | null) {
  const setStyle = vi.fn(async () => undefined);
  const onRename = vi.fn();
  const ctx = {
    collectionId: C,
    style: styleWith(title),
    editor: { setStyle },
    run: (fn: (ed: unknown) => Promise<unknown>) => fn({ setStyle }),
    // The page never catches up here: what the editor wrote stays shown.
    whenPage: () => new Promise<boolean>(() => {}),
  } as unknown as PageContextValue;
  render(
    <Providers title={title}>
      <PageContext.Provider value={ctx}>
        <PageTitle name="Lisbon trip" onRename={onRename} />
      </PageContext.Provider>
    </Providers>,
  );
  return { setStyle, onRename };
}

describe('the page title', () => {
  it('without a style it is the title as before: no styled copy', () => {
    pageTitle(null);
    expect(screen.getByRole('textbox', { name: 'Collection name' })).toBeTruthy();
    expect(document.querySelector('[data-title-overlay]')).toBeNull();
    expect(document.querySelector('.ts-field')).toBeNull();
    expect(document.querySelector('[data-identity-mark] .ci-tile')).toBeTruthy();
  });

  it('a click on the identity mark opens the icon picker', async () => {
    pageTitle(null);
    expect(document.querySelector('.ip-pop')).toBeNull();
    fireEvent.click(document.querySelector('[data-identity-mark]')!);
    await waitFor(() => expect(document.querySelector('.ip-pop')).toBeTruthy());
  });

  it('Escape in the icon picker gives the focus to the title, not to the document', async () => {
    pageTitle(null);
    fireEvent.click(document.querySelector('[data-identity-mark]')!);
    const dialog = await screen.findByRole('dialog', { name: 'Icon for Lisbon trip' });
    await act(async () => {
      fireEvent.keyDown(dialog, { key: 'Escape' });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Collection name' }));
  });

  it('with a style, a hidden styled copy lies over the textbox, which still renames', async () => {
    const { onRename } = pageTitle(lookStyle(titleLook('sunset')!, '#ffffff'));
    const box = screen.getByRole('textbox', { name: 'Collection name' }) as HTMLTextAreaElement;
    const copy = document.querySelector<HTMLElement>('[data-title-overlay]')!;
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(copy.textContent).toBe('Lisbon trip');
    expect(copy.dataset.paint).toBe('gradient');
    expect(copy.style.fontFamily).toMatch(/Fraunces/);
    // Same face on the textarea, so the caret sits under the copy's letters.
    expect(box.style.fontFamily).toMatch(/Fraunces/);
    expect(box.closest('.ts-field')).toBeTruthy();
    act(() => box.focus());
    fireEvent.change(box, { target: { value: 'Porto  trip ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('Porto trip'));
  });

  it('the Aa button follows the title in tab order and its editor writes through the page editor', async () => {
    const { setStyle } = pageTitle(null);
    const box = screen.getByRole('textbox', { name: 'Collection name' });
    const aa = screen.getByRole('button', { name: 'Title style' });
    expect(box.compareDocumentPosition(aa) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(aa);
    fireEvent.click(await screen.findByRole('button', { name: 'Magazine caps' }));
    await waitFor(() =>
      expect(setStyle).toHaveBeenCalledWith({
        title_style: expect.objectContaining({ look: 'magazine-caps', font: 'bodoni-moda' }),
      }),
    );
    // Shown at once, before the page has it.
    expect(document.querySelector<HTMLElement>('[data-title-overlay]')!.style.textTransform).toBe(
      'uppercase',
    );
  });
  it('a first look picked in the editor plays its intro once, after the change settles', async () => {
    pageTitle(null);
    fireEvent.click(screen.getByRole('button', { name: 'Title style' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Magazine caps' }));
    const copy = () => document.querySelector<HTMLElement>('[data-title-overlay]')!;
    // Not as a first play the moment the styled copy appears...
    await waitFor(() => expect(copy()).toBeTruthy());
    expect(copy().dataset.introState).toBe('done');
    // ...but once, when the editor's replay comes.
    await waitFor(() => expect(copy().dataset.introState).toBe('playing'), { timeout: 2000 });
  });
});

describe('StyledTitle', () => {
  it('a card name is measured against the card’s own opaque wash, at 4.5:1 (small text)', () => {
    const look = shellLook(
      collectionLook(
        {
          id: 'w',
          name: 'Lisbon trip',
          style: normalizePageStyle({ backdrop: { kind: 'color', value: '#e9b44c' } }),
        },
        'light',
      ),
    );
    expect(look.ground).toBe('own');
    expect(cardGround(look, '#ffffff')).toBe('#e9b44c');
    // Sunset's light stops read on white but not on this card: on it they are made to.
    const sunset = lookStyle(titleLook('sunset')!, '#ffffff');
    expect(titleReads(sunset, '#e9b44c')).toBe(false);
    const g = cardGround(look, '#ffffff');
    const shown = paintOn(titlePaint(sunset, g), g, titleContrast(undefined, sunset.weight));
    for (const c of shown.gradient!) expect(contrastRatio(c, g)).toBeGreaterThanOrEqual(4.5);
    // A gradient wash: its darkest stop, where dark words read worst.
    const grad = shellLook(
      collectionLook(
        {
          id: 'g',
          name: 'Lisbon trip',
          style: normalizePageStyle({ backdrop: { kind: 'gradient', value: 'sunrise' } }),
        },
        'light',
      ),
    );
    const stops = washStops(grad.look!.style.backdrop);
    expect(stops.length).toBeGreaterThan(1);
    const darkest = Math.min(...stops.map(luminance));
    expect(luminance(cardGround(grad, '#ffffff'))).toBe(darkest);
    // No wash of its own: the library's surface.
    expect(cardGround({ ...look, ground: 'app', look: null }, '#fffefb')).toBe('#fffefb');
  });

  it('small names need 4.5:1; only large text (24 px, or 18.66 px bold) gets by with 3:1', () => {
    expect(titleContrast(undefined, 800)).toBe(4.5);
    expect(titleContrast(13, 400)).toBe(4.5);
    expect(titleContrast(18, 800)).toBe(4.5);
    expect(titleContrast(19, 700)).toBe(3);
    expect(titleContrast(20, 400)).toBe(4.5);
    expect(titleContrast(24, 400)).toBe(3);
  });

  it('is a plain span with the surface style when the collection has no title style', () => {
    render(
      <Providers title={null}>
        <StyledTitle
          collectionId={C}
          name="Lisbon trip"
          className="home-card-name"
          style={{ fontFamily: 'serif' }}
        />
      </Providers>,
    );
    const el = document.querySelector<HTMLElement>('.home-card-name')!;
    expect(el.textContent).toBe('Lisbon trip');
    expect(el.hasAttribute('data-title-styled')).toBe(false);
    expect(el.style.fontFamily).toBe('serif');
  });

  it('draws the name in its title style, readable on the ground given', () => {
    const style: TitleStyle = { font: 'bodoni-moda', weight: 800, case: 'upper', color: '#f5ecdf' };
    render(
      <Providers title={style}>
        <StyledTitle collectionId={C} name="Lisbon trip" size={20} ground="#faf8f5" />
      </Providers>,
    );
    const el = document.querySelector<HTMLElement>('[data-title-styled]')!;
    expect(el.style.fontFamily).toMatch(/Bodoni Moda/);
    expect(el.style.textTransform).toBe('uppercase');
    expect(el.style.fontSize).toBe('20px');
    const rgb = el.style.color.match(/\d+/g)!.map(Number);
    const hex = `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
    expect(contrastRatio(hex, '#faf8f5')).toBeGreaterThanOrEqual(3);
  });
});

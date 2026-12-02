// @vitest-environment jsdom
// vitest:title_intro (styled collection titles, 2026-11-21, mockup F): which intro plays (Ink
// drying needs Fraunces, else it blurs in; Blur in on a title over 40 letters rises by word), how
// long each runs and the ink bleed's frames; an intro plays once per collection per tab session,
// again after a change from the editor, never while the title is edited, and never under reduced
// motion, where the title shows its last frame at once (the underline drawn). Word rise and blur
// in split the title into words and letters with their delays; ink bleed gives each word its own
// filter, with ids unique to the instance; a gradient moves onto the pieces while they play.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TitleStyle } from '@/core/page/identity_props';
import { titleCss, titlePaint } from './style/title_looks';
import {
  BLUR_IN_MAX,
  INTRO,
  inkBleedFrame,
  introDuration,
  introKind,
  onIntroReplay,
  replayIntro,
  resetIntros,
  splitLetters,
  splitWords,
  takeIntro,
} from './title_intro';
import { TitleOverlay } from './TitleDisplay';

let reduce = false;
beforeEach(() => {
  resetIntros();
  reduce = false;
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduce') ? reduce : false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('which intro, and how long', () => {
  it('plays the chosen intro, with its fallbacks', () => {
    expect(introKind(null, 'Apartment')).toBeNull();
    expect(introKind({ intro: 'none' }, 'Apartment')).toBeNull();
    expect(introKind({ intro: 'word-rise' }, '  ')).toBeNull();
    expect(introKind({ intro: 'ink-drying', font: 'fraunces' }, 'Apartment')).toBe('ink-drying');
    expect(introKind({ intro: 'ink-drying', font: 'gloock' }, 'Apartment')).toBe('blur-in');
    expect(introKind({ intro: 'blur-in' }, 'x'.repeat(BLUR_IN_MAX))).toBe('blur-in');
    expect(introKind({ intro: 'blur-in' }, 'x'.repeat(BLUR_IN_MAX + 1))).toBe('word-rise');
    expect(introKind({ intro: 'ink-bleed' }, 'Apartment')).toBe('ink-bleed');
  });

  it('splits words and letters as people see them', () => {
    expect(splitWords('  Wall   Decor ')).toEqual(['Wall', 'Decor']);
    expect(splitLetters('Café🏠')).toEqual(['C', 'a', 'f', 'é', '🏠']);
  });

  it('runs each intro for its length, staggered per word or letter', () => {
    expect(introDuration('ink-bleed', 'Wall Decor')).toBe(
      INTRO.inkBleed.duration + INTRO.inkBleed.stagger,
    );
    expect(introDuration('word-rise', 'Magazine Picks')).toBe(900 + 120);
    expect(introDuration('blur-in', 'Bath')).toBe(700 + 3 * 40);
    expect(introDuration('underline', 'Bath')).toBe(350 + 900);
    expect(introDuration('ink-drying', 'Bath')).toBe(1800);
  });

  it('an ink bleed starts wet and settles to nothing, each word 140 ms after the last', () => {
    const start = inkBleedFrame(0, 0);
    expect(start.displace).toBeGreaterThan(1);
    expect(start.opacity).toBe(0);
    expect(inkBleedFrame(INTRO.inkBleed.stagger, 1)).toEqual(start);
    expect(inkBleedFrame(INTRO.inkBleed.duration, 0)).toEqual({
      displace: 0,
      blur: 0,
      opacity: 1,
      done: true,
    });
    expect(inkBleedFrame(INTRO.inkBleed.duration, 1).done).toBe(false);
  });

  it('plays once per collection in a tab session; a replay asks again', () => {
    expect(takeIntro('a')).toBe(true);
    expect(takeIntro('a')).toBe(false);
    expect(takeIntro('b')).toBe(true);
    const heard: string[] = [];
    const off = onIntroReplay((id) => heard.push(id));
    replayIntro('a');
    off();
    replayIntro('a');
    expect(heard).toEqual(['a']);
  });
});

// -- on the page --------------------------------------------------------------------------------

function overlay(style: TitleStyle, { id = 'c1', text = 'Wall Decor', editing = false } = {}) {
  const css = titleCss(style, titlePaint(style, '#ffffff'), 'page');
  const view = render(
    <TitleOverlay collectionId={id} text={text} titleStyle={style} css={css} editing={editing} />,
  );
  const el = () => view.container.querySelector<HTMLElement>('[data-title-overlay]')!;
  return { ...view, el };
}

describe('the title overlay', () => {
  it('rises by word once, then shows the plain title', () => {
    const { el } = overlay({ intro: 'word-rise', color: '#2a2118' });
    expect(el().dataset.introState).toBe('playing');
    const words = [...el().querySelectorAll<HTMLElement>('.ts-rise')];
    expect(words.map((w) => w.textContent)).toEqual(['Wall', 'Decor']);
    expect(words.map((w) => w.style.animationDelay)).toEqual(['0ms', '120ms']);
    expect(el().textContent).toBe('Wall Decor');
    act(() => vi.advanceTimersByTime(introDuration('word-rise', 'Wall Decor') + 100));
    expect(el().dataset.introState).toBe('done');
    expect(el().querySelector('.ts-piece')).toBeNull();
    expect(el().textContent).toBe('Wall Decor');
  });

  it('does not play again for the same collection in this tab, but does for another', () => {
    overlay({ intro: 'word-rise' }).unmount();
    expect(overlay({ intro: 'word-rise' }).el().dataset.introState).toBe('done');
    cleanup();
    expect(overlay({ intro: 'word-rise' }, { id: 'c2' }).el().dataset.introState).toBe('playing');
  });

  it('replays once after a change from the editor', () => {
    const { el } = overlay({ intro: 'word-rise' });
    act(() => vi.advanceTimersByTime(5000));
    expect(el().dataset.introState).toBe('done');
    act(() => replayIntro('c1'));
    expect(el().dataset.introState).toBe('playing');
    act(() => replayIntro('other'));
    act(() => vi.advanceTimersByTime(5000));
    expect(el().dataset.introState).toBe('done');
  });

  it('a first intro picked in the editor plays once, through the replay, not twice', () => {
    const none: TitleStyle = { intro: 'none' };
    const rise: TitleStyle = { intro: 'word-rise' };
    const view = render(
      <TitleOverlay
        collectionId="p"
        text="Wall Decor"
        titleStyle={none}
        css={titleCss(none, titlePaint(none, '#fff'), 'page')}
        editing={false}
      />,
    );
    const el = () => view.container.querySelector<HTMLElement>('[data-title-overlay]')!;
    // The page showed the title (with no intro): that was its first look.
    expect(takeIntro('p')).toBe(false);
    view.rerender(
      <TitleOverlay
        collectionId="p"
        text="Wall Decor"
        titleStyle={rise}
        css={titleCss(rise, titlePaint(rise, '#fff'), 'page')}
        editing={false}
      />,
    );
    expect(el().dataset.introState).toBe('done');
    act(() => replayIntro('p'));
    expect(el().dataset.introState).toBe('playing');
    const first = el().querySelector('.ts-rise');
    act(() => vi.advanceTimersByTime(400));
    // Still the same run: nothing restarted it.
    expect(el().querySelector('.ts-rise')).toBe(first);
  });

  it('a replay waits for the title’s face, so the face does not swap while it plays', () => {
    const style: TitleStyle = { intro: 'word-rise', font: 'bodoni-moda' };
    const css = titleCss(style, titlePaint(style, '#fff'), 'page');
    takeIntro('f');
    const props = { collectionId: 'f', text: 'Wall', titleStyle: style, css, editing: false };
    const view = render(<TitleOverlay {...props} ready={false} />);
    const el = () => view.container.querySelector<HTMLElement>('[data-title-overlay]')!;
    act(() => replayIntro('f'));
    expect(el().dataset.introState).toBe('done');
    view.rerender(<TitleOverlay {...props} ready />);
    expect(el().dataset.introState).toBe('playing');
  });

  it('dries Ink soft’s axes to crisp and back to its soft rest; other Fraunces titles end crisp', () => {
    const css = readFileSync(join(import.meta.dirname, '../../styles/title_style.css'), 'utf8');
    const frames = (name: string) => {
      const at = css.indexOf(`@keyframes ${name} {`);
      expect(at, name).toBeGreaterThan(-1);
      const body = css.slice(at, css.indexOf('\n}\n', at));
      return [...body.matchAll(/'SOFT' (\d+),\s*'WONK' (\d+)/g)].map((m) => [+m[1], +m[2]]);
    };
    expect(frames('ts-dry')).toEqual([
      [100, 1],
      [0, 0],
    ]);
    expect(frames('ts-dry-soft')).toEqual([
      [100, 1],
      [0, 0],
      [100, 1],
    ]);
    expect(css).toMatch(
      /\.ts-overlay\[data-effect='ink'\] \.ts-dry \{\s*animation-name: ts-dry-soft;/,
    );
  });

  it('never plays while the title is edited', () => {
    const { el } = overlay({ intro: 'word-rise' }, { editing: true });
    expect(el().dataset.introState).toBe('done');
    act(() => replayIntro('c1'));
    expect(el().dataset.introState).toBe('done');
  });

  it('under reduced motion shows the last frame at once: the underline drawn, nothing split', () => {
    reduce = true;
    const { el } = overlay({ intro: 'underline', color: '#2a2118' });
    expect(el().dataset.introState).toBe('done');
    expect(el().querySelector('.ts-underline path')).toBeTruthy();
    act(() => replayIntro('c1'));
    expect(el().dataset.introState).toBe('done');
    cleanup();
    const bleed = overlay({ intro: 'ink-bleed' }, { id: 'c3' });
    expect(bleed.el().querySelector('filter')).toBeNull();
    expect(bleed.el().textContent).toBe('Wall Decor');
  });

  it('blurs in letter by letter, 40 ms apart', () => {
    const { el } = overlay({ intro: 'blur-in' }, { text: 'Bath Tub' });
    const letters = [...el().querySelectorAll<HTMLElement>('.ts-letter')];
    expect(letters.map((l) => l.textContent).join('')).toBe('BathTub');
    expect(letters.map((l) => l.style.animationDelay).slice(3, 5)).toEqual(['120ms', '160ms']);
  });

  it('an ink bleed gives each word a filter of its own, unique to the instance', () => {
    const a = overlay({ intro: 'ink-bleed' }, { id: 'a' });
    const b = overlay({ intro: 'ink-bleed' }, { id: 'b' });
    const ids = [a.el(), b.el()].flatMap((e) => [...e.querySelectorAll('filter')].map((f) => f.id));
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    const piece = a.el().querySelector<HTMLElement>('.ts-bleed')!;
    expect(piece.style.filter).toContain(`#${a.el().querySelector('filter')!.id}`);
    expect(a.el().querySelector('feTurbulence')!.getAttribute('baseFrequency')).toBe('0.08');
  });

  it('dries the ink on Fraunces as one piece', () => {
    const { el } = overlay({ intro: 'ink-drying', font: 'fraunces' });
    expect(el().querySelector('.ts-dry')!.textContent).toBe('Wall Decor');
  });

  it('a gradient moves onto the pieces while they play', () => {
    const { el } = overlay({ intro: 'word-rise', gradient: ['#b7582b', '#d56f79'] });
    expect(el().dataset.paint).toBe('gradient');
    for (const p of el().querySelectorAll<HTMLElement>('.ts-piece'))
      expect(p.style.backgroundImage).toMatch(/linear-gradient/);
  });

  it('stops at once when the title changes while it plays', () => {
    const style: TitleStyle = { intro: 'word-rise' };
    const css = titleCss(style, titlePaint(style, '#fff'), 'page');
    const view = render(
      <TitleOverlay collectionId="z" text="Wall" titleStyle={style} css={css} editing={false} />,
    );
    view.rerender(
      <TitleOverlay collectionId="z" text="Walls" titleStyle={style} css={css} editing={false} />,
    );
    const el = view.container.querySelector<HTMLElement>('[data-title-overlay]')!;
    expect(el.dataset.introState).toBe('done');
    expect(el.textContent).toBe('Walls');
  });
});

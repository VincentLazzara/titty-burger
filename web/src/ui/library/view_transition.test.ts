// @vitest-environment jsdom
// vitest:view_transition (2026-11-13): which steps between collection pages get a view
// transition, and how they move (design review 2026-11-13): each step takes at most --dur-slow
// with no blur, the old page is gone before the new one comes up, and the main pane is named in
// the transition only while a page step runs, so the theme's cross-fade never lifts it over an
// open sheet.
import { renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeRoute, parseRoute, type Route } from '@/ui/route';
import { pageShift, usePageTransitions } from './viewTransition';

type Wrap = (prev: Route, next: Route, apply: () => void) => void;
const hook = vi.hoisted(() => ({ wrap: null as Wrap | null }));
vi.mock('@/ui/route', async (orig) => ({
  ...(await orig<typeof import('@/ui/route')>()),
  setRouteTransition: (fn: Wrap) => {
    hook.wrap = fn;
    return () => {
      if (hook.wrap === fn) hook.wrap = null;
    };
  },
}));

const parents: Record<string, string[]> = { apt: [], bath: ['apt'], kitchen: ['apt'] };
const ancestors = (id: string) => parents[id] ?? [];
const c = (id: string) => parseRoute(`#/c/${id}`);

describe('page steps', () => {
  it('into a child, out to a parent, across to a sibling', () => {
    expect(pageShift(c('apt'), c('bath'), ancestors)).toBe('deeper');
    expect(pageShift(c('bath'), c('apt'), ancestors)).toBe('up');
    expect(pageShift(c('bath'), c('kitchen'), ancestors)).toBe('across');
  });

  it('nothing for the same page, another area, or an item opening', () => {
    expect(pageShift(c('apt'), c('apt'), ancestors)).toBeNull();
    expect(pageShift(homeRoute(), c('apt'), ancestors)).toBeNull();
    expect(pageShift(c('apt'), parseRoute('#/tag/brass'), ancestors)).toBeNull();
    expect(pageShift(c('apt'), { ...c('bath'), item: 'x' }, ancestors)).toBeNull();
  });
});

describe('the step’s marker', () => {
  afterEach(() => {
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    delete document.documentElement.dataset.pageShift;
  });

  it('is on the html element from before the browser’s picture until the step is done', async () => {
    let finish!: () => void;
    const seen: (string | undefined)[] = [];
    (document as { startViewTransition?: unknown }).startViewTransition = (update: () => void) => {
      // The old page's picture is taken now: the pane must already be named.
      seen.push(document.documentElement.dataset.pageShift);
      update();
      return { finished: new Promise<void>((r) => (finish = r)) };
    };
    const pane = { current: document.createElement('div') };
    renderHook(() => usePageTransitions(ancestors, pane, true));
    const apply = vi.fn(() => seen.push(document.documentElement.dataset.pageShift));
    hook.wrap!(c('apt'), c('bath'), apply);
    expect(seen).toEqual(['deeper', 'deeper']);
    expect(apply).toHaveBeenCalledOnce();
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.dataset.pageShift).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue('--vt-x')).toBe('');
  });

  it('is never set for a step that is not between pages', () => {
    const start = vi.fn();
    (document as { startViewTransition?: unknown }).startViewTransition = start;
    const pane = { current: document.createElement('div') };
    renderHook(() => usePageTransitions(ancestors, pane, true));
    const apply = vi.fn();
    hook.wrap!(homeRoute(), c('apt'), apply);
    expect(start).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.pageShift).toBeUndefined();
  });
});

describe('motion (styles.css)', () => {
  const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
  const section = css.slice(
    css.indexOf('Steps between collection pages as a view transition'),
    css.indexOf("A link list's line"),
  );

  it('names the main pane only while a page step runs', () => {
    expect(section).toContain(
      'html[data-page-shift] .main-scroll {\n  view-transition-name: scene;',
    );
    // Nowhere else is the pane (or anything) named: a theme cross-fade lifts nothing.
    const names = [...css.matchAll(/([^{}]+)\{[^}]*view-transition-name:/g)].map((m) =>
      m[1].trim(),
    );
    expect(names).toEqual([expect.stringMatching(/html\[data-page-shift\] \.main-scroll$/)]);
  });

  it('takes at most --dur-slow per step, with no blur', () => {
    expect(section).not.toMatch(/blur\(/);
    expect(section).not.toMatch(/calc\(var\(--dur/);
    const durations = [...section.matchAll(/animation: [\w-]+ (var\(--[\w-]+\))/g)].map(
      (m) => m[1],
    );
    expect(durations.length).toBeGreaterThanOrEqual(6);
    for (const d of durations)
      expect(['var(--dur-fast)', 'var(--dur)', 'var(--dur-slow)']).toContain(d);
  });

  it('fades the old page out before the new one comes up (no double exposure)', () => {
    for (const shift of ['deeper', 'up', 'across']) {
      const old = section.match(
        new RegExp(
          `html\\[data-page-shift='${shift}'\\]::view-transition-old\\(scene\\) \\{\\s*animation: ([\\w-]+) (var\\(--[\\w-]+\\))`,
        ),
      )!;
      const next = section.match(
        new RegExp(
          `html\\[data-page-shift='${shift}'\\]::view-transition-new\\(scene\\) \\{\\s*animation: ([\\w-]+) (var\\(--[\\w-]+\\))`,
        ),
      )!;
      expect(old[2], shift).toBe('var(--dur-fast)');
      expect(next[2], shift).toBe('var(--dur-slow)');
      // The new page holds at no opacity for the first 30% (108 ms), while the old one fades.
      const frames = section.slice(section.indexOf(`@keyframes ${next[1]} {`));
      expect(frames, shift).toMatch(/^@keyframes [\w-]+ \{\s*0%,\s*30% \{\s*opacity: 0;/);
    }
  });

  it('keeps reduced motion still, and the theme fade at --dur', () => {
    expect(section).toMatch(
      /prefers-reduced-motion: reduce\) \{\s*::view-transition-old\(scene\),\s*::view-transition-new\(scene\) \{\s*animation: none;/,
    );
    const root = [...css.matchAll(/::view-transition-new\(root\) \{([^}]*)\}/g)].map((m) => m[1]);
    expect(root).toHaveLength(1);
    expect(root[0]).toContain('animation-duration: var(--dur);');
  });

  it('caps the scene’s own page steps at --dur-slow too', () => {
    for (const shift of ['deeper', 'up', 'across']) {
      const at = css.indexOf(`.scene[data-shift='${shift}'] {`);
      const body = css.slice(at, css.indexOf('}', at));
      expect(body, shift).toContain('--scene-dur: var(--dur-slow);');
    }
  });
});

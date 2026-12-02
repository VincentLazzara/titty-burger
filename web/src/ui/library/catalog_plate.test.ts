// @vitest-environment jsdom
// vitest:catalog_plate (WP-10.19, phase-7 review 1): a catalog card's plate is light in every
// theme, so a cut-out and a seller's white-backed photo always sit on the same ground. The plate
// follows the page's own colors when a collection page has them (a dark page in a light app, a
// light page in a dark app), else the app's theme. The cascade is resolved here from styles.css.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');

/** Split a selector list on its top-level commas. */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth += 1;
    else if (list[i] === ')') depth -= 1;
    else if (list[i] === ',' && depth === 0) {
      out.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out.filter(Boolean);
}

/** Specificity as one number (ids, then classes, attributes and pseudo-classes, then types). */
function specificity(sel: string): number {
  const bare = sel.replace(/:(not|is)\(/g, ' (').replace(/[()]/g, ' ');
  const ids = (bare.match(/#[\w-]+/g) ?? []).length;
  const classes =
    (bare.match(/\.[\w-]+/g) ?? []).length +
    (bare.match(/\[[^\]]*\]/g) ?? []).length +
    (bare.match(/(^|[^:]):[\w-]+/g) ?? []).length;
  const types = (bare.replace(/\[[^\]]*\]/g, '').match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
  return ids * 10_000 + classes * 100 + types;
}

interface Decl {
  selector: string;
  value: string;
  order: number;
}

/** Every top-level declaration of `prop` in styles.css, in source order. */
function declarations(prop: string): Decl[] {
  const out: Decl[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let order = 0;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const value = new RegExp(`${prop}:\\s*([^;]+);`).exec(m[2])?.[1].trim();
    order += 1;
    if (!value) continue;
    const head = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    for (const selector of selectors(head)) out.push({ selector, value, order });
  }
  return out;
}

/** The value of `prop` that wins on `el` (custom properties also inherit from ancestors). */
function resolve(el: Element, prop: string): string | null {
  const decls = declarations(prop);
  for (let node: Element | null = el; node; node = node.parentElement) {
    let best: (Decl & { spec: number }) | null = null;
    for (const d of decls) {
      if (!node.matches(d.selector)) continue;
      const spec = specificity(d.selector);
      if (!best || spec > best.spec || (spec === best.spec && d.order > best.order))
        best = { ...d, spec };
    }
    if (best) return best.value;
  }
  return null;
}

type Root = 'light' | 'dark' | 'darkroom' | 'studio' | 'paper';

function frame(root: Root, page: 'none' | 'light' | 'dark', host: 'doc' | 'portal' = 'doc') {
  const html = document.documentElement;
  html.removeAttribute('data-theme');
  html.removeAttribute('data-preset');
  if (root === 'light' || root === 'paper') html.setAttribute('data-theme', 'light');
  if (root === 'dark' || root === 'darkroom' || root === 'studio')
    html.setAttribute('data-theme', 'dark');
  if (root === 'darkroom' || root === 'studio' || root === 'paper')
    html.setAttribute('data-preset', root);
  const wrap = document.createElement('div');
  if (page !== 'none') {
    if (host === 'doc') wrap.className = 'page-doc';
    else wrap.setAttribute('data-page-theme', '');
    wrap.setAttribute('data-colors', page);
  }
  const el = document.createElement('div');
  el.className = 'card-frame catalog-frame';
  wrap.append(el);
  document.body.append(wrap);
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

const LIGHT_NEUTRAL = '#e9e8e4';

describe('the catalog plate', () => {
  it.each([['light'], ['paper']] as [Root][])(
    'is the card’s own white in the %s app without page colors',
    (root) => {
      expect(resolve(frame(root, 'none'), '--catalog-plate')).toBe('var(--surface)');
    },
  );

  it.each([['dark'], ['darkroom'], ['studio']] as [Root][])(
    'is a light neutral in the %s app without page colors',
    (root) => {
      const el = frame(root, 'none');
      expect(resolve(el, '--catalog-plate')).toBe(LIGHT_NEUTRAL);
      expect(resolve(el, '--catalog-edge')).toMatch(/rgb\(255 255 255/);
    },
  );

  it.each(
    (['light', 'paper', 'dark', 'darkroom', 'studio'] as Root[]).flatMap((root) =>
      (['doc', 'portal'] as const).map((host) => [root, host] as const),
    ),
  )('stays a light neutral on a dark-colored page in the %s app (%s)', (root, host) => {
    const el = frame(root, 'dark', host);
    expect(resolve(el, '--catalog-plate')).toBe(LIGHT_NEUTRAL);
    expect(resolve(el, '--catalog-edge')).toMatch(/rgb\(255 255 255/);
  });

  it.each(
    (['light', 'paper', 'dark', 'darkroom', 'studio'] as Root[]).flatMap((root) =>
      (['doc', 'portal'] as const).map((host) => [root, host] as const),
    ),
  )('is the page’s light card on a light-colored page in the %s app (%s)', (root, host) => {
    const el = frame(root, 'light', host);
    expect(resolve(el, '--catalog-plate')).toBe('var(--surface)');
    expect(resolve(el, '--catalog-edge')).toBe('0 0 #0000');
  });
});

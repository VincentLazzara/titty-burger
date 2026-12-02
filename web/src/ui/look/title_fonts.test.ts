// @vitest-environment jsdom
// vitest:title_fonts (styled collection titles, 2026-11-21): the curated title faces have unique
// ids (the stored TitleFontId list), a name from the catalog, a stack ending in a generic family,
// a loader that resolves once, self-hosted packages pinned exactly; ensureTitleFont waits for
// document.fonts and never rejects; the type CSS of a title style.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TITLE_FONT_IDS } from '@/core/page/identity_props';
import { hasMessage } from '@/messages/t';
import {
  ensureTitleFont,
  once,
  TITLE_FONTS,
  titleFont,
  titleTypeCss,
  titleVariation,
} from './title_fonts';

const GENERIC = /(serif|sans-serif|monospace|cursive|system-ui)$/;

afterEach(() => {
  Reflect.deleteProperty(document, 'fonts');
});

describe('title fonts', () => {
  it('covers every stored font id once, each named and ending in a generic family', () => {
    const ids = TITLE_FONTS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...TITLE_FONT_IDS].sort());
    for (const f of TITLE_FONTS) {
      expect(hasMessage(`identity.font.${f.id}`), f.id).toBe(true);
      expect(f.label).not.toBe(`identity.font.${f.id}`);
      expect(f.family.split(',').at(-1)!.trim()).toMatch(GENERIC);
      expect(f.weights[0]).toBeLessThanOrEqual(f.weights[1]);
      if (!f.variable) expect(f.weights).toEqual([400, 400]);
    }
    expect(titleFont('fraunces')?.axes).toEqual({ soft: true, wonk: true, opsz: true });
    expect(titleFont('comic-sans')).toBeNull();
    expect(titleFont(null)).toBeNull();
  });

  it('loads each face with a promise that resolves, once', async () => {
    for (const f of TITLE_FONTS) {
      const p = f.load();
      expect(p).toBeInstanceOf(Promise);
      await expect(p).resolves.toBeUndefined();
      expect(f.load()).toBe(p);
    }
  });

  it('a face whose load failed is loaded again next time', async () => {
    let calls = 0;
    const load = once(async () => {
      calls += 1;
      if (calls === 1) throw new Error('chunk failed to load');
    });
    await expect(load()).rejects.toThrow('chunk failed to load');
    await expect(load()).resolves.toBeUndefined();
    await load();
    expect(calls).toBe(2);
  });

  it('pins every Fontsource package it imports, exactly, in package.json', () => {
    const src = readFileSync(join(import.meta.dirname, 'title_fonts.ts'), 'utf8');
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dirname, '../../../package.json'), 'utf8'),
    );
    const used = new Set(
      [...src.matchAll(/import\('(@fontsource(?:-variable)?\/[a-z0-9-]+)/g)].map((m) => m[1]),
    );
    expect(used.size).toBeGreaterThanOrEqual(11);
    for (const name of used) expect(pkg.dependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('waits for document.fonts before a face counts as ready, and never rejects', async () => {
    const load = vi.fn(() => Promise.resolve([]));
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    await expect(ensureTitleFont('fraunces', { weight: 600, italic: true })).resolves.toBe(true);
    expect(load).toHaveBeenCalledWith("italic 600 1em 'Fraunces Variable'");
    await expect(ensureTitleFont('nope')).resolves.toBe(false);
    load.mockImplementationOnce(() => Promise.reject(new Error('network')));
    await expect(ensureTitleFont('gloock')).resolves.toBe(false);
  });

  it('sets a title style’s face, weight, tracking, case and slant', () => {
    expect(titleTypeCss(null)).toEqual({});
    expect(
      titleTypeCss({ font: 'bodoni-moda', weight: 800, tracking: 6, case: 'upper', italic: false }),
    ).toEqual({
      fontFamily: titleFont('bodoni-moda')!.family,
      fontWeight: 800,
      letterSpacing: '0.06em',
      textTransform: 'uppercase',
      fontStyle: 'normal',
    });
    expect(titleTypeCss({ tracking: -2, case: 'lower' })).toEqual({
      letterSpacing: '-0.02em',
      textTransform: 'lowercase',
    });
    expect(titleVariation({ font: 'fraunces', effect: 'ink' })).toBe("'SOFT' 100, 'WONK' 1");
    expect(titleVariation({ font: 'gloock', effect: 'ink' })).toBeUndefined();
    expect(titleTypeCss({ font: 'fraunces', effect: 'ink' }).fontVariationSettings).toBe(
      "'SOFT' 100, 'WONK' 1",
    );
  });
});

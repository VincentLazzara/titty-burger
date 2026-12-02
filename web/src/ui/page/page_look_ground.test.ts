// A page's own colors follow the library's theme (2026-11-12): dark text set on a page that keeps
// the library's document is shown light when the library turns dark, and the texture on the sheet
// is made for the sheet's ground.
import { describe, expect, it } from 'vitest';
import { contrastRatio, normalizePageStyle } from '@/core/page/style';
import { pageLook } from './look';

const vars = (style: unknown, library?: { color: string; dark: boolean }) =>
  pageLook(normalizePageStyle(style), library).style as Record<string, string>;

describe('pageLook on the library ground', () => {
  const own = { text_color: '#2a2620', heading_color: '#191611', accent: '#8a4b1f' };

  it('keeps the colors as set on a light library', () => {
    const v = vars(own, { color: '#ffffff', dark: false });
    expect(v['--page-text']).toBe('#2a2620');
    expect(v['--page-heading']).toBe('#191611');
  });

  it('turns them light on a dark library, so nothing needs switching by hand', () => {
    const v = vars(own, { color: '#1d1f22', dark: true });
    expect(contrastRatio(v['--page-text'], '#1d1f22')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(v['--page-heading'], '#1d1f22')).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(v['--page-accent'], '#1d1f22')).toBeGreaterThanOrEqual(3);
  });

  it('a document color of its own decides, not the library', () => {
    const v = vars({ ...own, doc_color: '#16181c' }, { color: '#ffffff', dark: false });
    expect(contrastRatio(v['--page-text'], '#16181c')).toBeGreaterThanOrEqual(4.5);
  });

  it('the grain lies on a sheet; a hatch stays around it', () => {
    expect(vars({ texture: 'grain', doc_color: '#16181c' })['--page-texture']).toMatch(/radial/);
    expect(vars({ texture: 'diagonal', doc_color: '#16181c' })['--page-texture']).toBeUndefined();
  });
});

// @vitest-environment jsdom
// vitest:link_logo (WP-10.37, feedback B3): a saved page shows its preview image; without one, its
// site's logo on a panel in the site's color, the placard's words under it; a placard of words
// only when neither is known. The logo face's height is known before anything loads.
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardHeight } from '@/ui/library/Card';
import { asset, draw, item, px, stubBrowser } from './card_test_kit';
import { cardAspect, faceLayout } from './layout';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

beforeEach(() => stubBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const page = item({
  id: 'lnk',
  type: 'bookmark',
  title: 'Shower systems, rainfall heads and valves',
  source_url: 'https://www.example-bath.com/showers',
  source_site_name: 'Example Bath',
  source_theme_color: '#1f6feb',
});
const icon = asset('icon', { mime: 'image/png', width: 180, height: 180 });
const preview = asset('preview', { width: 1200, height: 630 });

describe('a saved page’s picture', () => {
  it('shows the logo on a panel when the page has no preview image', () => {
    const L = faceLayout(page, [icon], 260, { face: 'placard' });
    expect(L.face).toBe('placard');
    expect(L.caption).toBe('placard');
    expect(L.pic).toBe(Math.round((260 * 10) / 16));
    const { frame, height } = draw(page, { assets: [icon], face: 'placard' });
    expect(height).toBe(cardHeight(page, [icon], 260, { face: 'placard' }));
    const panel = frame.querySelector<HTMLElement>('[data-panel="logo"]')!;
    expect(panel).not.toBeNull();
    expect(px(panel.style.height)).toBe(L.pic);
    // The site's color under the logo, faint; the logo itself in a tile.
    expect(panel.style.getPropertyValue('--logo-color')).toBe('#1f6feb');
    expect(panel.querySelector('[data-logo-tile]')).not.toBeNull();
    expect(frame.querySelector('[data-caption="placard"]')).not.toBeNull();
  });

  it('prefers the preview image to the logo', () => {
    const { frame } = draw(page, { assets: [preview, icon] });
    expect(frame.querySelector('[data-panel="preview"]')).not.toBeNull();
    expect(frame.querySelector('[data-panel="logo"]')).toBeNull();
  });

  it('is a placard of words only when neither is known', () => {
    expect(faceLayout(page, [], 260, { face: 'placard' }).pic).toBe(0);
    const { frame } = draw(page, { assets: [], face: 'placard' });
    expect(frame.querySelector('[data-panel="logo"]')).toBeNull();
    expect(frame.querySelector('[data-face-body="placard"]')).not.toBeNull();
  });

  it('never takes a failed or unuploaded icon for a logo', () => {
    for (const state of ['failed', 'pending_upload']) {
      expect(faceLayout(page, [{ ...icon, state }], 260).pic).toBe(0);
    }
  });

  it('gives the logo to a collection’s picture faces and to Justified rows', () => {
    for (const face of ['glass', 'postcard'] as const) {
      const { frame } = draw(page, { assets: [icon], face });
      expect(frame.querySelector('[data-panel="logo"]'), face).not.toBeNull();
      cleanup();
    }
    expect(cardAspect(page, [icon])).toBe(1.6);
    expect(cardAspect(page, [])).toBe(1);
  });
});

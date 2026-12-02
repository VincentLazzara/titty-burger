// vitest:scene (2026-11-13): the main pane's scene changes match the step taken.
import { describe, expect, it } from 'vitest';
import { homeRoute, parseRoute } from '@/ui/route';
import { sceneOf, sceneShift, type Scene } from './scene';

const view = { searching: false, pageId: null, piles: false, auctions: false };
const page = (id: string): Scene => sceneOf(parseRoute(`#/c/${id}`), { ...view, pageId: id });
// apt > bath > vanity; kitchen beside bath.
const parents: Record<string, string[]> = {
  apt: [],
  bath: ['apt'],
  kitchen: ['apt'],
  vanity: ['bath', 'apt'],
};
const ancestors = (id: string) => parents[id] ?? [];

describe('scene shifts', () => {
  const home = sceneOf(homeRoute(), view);

  it('the first scene and the same scene do not move', () => {
    expect(sceneShift(null, home, ancestors)).toBeNull();
    expect(sceneShift(home, sceneOf(homeRoute(['favorites']), view), ancestors)).toBeNull();
  });

  it('another area is the full change', () => {
    expect(sceneShift(home, page('apt'), ancestors)).toBe('area');
    expect(sceneShift(page('apt'), sceneOf(parseRoute('#/tag/brass'), view), ancestors)).toBe(
      'area',
    );
    expect(sceneShift(home, sceneOf(homeRoute(), { ...view, searching: true }), ancestors)).toBe(
      'area',
    );
  });

  it('into a collection comes forward, out of one settles back, a sibling moves across', () => {
    expect(sceneShift(page('apt'), page('bath'), ancestors)).toBe('deeper');
    expect(sceneShift(page('apt'), page('vanity'), ancestors)).toBe('deeper');
    expect(sceneShift(page('vanity'), page('apt'), ancestors)).toBe('up');
    expect(sceneShift(page('bath'), page('kitchen'), ancestors)).toBe('across');
  });

  it('one list to another moves across', () => {
    const brass = sceneOf(parseRoute('#/tag/brass'), view);
    expect(sceneShift(brass, sceneOf(parseRoute('#/tag/textile'), view), ancestors)).toBe('across');
    expect(sceneShift(brass, sceneOf(parseRoute('#/trash'), view), ancestors)).toBe('across');
  });
});

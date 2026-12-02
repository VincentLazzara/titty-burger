// The collection piles under reduced motion (WP-10.13; phase-1 review): the prints keep their
// resting tilt, and every move under the pointer or keyboard focus waits for motion-safe.
import { describe, expect, it } from 'vitest';
import { COVER_LIFT, TILTS } from './CollectionsView';

const moves = (classes: string) =>
  classes
    .split(/\s+/)
    .filter((c) => /group-(hover|focus-visible):/.test(c) && /(translate|rotate)/.test(c));

describe('collection piles', () => {
  it('spread and lift only when motion is allowed', () => {
    for (const classes of [...TILTS, COVER_LIFT]) {
      expect(moves(classes).length).toBeGreaterThan(0);
      for (const c of moves(classes)) expect(c).toMatch(/^motion-safe:/);
    }
    // The resting tilt is not motion: it stays.
    expect(TILTS[0]).toMatch(/(^| )-rotate-\[5deg\]/);
  });
});

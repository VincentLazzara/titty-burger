// vitest:stack_layouts (WP-10.30 integration, R-25, C13): a stack collapses into one tile in the
// placed layouts (Grid, Masonry, Justified), which draw StackCard. List and Film have no stack row,
// so there its members show one by one: none of them is hidden behind a top member.
import { describe, expect, it } from 'vitest';
import { LAYOUTS } from '@/prefs/prefs';
import { collapsesStacks } from './entries';

describe('collapsesStacks', () => {
  it('is true for the placed layouts and false for List and Film', () => {
    expect(LAYOUTS.filter(collapsesStacks)).toEqual(['grid', 'masonry', 'justified']);
  });
});

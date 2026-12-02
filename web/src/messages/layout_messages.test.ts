// The catalog keys WP-10.23 builds by family (07 §8.3): a name for every layout, sort and list
// density of the Display panel, every date group, and a name for every row layout of a collection
// page (the Pile keeps its stored key `stack`, R-60). A layout's line under its name went in round
// 3 (a1-catalog): the block menus show one word, and a tip where the word is not enough.
import { describe, expect, it } from 'vitest';
import { ROW_LAYOUTS } from '@/core/page/layouts';
import { LAYOUTS, LIST_DENSITIES, SORTS } from '@/prefs/prefs';
import { hasMessage, t } from './t';

describe('layout messages', () => {
  it('has every key of the families the layouts build', () => {
    const families: [string, readonly string[]][] = [
      ['layout', LAYOUTS],
      ['display.sortBy', SORTS],
      ['list', LIST_DENSITIES],
      ['dateGroup', ['today', 'yesterday', 'earlierThisWeek', 'lastWeek']],
      ['page.layout', ROW_LAYOUTS],
      [
        'display',
        ['bar', 'sort', 'layout', 'panel', 'useEverywhere', 'shuffle', 'size', 'names', 'gap'],
      ],
      ['display', ['dates', 'groupBy', 'density', 'keyMac', 'keyOther', 'usedEverywhere']],
    ];
    const missing = families.flatMap(([prefix, values]) =>
      values.map((v) => `${prefix}.${v}`).filter((k) => !hasMessage(k)),
    );
    expect(missing).toEqual([]);
  });

  it('calls the stack row layout a Pile and fills the counts', () => {
    expect(t('page.layout.stack')).toBe('Pile');
    expect(t('page.layout.pileOpen', { count: 12 })).toBe('Show all 12 cards');
    expect(t('page.strip.roll', { n: 2, name: 'Lisbon trip' })).toBe('Roll 2 · Lisbon trip');
    expect(t('display.px', { n: 260 })).toBe('260 px');
  });
});

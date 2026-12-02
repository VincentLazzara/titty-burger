// Track A's message families (WP-10.21): every Home filter has its chip label, and the shell's
// titles, navigation and search strings exist.
import { describe, expect, it } from 'vitest';
import { HOME_FILTERS } from '@/ui/route';
import { hasMessage, t } from './t';

describe('shell messages', () => {
  it('has a label for every Home filter', () => {
    expect(HOME_FILTERS.filter((f) => !hasMessage(`home.filter.${f}`))).toEqual([]);
  });

  it('has the titles, navigation and search strings', () => {
    const keys = [
      'title.page',
      'title.home',
      'title.search',
      'nav.home',
      'nav.homeLink',
      'nav.search',
      'nav.endingSoon',
      'home.unsorted',
      'home.everything',
      'home.emptyUnsorted',
      'search.results',
      'search.resultsFor',
      'search.within',
      'empty.searchText',
      'empty.search',
      'trash.empty',
      'trash.note',
      'sidebar.foldedCount',
    ];
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
    expect(t('title.page', { name: 'Home' })).toBe('Home · Saver');
    expect(t('search.placeholder')).toMatch(/^Search/);
    expect(t('search.results', { count: 1 })).toBe('1 result');
  });
});

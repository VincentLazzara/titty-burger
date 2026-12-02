// The message families of track H (WP-10.28, 07 §8.3): capture.*, install.*, prefsSync.*. Keys
// built at run time (plurals, the failure reasons, the shortcut by platform) are checked here.
import { describe, expect, it } from 'vitest';
import { hasMessage, t } from './t';

describe('capture, install and synced-preference messages', () => {
  it('has every key the capture code builds', () => {
    const keys = [
      'capture.saved',
      'capture.savedIn',
      'capture.notSaved',
      'capture.tooLarge',
      'capture.videoTooLarge',
      'capture.unreadable',
      'capture.retry',
      'capture.keys.mac',
      'capture.keys.other',
      'capture.dropHome',
      'capture.dropTo',
      'capture.dropHint',
      'capture.offline',
      'install.item',
      'install.done',
      'prefsSync.notSaved',
      'prefsSync.synced',
    ];
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
  });

  it('counts saves in the toast and names the place', () => {
    expect(t('capture.saved', { count: 1 })).toBe('Saved 1 item');
    expect(t('capture.saved', { count: 3 })).toBe('Saved 3 items');
    expect(t('capture.savedIn', { count: 2, name: 'Lisbon trip' })).toBe(
      'Saved 2 items to Lisbon trip',
    );
    expect(t('capture.dropTo', { name: 'Lisbon trip' })).toBe('Drop to save to Lisbon trip');
  });

  // WP-10.79: prose is not pinned here; vitest:copy_length holds the length. The field's label
  // stays a few words, and says what it takes.
  it('labels the capture field in a few words', () => {
    expect(t('capture.placeholder')).toMatch(/note/i);
    expect(t('capture.placeholder')).toMatch(/link/i);
    expect(t('capture.placeholder').split(' ').length).toBeLessThanOrEqual(4);
  });
});

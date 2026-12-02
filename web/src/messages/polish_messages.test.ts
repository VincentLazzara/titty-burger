// Track I's message families (WP-10.29): the empty tab, the board's own history, the settings'
// slider value, and keep-offline copy that names no browser (audit #50: the library runs in any).
import { describe, expect, it } from 'vitest';
import { hasMessage, t } from './t';

describe('polish messages', () => {
  it('has the empty tab, board history and slider strings', () => {
    const keys = [
      'page.tabEmpty.title',
      'page.tabEmpty.lead',
      'page.tabEmpty.addRow',
      'page.tabEmpty.insert',
      'settings.densityValue',
      'prefsSync.synced',
      'alerts.settings.title',
      'install.item',
    ];
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
    expect(t('settings.densityValue', { px: 260 })).toBe('260 px');
  });

  it('names no browser in the keep-offline copy', () => {
    for (const key of [
      'settings.keep',
      'settings.keepHint',
      'settings.keepGranted',
      'settings.keepDenied',
      'settings.keepOff',
      'settings.lead',
    ])
      expect(t(key), key).not.toMatch(/Firefox|Chrome|Safari|Edge|Brave|Opera/);
  });
});

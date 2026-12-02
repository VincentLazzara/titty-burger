// The message families of track F (WP-10.26, 07 §8.3): auctions.*, plan.*, alerts.*, urgency.*,
// listing.*. Keys built at run time (levels, kinds, statuses, plurals) are checked here.
import { describe, expect, it } from 'vitest';
import { hasMessage, t } from './t';

const LEVELS = ['day', 'hour', 'now'] as const;

describe('auctions, priority, alert and urgency messages', () => {
  it('has every key the code builds', () => {
    const keys = [
      ...LEVELS.flatMap((l) => [`alerts.one.${l}`, `alerts.many.${l}`, `alerts.body.${l}`]),
      ...['calm', 'day', 'hour', 'now'].map((l) => `urgency.text.${l}`),
      'urgency.ended',
      'urgency.unknown',
      'urgency.left',
      'urgency.leftAsOf',
      'urgency.asOf',
      ...['bid', 'estimate', 'price', 'final'].map((k) => `listing.kind.${k}`),
      ...['external', 'own_refresh', 'visit'].map((k) => `listing.source.${k}`),
      ...['open', 'closing', 'closed', 'removed', 'unknown'].map((s) => `auctions.lotStatus.${s}`),
      ...['open', 'closed', 'archived'].map((s) => `auctions.state.${s}`),
      'auctions.title',
      'auctions.view.all',
      'auctions.view.priority',
      'auctions.section.soon',
      'auctions.section.later',
      'auctions.section.ended',
      'auctions.finalBid',
      'auctions.tracked',
      'plan.priority',
      'plan.setTier',
      'plan.clearTier',
      'plan.unranked',
      'plan.maxTotal',
      'alerts.withAsOf',
      'alerts.list',
      'alerts.listMore',
      'alerts.open',
      'alerts.show',
      'alerts.push.fallback',
      'alerts.settings.title',
      'alerts.settings.switch',
      'alerts.settings.why',
      'alerts.settings.denied',
      'alerts.settings.unsupported',
      'alerts.settings.pushOn',
      'alerts.settings.pushOff',
      'alerts.settings.pushFailed',
      'alerts.settings.scope',
      'alerts.settings.scopeAll',
      'alerts.settings.scopePriority',
    ];
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
  });

  it('says the header counts and the alerts in plain words', () => {
    expect(t('auctions.openCount', { count: 12 })).toBe('12 open');
    expect(t('auctions.endToday', { count: 1 })).toBe('1 ends today');
    expect(t('auctions.endToday', { count: 3 })).toBe('3 end today');
    expect(t('alerts.many.hour', { count: 3 })).toBe('3 lots end within 1 hour');
    expect(t('alerts.one.now', { title: 'Brass lamp' })).toBe(
      'Brass lamp ends within 10 minutes',
    );
    expect(t('alerts.settings.switch')).toBe('Notify me when lots are ending');
  });

  // WP-10.79: a denial still says how to retry, in one line (vitest:copy_length holds the length).
  it('says how to retry a denied permission', () => {
    expect(t('alerts.settings.denied')).toMatch(/allow notifications/i);
    expect(t('alerts.settings.denied')).toMatch(/site settings/i);
  });
});

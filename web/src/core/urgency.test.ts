// vitest:urgency (WP-10.26, R-36): a lot's urgency level from its end time, the countdown text of
// each level, and how often a countdown ticks. Boundaries are inclusive at exactly 24 h, 1 h and
// 10 min.
import { describe, expect, it } from 'vitest';
import {
  countdown,
  isStale,
  nextTickMs,
  STALE_END_MS,
  tickMs,
  untilNextLevelMs,
  urgency,
  URGENCY_MS,
  URGENCY_RANK,
  mostUrgent,
} from './urgency';

const NOW = Date.parse('2026-11-08T16:00:00Z');
const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

describe('urgency levels', () => {
  it('has the thresholds of R-36', () => {
    expect(URGENCY_MS).toEqual({ day: 24 * H, hour: H, now: 10 * M });
  });

  it('is unknown without an end time', () => {
    expect(urgency(null, NOW)).toBe('unknown');
    expect(urgency(undefined, NOW)).toBe('unknown');
    expect(urgency(Number.NaN, NOW)).toBe('unknown');
  });

  it('is calm beyond 24 hours', () => {
    expect(urgency(NOW + 24 * H + 1, NOW)).toBe('calm');
    expect(urgency(NOW + 3 * D, NOW)).toBe('calm');
  });

  it('includes each threshold in its level', () => {
    expect(urgency(NOW + 24 * H, NOW)).toBe('day');
    expect(urgency(NOW + H + 1, NOW)).toBe('day');
    expect(urgency(NOW + H, NOW)).toBe('hour');
    expect(urgency(NOW + 10 * M + 1, NOW)).toBe('hour');
    expect(urgency(NOW + 10 * M, NOW)).toBe('now');
    expect(urgency(NOW + 1, NOW)).toBe('now');
  });

  it('is ended at and after the end', () => {
    expect(urgency(NOW, NOW)).toBe('ended');
    expect(urgency(NOW - D, NOW)).toBe('ended');
  });

  it('orders the levels from calm to now', () => {
    expect(mostUrgent(['calm', 'day', 'hour'])).toBe('hour');
    expect(mostUrgent(['day', 'now', 'calm'])).toBe('now');
    expect(mostUrgent([])).toBe('calm');
    expect(URGENCY_RANK.now).toBeGreaterThan(URGENCY_RANK.hour);
  });
});

describe('countdown text', () => {
  it('says days and hours when calm', () => {
    expect(countdown(NOW + 2 * D + 19 * H + 30 * M, NOW)).toBe('2d 19h');
    expect(countdown(NOW + 24 * H + 1, NOW)).toBe('1d 0h');
  });

  it('says hours and minutes within a day', () => {
    expect(countdown(NOW + 5 * H + 12 * M + 40 * S, NOW)).toBe('5h 12m');
    expect(countdown(NOW + 24 * H, NOW)).toBe('24h 0m');
  });

  it('says minutes within the hour', () => {
    expect(countdown(NOW + 54 * M + 59 * S, NOW)).toBe('54m');
    expect(countdown(NOW + H, NOW)).toBe('60m');
  });

  it('says minutes and seconds in the last ten minutes', () => {
    expect(countdown(NOW + 8 * M + 12 * S, NOW)).toBe('8:12');
    expect(countdown(NOW + 10 * M, NOW)).toBe('10:00');
    expect(countdown(NOW + 5 * S + 400, NOW)).toBe('0:05');
  });

  it('says Ended after the end, and nothing made up without one', () => {
    expect(countdown(NOW, NOW)).toBe('Ended');
    expect(countdown(NOW - H, NOW)).toBe('Ended');
    expect(countdown(null, NOW)).toBe('No end time');
  });
});

describe('ticks', () => {
  it('ticks every 30 s, and every second only in the last ten minutes', () => {
    expect(tickMs('calm')).toBe(30 * S);
    expect(tickMs('day')).toBe(30 * S);
    expect(tickMs('hour')).toBe(30 * S);
    expect(tickMs('now')).toBe(S);
    expect(tickMs('ended')).toBeNull();
    expect(tickMs('unknown')).toBeNull();
  });

  it('wakes at the next level when it comes before the next tick', () => {
    // 10 min and 4 s left: the 'now' level starts in 4 s, before the 30 s tick.
    expect(nextTickMs(NOW + 10 * M + 4 * S, NOW)).toBe(4 * S);
    // On the second in the last ten minutes.
    expect(nextTickMs(NOW + 8 * M + 12 * S + 300, NOW)).toBe(300);
    expect(nextTickMs(NOW + 8 * M, NOW)).toBe(S);
    // Ends in 400 ms.
    expect(nextTickMs(NOW + 400, NOW)).toBe(400);
    expect(nextTickMs(NOW + 3 * D, NOW)).toBe(30 * S);
    expect(nextTickMs(NOW - 1, NOW)).toBeNull();
  });
});

describe('level changes', () => {
  it('says when the level next changes, for views that show only the level', () => {
    expect(untilNextLevelMs(NOW + 25 * H, NOW)).toBe(H);
    expect(untilNextLevelMs(NOW + 2 * H, NOW)).toBe(H);
    expect(untilNextLevelMs(NOW + 30 * M, NOW)).toBe(20 * M);
    expect(untilNextLevelMs(NOW + 5 * M, NOW)).toBe(5 * M);
    expect(untilNextLevelMs(NOW - 1, NOW)).toBeNull();
    expect(untilNextLevelMs(null, NOW)).toBeNull();
  });
});

describe('stale end times', () => {
  it('is stale when read more than an hour ago', () => {
    expect(STALE_END_MS).toBe(H);
    expect(isStale(NOW - H - 1, NOW)).toBe(true);
    expect(isStale(NOW - H, NOW)).toBe(false);
    expect(isStale(null, NOW)).toBe(false);
  });
});

// How urgent an auction lot is (WP-10.26, R-36, contract C14): a level from its effective end time
// (`listingValues(...).endsAt`), the countdown text of each level, and how often a countdown
// ticks. calm > 24 h; day ≤ 24 h; hour ≤ 1 h; now ≤ 10 min (each threshold belongs to its level);
// ended at and after the end; unknown without an end time. The end time is the last one a device
// read (the web reads no auction site), so one read more than an hour ago is "stale" and its
// countdown is shown as approximate, never as fresh.
import { t } from '@/messages/t';

export type Urgency = 'calm' | 'day' | 'hour' | 'now' | 'ended' | 'unknown';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The time left at which each level starts (inclusive). */
export const URGENCY_MS = { day: 24 * HOUR, hour: HOUR, now: 10 * MINUTE } as const;

/** An end time read longer ago than this is shown with "~" and "as of" (R-36). */
export const STALE_END_MS = HOUR;

/** Higher is more urgent; ended and unknown lots are not urgent at all. */
export const URGENCY_RANK: Record<Urgency, number> = {
  unknown: -1,
  ended: -1,
  calm: 0,
  day: 1,
  hour: 2,
  now: 3,
};

const valid = (ms: number | null | undefined): ms is number =>
  typeof ms === 'number' && Number.isFinite(ms);

export function urgency(endsAtMs: number | null | undefined, nowMs: number): Urgency {
  if (!valid(endsAtMs)) return 'unknown';
  const left = endsAtMs - nowMs;
  if (left <= 0) return 'ended';
  if (left <= URGENCY_MS.now) return 'now';
  if (left <= URGENCY_MS.hour) return 'hour';
  if (left <= URGENCY_MS.day) return 'day';
  return 'calm';
}

/** The most urgent of some open levels; calm when there are none. */
export function mostUrgent(levels: Iterable<Urgency>): Urgency {
  let best: Urgency = 'calm';
  for (const level of levels) if (URGENCY_RANK[level] > URGENCY_RANK[best]) best = level;
  return best;
}

/** "2d 19h", "5h 12m", "54m", "8:12", "Ended", or "No end time". */
export function countdown(endsAtMs: number | null | undefined, nowMs: number): string {
  const level = urgency(endsAtMs, nowMs);
  if (level === 'unknown') return t('urgency.unknown');
  if (level === 'ended') return t('urgency.ended');
  const left = (endsAtMs as number) - nowMs;
  const days = Math.floor(left / (24 * HOUR));
  const hours = Math.floor(left / HOUR);
  const minutes = Math.floor(left / MINUTE);
  const seconds = Math.floor(left / SECOND);
  switch (level) {
    case 'calm':
      return t('urgency.text.calm', { d: days, h: hours - days * 24 });
    case 'day':
      return t('urgency.text.day', { h: hours, m: minutes - hours * 60 });
    case 'hour':
      return t('urgency.text.hour', { m: minutes });
    default:
      return t('urgency.text.now', {
        m: minutes,
        ss: String(seconds - minutes * 60).padStart(2, '0'),
      });
  }
}

/** How often a countdown at this level re-renders; null when it no longer changes. */
export function tickMs(level: Urgency): number | null {
  if (level === 'ended' || level === 'unknown') return null;
  return level === 'now' ? SECOND : 30 * SECOND;
}

/**
 * How long until the level changes (the next threshold, or the end); null once it has ended or
 * without an end time. For views that show the level only, as the sidebar badge.
 */
export function untilNextLevelMs(
  endsAtMs: number | null | undefined,
  nowMs: number,
): number | null {
  const level = urgency(endsAtMs, nowMs);
  if (level === 'ended' || level === 'unknown') return null;
  const left = (endsAtMs as number) - nowMs;
  const next =
    level === 'calm'
      ? URGENCY_MS.day
      : level === 'day'
        ? URGENCY_MS.hour
        : level === 'hour'
          ? URGENCY_MS.now
          : 0;
  return Math.max(1, left - next);
}

/**
 * When a countdown should next re-render: its level's tick, or sooner when the next level (or the
 * end) comes first, so a row turns 'now' on time and starts ticking each second.
 */
export function nextTickMs(endsAtMs: number | null | undefined, nowMs: number): number | null {
  const level = urgency(endsAtMs, nowMs);
  const tick = tickMs(level);
  const change = untilNextLevelMs(endsAtMs, nowMs);
  if (tick === null || change === null) return null;
  // Each second of the last ten minutes, on the second, so "8:12" never lingers or skips.
  const aligned = level === 'now' ? ((endsAtMs as number) - nowMs) % SECOND || SECOND : tick;
  return Math.min(aligned, change);
}

/** Whether an end time was read so long ago that it may have moved (R-36). */
export function isStale(asOfMs: number | null | undefined, nowMs: number): boolean {
  return valid(asOfMs) && nowMs - asOfMs > STALE_END_MS;
}

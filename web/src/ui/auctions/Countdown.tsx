// A lot's countdown chip (R-36, contract C14), in the urgency color of its level: "2d 19h" muted,
// then "5h 12m", "54m" and "8:12" ticking each second in the last ten minutes, its dot pulsing once
// a second unless the user reduces motion. An end time read more than an hour ago shows "~" and a
// hollow dot, and says "as of 4:05 PM": a stale time is never shown as fresh. Used by the lot
// rows and the countdown card face (WP-10.22).
import { countdown, isStale, urgency } from '@/core/urgency';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Tip } from '@/ui/kit/popover';
import { formatDateTime } from '@/ui/library/format';
import { clockTime } from './format';
import { useCountdownNow } from './useTick';
import '@/styles/auctions.css';

export function Countdown({
  endsAt,
  asOf = null,
  size = 'sm',
  className,
}: {
  /** The effective end time (ms), or null when no device read one. */
  endsAt: number | null;
  /** When the end time was read (ms). */
  asOf?: number | null;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const now = useCountdownNow(endsAt);
  const level = urgency(endsAt, now);
  const open = level !== 'ended' && level !== 'unknown';
  const stale = open && isStale(asOf, now);
  const text = countdown(endsAt, now);
  const label = !open
    ? text
    : stale
      ? t('urgency.leftAsOf', { time: text, when: clockTime(asOf as number, now) })
      : t('urgency.left', { time: text });
  const chip = (
    <span
      role="timer"
      aria-label={label}
      data-urgency={level}
      data-stale={stale || undefined}
      data-countdown=""
      className={cn('countdown', size === 'md' && 'countdown-md', className)}
    >
      <span className="countdown-dot" aria-hidden />
      <span aria-hidden>
        {stale && <span className="countdown-approx">~</span>}
        {text}
      </span>
    </span>
  );
  if (endsAt === null) return chip;
  return (
    <Tip
      label={
        <span className="block">
          <span className="block">
            {t(level === 'ended' ? 'listing.ended' : 'listing.ends', {
              when: formatDateTime(endsAt),
            })}
          </span>
          {asOf !== null && (
            <span className={cn('block', !stale && 'opacity-70')}>
              {t('urgency.asOf', { when: clockTime(asOf, now) })}
            </span>
          )}
        </span>
      }
    >
      {chip}
    </Tip>
  );
}

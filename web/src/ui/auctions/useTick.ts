// Per-row clocks for countdowns (R-36, 07 §7): each countdown re-renders on its own, every 30 s,
// each second in its last ten minutes; a row re-renders only when its level changes. A list never
// re-renders for a tick.
import { useEffect, useState } from 'react';
import { nextTickMs, untilNextLevelMs, urgency, type Urgency } from '@/core/urgency';

/** Longest single wait, so a sleeping laptop catches up soon after it wakes. */
const MAX_WAIT_MS = 60_000;

function useClock(next: (now: number) => number | null, deps: unknown[]): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const at = Date.now();
      setNow(at);
      const wait = next(at);
      if (wait !== null) timer = setTimeout(arm, Math.min(wait, MAX_WAIT_MS));
    };
    arm();
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      arm();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, deps);
  return now;
}

/** The time for a countdown to `endsAt`, renewed on its tick. */
export function useCountdownNow(endsAt: number | null): number {
  return useClock((now) => nextTickMs(endsAt, now), [endsAt]);
}

/** A lot's urgency level, renewed only when it changes. */
export function useUrgency(endsAt: number | null): Urgency {
  const now = useClock((at) => untilNextLevelMs(endsAt, at), [endsAt]);
  return urgency(endsAt, now);
}

/** The time, renewed when the soonest of these end times changes level. */
export function useLevelsNow(endsAts: readonly (number | null)[]): number {
  const key = endsAts.join(',');
  return useClock(
    (now) => {
      let soonest: number | null = null;
      for (const at of endsAts) {
        const wait = untilNextLevelMs(at, now);
        if (wait !== null && (soonest === null || wait < soonest)) soonest = wait;
      }
      return soonest;
    },
    [key],
  );
}

// The sidebar's ending-soon badge (R-37, contract C14): how many open saved lots end within 24 hours,
// and the most urgent level among them (its color). Renewed when the lots change and when the
// soonest of them changes level; never each second.
import { mostUrgent, urgency, type Urgency } from '@/core/urgency';
import { useApp } from '@/ui/app/context';
import { endingSoon, savedLots } from './lots';
import { useLevelsNow } from './useTick';

export function useEndingSoon(): { count: number; level: Urgency } {
  const { library } = useApp();
  const lots = savedLots(library.index.items, library, Date.now()).filter((l) => !l.over);
  const now = useLevelsNow(lots.map((l) => l.endsAt));
  const soon = endingSoon(lots, now);
  return {
    count: soon.length,
    level: mostUrgent(soon.map((l) => urgency(l.endsAt, now))),
  };
}

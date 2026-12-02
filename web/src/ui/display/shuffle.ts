// The Random sort's seed (R-04): the same seed deals the same order, a new one each day, and
// "Shuffle again" deals another. Shared by the Display panel and the view that orders its items.
import { useSyncExternalStore } from 'react';

let seed = Math.floor(Date.now() / 86_400_000);
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function shuffleAgain(): void {
  seed += 1;
  for (const l of listeners) l();
}

export function useShuffleSeed(): number {
  return useSyncExternalStore(
    subscribe,
    () => seed,
    () => seed,
  );
}

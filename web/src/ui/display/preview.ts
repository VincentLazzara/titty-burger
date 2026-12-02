// A card size on its way to the stored settings (R-16): while the user pinches, presses + or −,
// or drags the Size slider, the grid follows at once and the settings take the size when the
// gesture rests, so one gesture is one synced write. Kept per view.
import { useSyncExternalStore } from 'react';

const sizes = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function previewSize(viewKey: string, size: number | undefined): void {
  if (size === undefined) sizes.delete(viewKey);
  else sizes.set(viewKey, size);
  for (const l of listeners) l();
}

export function usePreviewSize(viewKey: string): number | undefined {
  return useSyncExternalStore(
    subscribe,
    () => sizes.get(viewKey),
    () => undefined,
  );
}

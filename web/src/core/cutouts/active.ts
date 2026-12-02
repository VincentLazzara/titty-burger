// The cut-out queues running in this tab, per account (phase-6 review #6). Sign Out stops the
// account's queue first, while its session still holds: the claim in hand goes back to the server
// and the worker is ended, so no job finishing meanwhile writes a mask back into the cache Sign
// Out deletes. data/cutouts.ts runCutouts tracks the queue it starts.

/** What Sign Out needs of a queue (CutoutQueue). */
export interface StoppableCutouts {
  stop(): void;
  /** The claims handed back have landed. */
  settled(): Promise<void>;
}

/** How long Sign Out waits for a claim to go back (offline it never answers). */
export const STOP_WAIT_MS = 3_000;

const active = new Map<string, Set<StoppableCutouts>>();

/** Tracks a running queue of an account; returns the function that stops tracking it. */
export function trackCutouts(userId: string, queue: StoppableCutouts): () => void {
  let set = active.get(userId);
  if (!set) active.set(userId, (set = new Set()));
  set.add(queue);
  return () => {
    const s = active.get(userId);
    s?.delete(queue);
    if (s && !s.size) active.delete(userId);
  };
}

/**
 * Stops the account's queues in this tab (each ends its worker) and waits, at most `waitMs`, for
 * the claims they handed back to land.
 */
export async function stopCutouts(userId: string, waitMs = STOP_WAIT_MS): Promise<void> {
  const queues = [...(active.get(userId) ?? [])];
  active.delete(userId);
  if (!queues.length) return;
  for (const q of queues) q.stop();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(queues.map((q) => q.settled().catch(() => undefined))),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs))),
  ]);
  clearTimeout(timer);
}

// The preview queue in a signed-in tab (WP-10.12, ADR-0013 §2): core/previews.ts with this
// browser's network, the session's token and the account's link-preview endpoint. SignedIn
// starts it in the tab that holds the library lock and stops it when that tab lets the lock go;
// it looks for work when items arrive (a save from another device), when the browser comes back
// online, and every few minutes. The overlay reads an item's lookup state and asks for "Refresh
// preview" here.
import type { Account } from '@saver/extension/sync/engine';
import { liveQuery } from 'dexie';
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { FACTS_RECHECK_BEFORE, PreviewQueue, type PreviewState } from '@/core/previews';

/** Rows arriving in a burst (a first pull) start one pass, not hundreds. */
const KICK_DELAY_MS = 1_500;
/** A slow look for work the item count does not show (a check cleared on another device). */
const SWEEP_MS = 3 * 60_000;

export function browserPreviewQueue(account: Account): PreviewQueue {
  return new PreviewQueue({
    account,
    endpoint: `${account.env.supabaseUrl}/functions/v1/link-preview`,
    anonKey: account.env.anonKey,
    fetch: (input, init) => fetch(input, init),
    token: async (refresh) =>
      (await account.sessionState()) === 'valid'
        ? account.tokens.accessToken(account.userId, refresh ? { refresh } : {})
        : null,
    online: () => navigator.onLine,
    now: () => Date.now(),
    factsBefore: FACTS_RECHECK_BEFORE,
  });
}

/** Starts the queue and its triggers; returns the function that stops both. */
export function runPreviews(
  queue: PreviewQueue,
  account: Account,
  target: EventTarget = window,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => queue.kick(), KICK_DELAY_MS);
  };
  const online = () => queue.kick();
  target.addEventListener('online', online);
  let count = -1;
  const items = liveQuery(() =>
    account.store.db.rows.where('entity').equals('items').count(),
  ).subscribe({
    next: (n) => {
      if (n !== count) soon();
      count = n;
    },
    error: () => undefined,
  });
  const sweep = setInterval(() => queue.kick(), SWEEP_MS);
  queue.start();
  return () => {
    clearTimeout(timer);
    clearInterval(sweep);
    target.removeEventListener('online', online);
    items.unsubscribe();
    queue.stop();
  };
}

export const PreviewsContext = createContext<PreviewQueue | null>(null);

export function usePreviews(): PreviewQueue | null {
  return useContext(PreviewsContext);
}

/** The item's lookup in this tab: running, done or failed; undefined when none ran. */
export function usePreviewState(itemId: string): PreviewState | undefined {
  const queue = usePreviews();
  const subscribe = useCallback(
    (onChange: () => void) => queue?.subscribe(onChange) ?? (() => undefined),
    [queue],
  );
  return useSyncExternalStore(subscribe, () => queue?.state(itemId));
}

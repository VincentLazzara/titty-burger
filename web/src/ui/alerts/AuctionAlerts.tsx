// Ending-soon alerts in the tab that holds the library lock (WP-10.26, R-38 to R-40, contract C14).
// Mounted in SignedIn by WP-10.28, which renders only in the lock-holding tab; a Web Lock of its own
// makes sure that even two mounted copies never both schedule. Every 15 seconds (and when the tab
// comes back into view) it looks for due alerts among the open saved lots (schedule.ts) and shows
// them: a toast with Open or Show in a visible tab, a system notification in a hidden one when the
// user allowed them and Web Push is off here. The web never writes reminders rows.
import { useEffect, useRef } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { useEntityRows } from '@/ui/auctions/data';
import { savedLots } from '@/ui/auctions/lots';
import { OPEN_MESSAGE } from '@/sw/push';
import { useAlertPrefs, type AlertPrefs } from './prefs';
import {
  noticeText,
  pruneAlerts,
  runAlerts,
  startAlerts,
  type AlertLot,
  type LockManagerLike,
  type Notice,
} from './schedule';

const TOAST_MS = 12_000;

function systemNotification(n: Notice, now: number): void {
  const x = noticeText(n, now);
  try {
    const note = new Notification(x.title, { body: x.body, tag: x.tag });
    note.onclick = () => {
      window.focus();
      location.hash = x.url;
      note.close();
    };
  } catch {
    // A browser that allows notifications only from a service worker: the alert waits for the tab.
  }
}

function notificationsAllowed(prefs: AlertPrefs | null): boolean {
  return (
    Boolean(prefs?.notify) &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  );
}

export function AuctionAlerts(): null {
  const { library, local, notify, account } = useApp();
  const entries = useEntityRows('plan_entries');
  const prefs = useAlertPrefs(local);
  const latest = useRef({ library, entries, prefs, notify });
  latest.current = { library, entries, prefs, notify };
  /** A look now, once this tab schedules (the settings or the library just arrived). */
  const kick = useRef<() => void>(() => undefined);

  useEffect(() => {
    void pruneAlerts(local, Date.now()).catch(() => undefined);
    let busy = false;
    let held = false;
    const tick = async () => {
      held = true;
      const { library, entries, prefs, notify } = latest.current;
      // Nothing before the library and this browser's settings are read (the scope may narrow).
      if (busy || !library.ready || !prefs) return;
      busy = true;
      try {
        const now = Date.now();
        const ranked = new Set(
          entries
            .filter((e) => e.deleted_at == null && e.tier != null && e.item_id != null)
            .map((e) => e.item_id as string),
        );
        const lots: AlertLot[] = savedLots(library.index.items, library, now).flatMap((l) =>
          l.over || l.endsAt === null
            ? []
            : [
                {
                  id: l.item.id,
                  title: (l.item.title as string) || t('card.untitled'),
                  endsAt: l.endsAt,
                  asOf: l.asOf,
                  ranked: ranked.has(l.item.id),
                },
              ],
        );
        await runAlerts({
          lots,
          now,
          db: local,
          scope: prefs.scope,
          channels: {
            visible: () => document.visibilityState === 'visible',
            pushOn: () => prefs.notify && prefs.push,
            systemAllowed: () => notificationsAllowed(prefs),
            toast: (n) => {
              const x = noticeText(n, now);
              notify(x.message, {
                key: x.tag,
                durationMs: TOAST_MS,
                action: {
                  label: x.one ? t('alerts.open') : t('alerts.show'),
                  run: () => {
                    location.hash = x.url;
                  },
                },
              });
            },
            system: (n) => systemNotification(n, now),
          },
        });
      } finally {
        busy = false;
      }
    };
    kick.current = () => held && void tick();
    const locks =
      typeof navigator !== 'undefined' && 'locks' in navigator
        ? (navigator.locks as unknown as LockManagerLike)
        : null;
    return startAlerts({
      locks,
      name: `saver-auction-alerts-${account.userId}`,
      tick,
      wake: (run) => {
        const on = () => document.visibilityState === 'visible' && run();
        document.addEventListener('visibilitychange', on);
        return () => document.removeEventListener('visibilitychange', on);
      },
    });
  }, [local, account]);

  // A click on a push notification for a window the worker could not navigate (sw/push.ts).
  useEffect(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!sw) return;
    const on = (e: MessageEvent) => {
      const data = e.data as { type?: unknown; url?: unknown } | null;
      if (data?.type !== OPEN_MESSAGE || typeof data.url !== 'string') return;
      const url = new URL(data.url, location.href);
      if (url.origin === location.origin) location.hash = url.hash;
    };
    sw.addEventListener('message', on);
    return () => sw.removeEventListener('message', on);
  }, []);

  const ready = library.ready && prefs !== null;
  useEffect(() => {
    if (ready) kick.current();
  }, [ready]);

  return null;
}

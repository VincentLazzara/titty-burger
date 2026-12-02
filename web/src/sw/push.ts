// The service worker's push and notification-click handlers (WP-10.26, R-40, R-53, contract C14).
// sw.ts (WP-10.28) imports this module; in a service worker it registers the two listeners.
// A push always shows a notification, tagged per lot (`lot:<id>`, or `lots:<seconds>` for several),
// so a later alert for the same lot replaces the earlier one and Chrome never shows its generic
// "updated in the background". An `as_of` (sent when the end time was read over an hour ago) adds
// "as of 4:05 PM" in this browser's time zone. A click focuses an open library window and takes it to the lot
// (`#/auctions?item=<id>`), or opens the library there. It never opens another site.
import { t } from '@/messages/t';
import { clockTime } from '@/ui/auctions/format';

/** The message a window gets when the worker cannot navigate it (AuctionAlerts listens). */
export const OPEN_MESSAGE = 'saver:open';

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** The body, with "as of 4:05 PM" in this browser's time zone when the server says the end time is old. */
function bodyOf(body: string, asOf: unknown): string {
  const at = typeof asOf === 'string' ? Date.parse(asOf) : NaN;
  if (!Number.isFinite(at)) return body;
  return t('alerts.withAsOf', { text: body, when: clockTime(at, Date.now()) });
}

interface WindowClientLike {
  url: string;
  focused?: boolean;
  focus(): Promise<unknown>;
  navigate?: (url: string) => Promise<unknown>;
  postMessage(message: unknown): void;
}

/** The parts of ServiceWorkerGlobalScope these handlers use. */
export interface SwScope {
  location: { origin: string };
  registration: {
    showNotification(title: string, options?: NotificationOptions): Promise<void>;
  };
  clients: {
    matchAll(options: {
      type: 'window';
      includeUncontrolled: boolean;
    }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

function payload(data: { json(): unknown } | null | undefined): PushPayload {
  let raw: Record<string, unknown> = {};
  try {
    const v = data?.json();
    if (v && typeof v === 'object') raw = v as Record<string, unknown>;
  } catch {
    // An unreadable push still shows a notification.
  }
  return {
    title: str(raw.title, 200) || t('alerts.push.fallback'),
    body: bodyOf(str(raw.body, 500), raw.as_of),
    url: str(raw.url, 500) || '/#/auctions',
    tag: str(raw.tag, 120) || 'lots',
  };
}

export function onPush(sw: SwScope, data: { json(): unknown } | null | undefined): Promise<void> {
  const p = payload(data);
  return sw.registration.showNotification(p.title, {
    body: p.body,
    tag: p.tag,
    data: { url: p.url },
  });
}

/** The library URL a click opens: same origin only, else Auctions. */
function target(sw: SwScope, url: unknown): string {
  const fallback = new URL('/#/auctions', sw.location.origin).href;
  try {
    const u = new URL(typeof url === 'string' ? url : '/#/auctions', sw.location.origin);
    return u.origin === sw.location.origin ? u.href : fallback;
  } catch {
    return fallback;
  }
}

export async function onNotificationClick(sw: SwScope, notification: Notification): Promise<void> {
  notification.close();
  const url = target(sw, (notification.data as { url?: unknown } | null)?.url);
  const windows = (await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(
    (w) => {
      try {
        return new URL(w.url).origin === sw.location.origin;
      } catch {
        return false;
      }
    },
  );
  const win = windows.find((w) => w.focused) ?? windows[0];
  if (!win) {
    await sw.clients.openWindow(url);
    return;
  }
  await win.focus();
  if (win.url === url) return;
  try {
    if (!win.navigate) throw new Error('no navigate');
    await win.navigate(url);
  } catch {
    // Not controlled by this worker: the page goes there itself.
    win.postMessage({ type: OPEN_MESSAGE, url });
  }
}

interface ExtendableEventLike {
  waitUntil(p: Promise<unknown>): void;
}

const SW = (globalThis as { ServiceWorkerGlobalScope?: abstract new () => unknown })
  .ServiceWorkerGlobalScope;
if (SW && globalThis instanceof SW) {
  const sw = globalThis as unknown as SwScope & {
    addEventListener(type: string, listener: (event: never) => void): void;
  };
  sw.addEventListener('push', (event: ExtendableEventLike & { data: { json(): unknown } | null }) =>
    event.waitUntil(onPush(sw, event.data)),
  );
  sw.addEventListener(
    'notificationclick',
    (event: ExtendableEventLike & { notification: Notification }) =>
      event.waitUntil(onNotificationClick(sw, event.notification)),
  );
}

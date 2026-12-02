// Ending-soon alerts in the browser (WP-10.26, R-38 to R-40). A lot alerts 24 hours, 1 hour and
// 10 minutes before its effective end time, once per (lot, threshold, end time): this browser
// remembers what it showed in its local database (`alerts`, Dexie version 2), so a reload shows
// nothing twice, and a changed end time is a new alert time (DEC-07). A window missed by more than
// 15 minutes is skipped, never shown late; when several thresholds of a lot are due at once only
// the smallest is shown and the others are remembered. Lots due at one threshold in one run
// coalesce: "3 lots end within 1 hour".
//
// Channels (R-40): a visible tab shows a toast. A hidden tab shows a system notification when the
// user allowed them and Web Push is off in this browser; with Web Push on, the server sends the
// system notification, so this tab shows none (one browser never shows two for one alert). A
// hidden tab with neither keeps the alert for when it is visible again, within its window.
import type { WebLocalDB } from '@/prefs/db';
import { isStale, URGENCY_MS } from '@/core/urgency';
import { t } from '@/messages/t';
import { clockTime } from '@/ui/auctions/format';

/** The thresholds, largest first, and the urgency level each one starts. */
export const ALERT_THRESHOLDS = [
  { ms: URGENCY_MS.day, level: 'day' },
  { ms: URGENCY_MS.hour, level: 'hour' },
  { ms: URGENCY_MS.now, level: 'now' },
] as const;

/** A window opened longer ago than this is skipped. */
export const ALERT_LATE_MS = 15 * 60_000;
/** Shown alerts are forgotten after this. */
export const ALERT_KEEP_MS = 7 * 24 * 3600_000;
/** How often the lock-holding tab looks for due alerts. */
export const ALERT_EVERY_MS = 15_000;

export type AlertScope = 'all' | 'priority';

/** An open saved lot, as the alerts read it. */
export interface AlertLot {
  id: string;
  title: string;
  /** The effective end time (ms). */
  endsAt: number;
  /** When the end time was read (ms). */
  asOf: number | null;
  /** On the priority list (has a tier). */
  ranked: boolean;
}

export interface DueAlert {
  lot: AlertLot;
  /** The threshold shown (ms before the end). */
  threshold: number;
  /** Every key this run remembers for the lot: the shown threshold and any other due one. */
  keys: string[];
}

export interface Notice {
  threshold: number;
  lots: AlertLot[];
  keys: string[];
}

export function alertKey(itemId: string, threshold: number, endsAt: number): string {
  return `${itemId}:${threshold}:${endsAt}`;
}

export function dueAlerts(
  lots: readonly AlertLot[],
  now: number,
  fired: (key: string) => boolean,
  { lateMs = ALERT_LATE_MS }: { lateMs?: number } = {},
): DueAlert[] {
  const out: DueAlert[] = [];
  for (const lot of lots) {
    if (!(lot.endsAt > now)) continue;
    const due = ALERT_THRESHOLDS.filter(
      ({ ms }) =>
        lot.endsAt - ms <= now &&
        now - (lot.endsAt - ms) < lateMs &&
        !fired(alertKey(lot.id, ms, lot.endsAt)),
    );
    if (!due.length) continue;
    out.push({
      lot,
      threshold: Math.min(...due.map((d) => d.ms)),
      keys: due.map((d) => alertKey(lot.id, d.ms, lot.endsAt)),
    });
  }
  return out;
}

/** One notice per threshold, smallest first; its lots by end time. */
export function coalesce(due: readonly DueAlert[]): Notice[] {
  const by = new Map<number, DueAlert[]>();
  for (const d of due) by.set(d.threshold, [...(by.get(d.threshold) ?? []), d]);
  return [...by]
    .sort((a, b) => a[0] - b[0])
    .map(([threshold, list]) => {
      const sorted = [...list].sort((a, b) => a.lot.endsAt - b.lot.endsAt);
      return {
        threshold,
        lots: sorted.map((d) => d.lot),
        keys: sorted.flatMap((d) => d.keys),
      };
    });
}

const levelOf = (threshold: number) =>
  ALERT_THRESHOLDS.find((x) => x.ms === threshold)?.level ?? 'now';

/** The words of a notice: one toast line, and a system notification's title, body, tag and URL. */
export function noticeText(
  n: Notice,
  now: number,
): { message: string; title: string; body: string; tag: string; url: string; one: boolean } {
  const level = levelOf(n.threshold);
  const seconds = Math.round(n.threshold / 1000);
  if (n.lots.length === 1) {
    const lot = n.lots[0];
    const asOf = isStale(lot.asOf, now) ? clockTime(lot.asOf as number, now) : null;
    const message = t(`alerts.one.${level}`, { title: lot.title });
    const body = t(`alerts.body.${level}`);
    return {
      one: true,
      message: asOf ? t('alerts.withAsOf', { text: message, when: asOf }) : message,
      title: lot.title,
      body: asOf ? t('alerts.withAsOf', { text: body, when: asOf }) : body,
      tag: `lot:${lot.id}`,
      url: `#/auctions?item=${encodeURIComponent(lot.id)}`,
    };
  }
  const message = t(`alerts.many.${level}`, { count: n.lots.length });
  const titles = n.lots.slice(0, 3).map((l) => l.title);
  const more = n.lots.length - titles.length;
  return {
    one: false,
    message,
    title: message,
    body: more
      ? t('alerts.listMore', { titles: titles.join(', '), more })
      : t('alerts.list', { titles: titles.join(', ') }),
    tag: `lots:${seconds}`,
    url: '#/auctions',
  };
}

export interface Channels {
  /** The tab is visible. */
  visible(): boolean;
  /** Web Push is on in this browser: the server sends the system notifications. */
  pushOn(): boolean;
  /** The user turned alerts on and the browser allows notifications. */
  systemAllowed(): boolean;
  toast(notice: Notice): void;
  system(notice: Notice): void;
}

/** One look for due alerts; returns the notices it showed or left to Web Push. */
export async function runAlerts({
  lots,
  now,
  db,
  channels,
  scope = 'all',
}: {
  lots: readonly AlertLot[];
  now: number;
  db: WebLocalDB;
  channels: Channels;
  scope?: AlertScope;
}): Promise<Notice[]> {
  const candidates = (scope === 'priority' ? lots.filter((l) => l.ranked) : lots).filter(
    (l) => l.endsAt > now && l.endsAt - now <= URGENCY_MS.day,
  );
  if (!candidates.length) return [];
  const keys = candidates.flatMap((l) =>
    ALERT_THRESHOLDS.map(({ ms }) => alertKey(l.id, ms, l.endsAt)),
  );
  const fired = new Set((await db.alerts.bulkGet(keys)).flatMap((r) => (r ? [r.key] : [])));
  const due = dueAlerts(candidates, now, (k) => fired.has(k));
  if (!due.length) return [];
  const visible = channels.visible();
  const push = channels.pushOn();
  // Nowhere to show it now: keep it for when the tab is visible again, within its window.
  if (!visible && !push && !channels.systemAllowed()) return [];
  await db.alerts.bulkPut(
    due.flatMap((d) => d.keys.map((key) => ({ key, itemId: d.lot.id, firedAt: now }))),
  );
  const notices = coalesce(due);
  for (const n of notices) {
    if (visible) channels.toast(n);
    else if (!push) channels.system(n);
  }
  return notices;
}

export async function pruneAlerts(db: WebLocalDB, now: number): Promise<void> {
  await db.alerts
    .where('firedAt')
    .below(now - ALERT_KEEP_MS)
    .delete();
}

/** The Web Locks a tab schedules under (navigator.locks), or a stand-in in tests. */
export interface LockManagerLike {
  request(name: string, options: { signal?: AbortSignal }, cb: () => Promise<void>): Promise<void>;
}

/**
 * Runs `tick` now and every `everyMs` while this tab holds the lock `name`; another tab waits and
 * takes over when this one stops. `wake` subscribes to moments worth an extra look (the tab came
 * back into view). Returns stop.
 */
export function startAlerts({
  locks,
  name,
  tick,
  everyMs = ALERT_EVERY_MS,
  wake,
}: {
  locks: LockManagerLike | null | undefined;
  name: string;
  tick: () => Promise<void>;
  everyMs?: number;
  wake?: (run: () => void) => () => void;
}): () => void {
  const abort = new AbortController();
  let stopped = false;
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unwake: (() => void) | undefined;
  const once = () => void tick().catch(() => undefined);
  const run = () => {
    once();
    timer = setInterval(once, everyMs);
    unwake = wake?.(once);
  };
  if (!locks) run();
  else
    locks
      .request(
        name,
        { signal: abort.signal },
        () =>
          new Promise<void>((resolve) => {
            if (stopped) return resolve();
            release = resolve;
            run();
          }),
      )
      .catch(() => undefined);
  return () => {
    stopped = true;
    abort.abort();
    clearInterval(timer);
    unwake?.();
    release?.();
  };
}

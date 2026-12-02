// vitest:auction_alerts (WP-10.26, R-38 to R-41): ending-soon alerts in the browser. Each threshold
// (24 h, 1 h, 10 min before the effective end) fires once per (lot, threshold, end time), across
// reloads (the browser's local database remembers it); a changed end time fires again; a window
// missed by more than 15 minutes is skipped; alerts due together at one threshold coalesce; only the
// tab that holds the lock schedules; a browser with Web Push on never shows a local system
// notification; the Priority scope; stale end times say "as of".
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebLocalDB } from '@/prefs/db';
import {
  ALERT_KEEP_MS,
  alertKey,
  coalesce,
  dueAlerts,
  noticeText,
  pruneAlerts,
  runAlerts,
  startAlerts,
  type AlertLot,
  type Channels,
  type Notice,
} from './schedule';

const NOW = new Date(2026, 10, 8, 16, 0, 0).getTime();
const S = 1000;
const M = 60 * S;
const H = 60 * M;

let db: WebLocalDB;
beforeEach(() => {
  db = new WebLocalDB('alerts-test', { indexedDB: new IDBFactory(), IDBKeyRange });
});
afterEach(() => db.close());

const lot = (id: string, endsAt: number, extra: Partial<AlertLot> = {}): AlertLot => ({
  id,
  title: `Lot ${id}`,
  endsAt,
  asOf: NOW - 5 * M,
  ranked: false,
  ...extra,
});

function channels(over: Partial<Channels> = {}) {
  const shown: { how: 'toast' | 'system'; notice: Notice }[] = [];
  const c: Channels = {
    visible: () => true,
    pushOn: () => false,
    systemAllowed: () => false,
    toast: (notice) => shown.push({ how: 'toast', notice }),
    system: (notice) => shown.push({ how: 'system', notice }),
    ...over,
  };
  return { c, shown };
}

const text = (n: Notice, now = NOW) => noticeText(n, now).message;

describe('what is due', () => {
  it('is due inside a threshold window and not after the end', () => {
    expect(dueAlerts([lot('a', NOW + 9 * M)], NOW, () => false)).toEqual([
      { lot: lot('a', NOW + 9 * M), threshold: 10 * M, keys: [alertKey('a', 10 * M, NOW + 9 * M)] },
    ]);
    expect(dueAlerts([lot('a', NOW + 11 * M)], NOW, () => false)).toEqual([]);
    expect(dueAlerts([lot('a', NOW - 1)], NOW, () => false)).toEqual([]);
  });

  it('includes the threshold itself', () => {
    expect(dueAlerts([lot('a', NOW + H)], NOW, () => false)[0]?.threshold).toBe(H);
    expect(dueAlerts([lot('a', NOW + 24 * H)], NOW, () => false)[0]?.threshold).toBe(24 * H);
  });

  it('skips a window missed by more than 15 minutes', () => {
    // 40 minutes left: the 1 h window opened 20 minutes ago.
    expect(dueAlerts([lot('a', NOW + 40 * M)], NOW, () => false)).toEqual([]);
    // 46 minutes left: it opened 14 minutes ago.
    expect(dueAlerts([lot('a', NOW + 46 * M)], NOW, () => false)[0]?.threshold).toBe(H);
  });

  it('sends only the smallest of several due thresholds and records the others', () => {
    // A late window wide enough for two thresholds to be due together.
    const due = dueAlerts([lot('a', NOW + 9 * M)], NOW, () => false, { lateMs: 2 * H });
    expect(due).toHaveLength(1);
    expect(due[0].threshold).toBe(10 * M);
    expect(due[0].keys.sort()).toEqual(
      [alertKey('a', 10 * M, NOW + 9 * M), alertKey('a', H, NOW + 9 * M)].sort(),
    );
  });

  it('coalesces lots due at one threshold', () => {
    const due = dueAlerts(
      [lot('a', NOW + 50 * M), lot('b', NOW + 55 * M), lot('c', NOW + 8 * M)],
      NOW,
      () => false,
    );
    const notices = coalesce(due);
    expect(notices.map((n) => [n.threshold, n.lots.map((l) => l.id)])).toEqual([
      [10 * M, ['c']],
      [H, ['a', 'b']],
    ]);
    expect(text(notices[1])).toBe('2 lots end within 1 hour');
    expect(text(notices[0])).toBe('Lot c ends within 10 minutes');
  });

  it('says "as of" when the end time was read more than an hour ago', () => {
    const [n] = coalesce(
      dueAlerts([lot('a', NOW + 9 * M, { asOf: NOW - 2 * H })], NOW, () => false),
    );
    expect(text(n)).toMatch(/^Lot a ends within 10 minutes, as of /);
  });
});

describe('running the alerts', () => {
  it('fires each threshold once, also after a reload', async () => {
    const lots = [lot('a', NOW + 9 * M)];
    const first = channels();
    await runAlerts({ lots, now: NOW, db, channels: first.c });
    await runAlerts({ lots, now: NOW + 15 * S, db, channels: first.c });
    expect(first.shown.map((s) => s.how)).toEqual(['toast']);
    // A reload: a new database object on the same storage.
    db.close();
    await db.open();
    const again = channels();
    await runAlerts({ lots, now: NOW + 30 * S, db, channels: again.c });
    expect(again.shown).toEqual([]);
  });

  it('fires again when the end time changes', async () => {
    const { c, shown } = channels();
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW, db, channels: c });
    // The house extended the lot; a device read the new end.
    await runAlerts({ lots: [lot('a', NOW + 8 * M + 30 * S)], now: NOW + 30 * S, db, channels: c });
    expect(shown).toHaveLength(2);
  });

  it('shows a system notification in a hidden tab when allowed and push is off', async () => {
    const { c, shown } = channels({ visible: () => false, systemAllowed: () => true });
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW, db, channels: c });
    expect(shown.map((s) => s.how)).toEqual(['system']);
  });

  it('never shows a local system notification while push is on in this browser', async () => {
    const hidden = channels({
      visible: () => false,
      systemAllowed: () => true,
      pushOn: () => true,
    });
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW, db, channels: hidden.c });
    expect(hidden.shown).toEqual([]);
    // The server sent it: it is not shown again when the tab comes back.
    const back = channels({ pushOn: () => true });
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW + 15 * S, db, channels: back.c });
    expect(back.shown).toEqual([]);
    // A visible tab shows its toast, never a system notification.
    const visible = channels({ pushOn: () => true, systemAllowed: () => true });
    await runAlerts({ lots: [lot('b', NOW + 9 * M)], now: NOW, db, channels: visible.c });
    expect(visible.shown.map((s) => s.how)).toEqual(['toast']);
  });

  it('keeps an alert for the tab when it cannot show it now, until its window passes', async () => {
    const hidden = channels({ visible: () => false });
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW, db, channels: hidden.c });
    expect(hidden.shown).toEqual([]);
    const back = channels();
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW + M, db, channels: back.c });
    expect(back.shown.map((s) => s.how)).toEqual(['toast']);
  });

  it('alerts only for ranked lots in the Priority scope', async () => {
    const { c, shown } = channels();
    await runAlerts({
      lots: [lot('a', NOW + 9 * M), lot('b', NOW + 8 * M, { ranked: true })],
      now: NOW,
      db,
      channels: c,
      scope: 'priority',
    });
    expect(shown.flatMap((s) => s.notice.lots.map((l) => l.id))).toEqual(['b']);
  });

  it('forgets fired alerts after seven days', async () => {
    const { c } = channels();
    await runAlerts({ lots: [lot('a', NOW + 9 * M)], now: NOW, db, channels: c });
    await pruneAlerts(db, NOW + ALERT_KEEP_MS - 1);
    expect(await db.alerts.count()).toBe(1);
    await pruneAlerts(db, NOW + ALERT_KEEP_MS + 1);
    expect(await db.alerts.count()).toBe(0);
  });
});

describe('the lock', () => {
  /** Web Locks with one holder at a time, granted in request order. */
  function fakeLocks() {
    let held = false;
    const waiting: (() => void)[] = [];
    return {
      request(_name: string, opts: { signal?: AbortSignal }, cb: () => Promise<void>) {
        return new Promise<void>((resolve, reject) => {
          const run = () => {
            held = true;
            void cb().then(() => {
              held = false;
              resolve();
              waiting.shift()?.();
            });
          };
          opts.signal?.addEventListener('abort', () => {
            const i = waiting.indexOf(run);
            if (i >= 0) waiting.splice(i, 1);
            reject(new DOMException('aborted', 'AbortError'));
          });
          if (held) waiting.push(run);
          else run();
        });
      },
    };
  }

  it('schedules only in the tab that holds the lock, then in the next', async () => {
    vi.useFakeTimers();
    const locks = fakeLocks();
    const one = vi.fn(() => Promise.resolve());
    const two = vi.fn(() => Promise.resolve());
    const stopOne = startAlerts({ locks, name: 'saver-alerts-u', tick: one, everyMs: 15 * S });
    const stopTwo = startAlerts({ locks, name: 'saver-alerts-u', tick: two, everyMs: 15 * S });
    await vi.advanceTimersByTimeAsync(31 * S);
    expect(one.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(two).not.toHaveBeenCalled();
    stopOne();
    await vi.advanceTimersByTimeAsync(16 * S);
    expect(two).toHaveBeenCalled();
    stopTwo();
    vi.useRealTimers();
  });
});

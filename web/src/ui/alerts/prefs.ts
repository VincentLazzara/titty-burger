// This browser's alert settings (R-41, R-52: local to the browser, as they belong to its push
// subscription): whether the user turned on "Notify me when lots are ending", which lots alert
// (every open saved lot, or the Priority list's), and whether Web Push is on here. Kept in the
// local database's `prefs` table under `alerts`; Settings and the scheduler read the same value.
import { useEffect, useState } from 'react';
import type { WebLocalDB } from '@/prefs/db';
import type { AlertScope } from './schedule';

export interface AlertPrefs {
  notify: boolean;
  scope: AlertScope;
  /** This browser holds a push subscription the server knows. */
  push: boolean;
}

export const DEFAULT_ALERT_PREFS: AlertPrefs = { notify: false, scope: 'all', push: false };
const KEY = 'alerts';

function normalize(value: unknown): AlertPrefs {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<AlertPrefs>;
  return {
    notify: v.notify === true,
    scope: v.scope === 'priority' ? 'priority' : 'all',
    push: v.notify === true && v.push === true,
  };
}

const listeners = new WeakMap<WebLocalDB, Set<(p: AlertPrefs) => void>>();

export async function readAlertPrefs(db: WebLocalDB): Promise<AlertPrefs> {
  return normalize((await db.prefs.get(KEY))?.value);
}

export async function writeAlertPrefs(
  db: WebLocalDB,
  patch: Partial<AlertPrefs>,
): Promise<AlertPrefs> {
  const next = normalize({ ...(await readAlertPrefs(db)), ...patch });
  await db.prefs.put({ key: KEY, value: next });
  for (const fn of listeners.get(db) ?? []) fn(next);
  return next;
}

/** The alert settings, or null until they are read. */
export function useAlertPrefs(db: WebLocalDB): AlertPrefs | null {
  const [prefs, setPrefs] = useState<AlertPrefs | null>(null);
  useEffect(() => {
    let alive = true;
    const set = (p: AlertPrefs) => alive && setPrefs(p);
    const fns = listeners.get(db) ?? new Set();
    listeners.set(db, fns);
    fns.add(set);
    readAlertPrefs(db)
      .then(set)
      .catch(() => set(DEFAULT_ALERT_PREFS));
    return () => {
      alive = false;
      fns.delete(set);
    };
  }, [db]);
  return prefs;
}

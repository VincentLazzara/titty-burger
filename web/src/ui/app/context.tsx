// What every view of a signed-in tab uses: the account and its engine, the sync loop, the
// display cache, this browser's local database and preferences, and the organize actions.
import type { Account } from '@saver/extension/sync/engine';
import { createContext, useContext } from 'react';
import type { DisplayCache } from '@/blobs/cache';
import type { Calendar } from '@/core/calendar';
import type { Organizer } from '@/core/organize';
import type { Library } from '@/data/library';
import type { WebSession } from '@/data/session';
import type { SyncLoop } from '@/data/sync';
import type { WebLocalDB } from '@/prefs/db';
import type { DisplaySettings, Prefs } from '@/prefs/prefs';

/** A toast's options (C6). A `key` replaces the shown toast with the same key. */
export interface NotifyOptions {
  tone?: 'info' | 'error';
  action?: { label: string; run: () => void };
  durationMs?: number;
  key?: string;
}

export interface AppState {
  session: WebSession;
  account: Account;
  sync: SyncLoop;
  cache: DisplayCache;
  local: WebLocalDB;
  prefs: Prefs;
  setPrefs(update: (p: Prefs) => Prefs): void;
  /** Changes one view's Display settings (`default` for every view without its own; C8). */
  setDisplay(viewKey: string, patch: Partial<DisplaySettings>): void;
  /** Makes the view's Display settings the default and drops every view's own (C8). */
  useEverywhere(viewKey: string): void;
  organize: Organizer;
  calendar: Calendar;
  library: Library;
  online: boolean;
  /**
   * Reports an action's outcome in the toast line (C6). The tone may be given alone, as before
   * WP-10.28.
   */
  notify(message: string, opts?: NotifyOptions | 'info' | 'error'): void;
  signOut(): void;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const app = useContext(AppContext);
  if (!app) throw new Error('useApp outside a signed-in tab');
  return app;
}

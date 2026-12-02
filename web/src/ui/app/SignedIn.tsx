// A signed-in tab that holds the library lock: starts the sync loop, the preview queue
// (WP-10.12), the cut-out queue (WP-10.18) and the auction alerts (WP-10.26), opens this browser's
// local database, applies preferences (synced across browsers, WP-10.28) and renders the library.
import type { Account } from '@saver/extension/sync/engine';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DisplayCache } from '@/blobs/cache';
import { browserCalendar } from '@/core/calendar';
import { Organizer } from '@/core/organize';
import {
  browserCutoutQueue,
  CutoutsContext,
  DEFAULT_CUTOUT_SETTINGS,
  cutoutsRun,
  readCutoutSettings,
  runCutouts,
  writeCutoutSettings,
  type CutoutSettings,
  type CutoutsValue,
} from '@/data/cutouts';
import { useLibrary } from '@/data/library';
import { browserPreviewQueue, PreviewsContext, runPreviews } from '@/data/previews';
import { runNotePass } from '@/core/note_pass';
import type { WebSession } from '@/data/session';
import { SyncLoop } from '@/data/sync';
import { WebLocalDB } from '@/prefs/db';
import {
  DEFAULT_PREFS,
  displayEverywhere,
  withDisplay,
  type DisplaySettings,
  type Prefs,
} from '@/prefs/prefs';
import { PrefsSync, SyncedPrefs } from '@/prefs/synced';
import { applyTheme } from '@/prefs/theme';
import { AuctionAlerts } from '@/ui/alerts/AuctionAlerts';
import { EffectsEditorHost } from '@/ui/library/EffectsEditor';
import { LibraryScreen } from '@/ui/library/LibraryScreen';
import { useLibraryUndoKeys } from '@/ui/library/undo';
import { keepTyping } from '@/ui/page/editor/typing_rescue';
import { CutoutStatusLine } from '@/ui/settings/CutoutStatus';
import { t } from '@/messages/t';
import { AppContext, type AppState, type NotifyOptions } from './context';
import { Toasts, type Toast } from './toasts';

/** A toast as notify makes it (C5, C6): the action and duration WP-10.29's Toasts render. */
type ShownToast = Toast & {
  key?: string;
  action?: { label: string; run: () => void };
  durationMs?: number;
};

const TOAST_MS = { info: 4000, error: 8000, action: 8000 } as const;

/**
 * Whether the server has user_settings.web_prefs (0027). Only its own "no such column" answer
 * says no: offline or any other failure counts as yes, and the change waits in the outbox.
 */
async function serverHasWebPrefs(session: WebSession): Promise<boolean> {
  try {
    const { error } = await session.install.auth.client
      .from('user_settings')
      .select('web_prefs')
      .limit(0);
    return !(error && (error.code === '42703' || /web_prefs/.test(error.message ?? '')));
  } catch {
    return true;
  }
}

export function SignedIn({
  session,
  account,
  onSignOut,
}: {
  session: WebSession;
  account: Account;
  onSignOut(): void;
}) {
  const local = useMemo(() => new WebLocalDB(account.userId), [account]);
  const cache = useMemo(
    () => new DisplayCache(account.userId, account.blobs, local),
    [account, local],
  );
  const sync = useMemo(
    () =>
      new SyncLoop({
        account,
        client: session.install.auth.client,
        refreshIfDue: (m) => session.install.auth.refreshIfDue(m),
        online: () => navigator.onLine,
        now: () => Date.now(),
      }),
    [account, session],
  );
  const previews = useMemo(() => browserPreviewQueue(account), [account]);
  const organize = useMemo(() => new Organizer(account), [account]);
  const calendar = useMemo(() => browserCalendar(), []);
  const library = useLibrary(account);
  const [prefs, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);
  // Nothing may change preferences before the stored ones are read, or it would overwrite them.
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [toasts, setToasts] = useState<ShownToast[]>([]);
  const toastId = useRef(0);

  useEffect(() => {
    sync.start({ window, document });
    return () => {
      sync.stop();
      cache.close();
    };
  }, [sync, cache]);

  // Only this tab holds the lock while it is mounted: the queue stops with it.
  useEffect(() => runPreviews(previews, account), [previews, account]);
  // The note pass's tidied texts are written by this tab too (WP-10.47).
  useEffect(() => runNotePass(account), [account]);

  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);

  // Preferences (R-52): this browser's record with the synced keys of user_settings.web_prefs.
  const notifyRef = useRef<AppState['notify']>(() => undefined);
  const prefsSync = useMemo(
    () =>
      new PrefsSync(new SyncedPrefs(account, local), {
        onError: () => notifyRef.current(t('prefsSync.notSaved'), 'error'),
        serverHasColumn: () => serverHasWebPrefs(session),
      }),
    [account, local, session],
  );
  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    const off = prefsSync.subscribe((p) => alive && setPrefsState(p));
    void prefsSync
      .load()
      .catch(() => DEFAULT_PREFS)
      .then(() => {
        if (!alive) return;
        setPrefsState(prefsSync.prefs);
        setPrefsLoaded(true);
        stop = prefsSync.start();
      });
    const flush = () => void prefsSync.flush();
    window.addEventListener('pagehide', flush);
    return () => {
      alive = false;
      off();
      stop?.();
      window.removeEventListener('pagehide', flush);
    };
  }, [prefsSync]);

  useEffect(() => {
    applyTheme(prefs);
    cache.capBytes = prefs.cacheCapMb * 1_000_000;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme(prefs);
    media.addEventListener('change', on);
    return () => media.removeEventListener('change', on);
  }, [prefs, cache]);

  const setPrefs = useCallback(
    (update: (p: Prefs) => Prefs) => void prefsSync.update(update),
    [prefsSync],
  );

  const setDisplay = useCallback(
    (viewKey: string, patch: Partial<DisplaySettings>) =>
      setPrefs((p) => withDisplay(p, viewKey, patch)),
    [setPrefs],
  );
  const useEverywhere = useCallback(
    (viewKey: string) => setPrefs((p) => displayEverywhere(p, viewKey)),
    [setPrefs],
  );

  const notify = useCallback((message: string, opts?: NotifyOptions | 'info' | 'error') => {
    const o: NotifyOptions = typeof opts === 'string' ? { tone: opts } : (opts ?? {});
    const tone = o.tone ?? 'info';
    const id = ++toastId.current;
    const toast: ShownToast = { id, message, tone };
    if (o.key) toast.key = o.key;
    if (o.durationMs) toast.durationMs = o.durationMs;
    if (o.action) {
      const { label, run } = o.action;
      // The action runs once and closes its toast.
      toast.action = {
        label,
        run: () => {
          setToasts((list) => list.filter((x) => x.id !== id));
          run();
        },
      };
    }
    setToasts((list) => [...list.filter((x) => !o.key || x.key !== o.key).slice(-2), toast]);
    setTimeout(
      () => setToasts((list) => list.filter((x) => x.id !== id)),
      o.durationMs ?? (o.action ? TOAST_MS.action : TOAST_MS[tone]),
    );
  }, []);

  // Cut-outs (WP-10.18): nothing runs before this browser's setting is read (it may be off).
  const [cutoutSettings, setCutoutSettingsState] = useState<CutoutSettings>({
    ...DEFAULT_CUTOUT_SETTINGS,
    enabled: false,
  });
  const cutoutRef = useRef<CutoutSettings>({ ...DEFAULT_CUTOUT_SETTINGS, enabled: false });
  notifyRef.current = notify;
  // ⌘Z and ⇧⌘Z undo and redo the last library action, as its toast's Undo does (audit AU-4).
  // Its steps check the rows as they are now before they undo (another device may have moved on).
  useLibraryUndoKeys(account.store);
  // Typing not stored as the page goes (a reload, a closed tab) is kept, and taken back on the next
  // load where nothing newer was stored since (typing_rescue; round 2 review, 2026-11-29).
  useEffect(
    () => keepTyping({ account, local, organize, sync }).stop,
    [account, local, organize, sync],
  );
  const cutouts = useMemo(
    () =>
      browserCutoutQueue(account, {
        settings: () => cutoutRef.current,
        cached: (sha256) => cache.peek(sha256),
        synced: () => void sync.sync().catch(() => undefined),
      }),
    [account, sync, cache],
  );
  useEffect(() => runCutouts(cutouts, account), [cutouts, account]);
  useEffect(() => {
    let alive = true;
    void readCutoutSettings(local).then((s) => {
      if (!alive) return;
      cutoutRef.current = s;
      setCutoutSettingsState(s);
      cutouts.kick();
    });
    return () => {
      alive = false;
    };
  }, [local, cutouts]);
  const setCutoutSettings = useCallback(
    (update: (s: CutoutSettings) => CutoutSettings) => {
      const before = cutoutRef.current;
      const next = update(before);
      cutoutRef.current = next;
      setCutoutSettingsState(next);
      void writeCutoutSettings(local, next);
      // Turned off or on: the worker goes and starts afresh on the next job.
      if (cutoutsRun(before) !== cutoutsRun(next)) cutouts.reset();
      else cutouts.kick();
    },
    [local, cutouts],
  );
  const cutoutsValue = useMemo<CutoutsValue>(
    () => ({ queue: cutouts, settings: cutoutSettings, setSettings: setCutoutSettings }),
    [cutouts, cutoutSettings, setCutoutSettings],
  );

  const state: AppState = {
    session,
    account,
    sync,
    cache,
    local,
    prefs,
    setPrefs,
    setDisplay,
    useEverywhere,
    organize,
    calendar,
    library,
    online,
    notify,
    signOut: onSignOut,
  };

  return (
    <AppContext.Provider value={state}>
      <PreviewsContext.Provider value={previews}>
        <CutoutsContext.Provider value={cutoutsValue}>
          {prefsLoaded && <LibraryScreen />}
          <AuctionAlerts />
          <CutoutStatusLine />
          {/* The effects editor sheet (WP-10.64); the version strip opens it. */}
          <EffectsEditorHost />
        </CutoutsContext.Provider>
      </PreviewsContext.Provider>
      <Toasts toasts={toasts} />
    </AppContext.Provider>
  );
}

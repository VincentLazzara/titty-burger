// @vitest-environment jsdom
// vitest:auction_alerts, the setting (R-41, audit #53): "Notify me when lots are ending" asks for
// notification permission only when switched on, and says why; a denial says what did not happen
// and how to retry; a grant subscribes this browser to Web Push with the chosen scope when it can;
// off unsubscribes. The scope narrows alerts to the Priority list.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { WebLocalDB } from '@/prefs/db';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { AlertSettings } from './AlertSettings';
import { readAlertPrefs } from './prefs';

const push = vi.hoisted(() => ({
  supported: false,
  enablePush: vi.fn<(...args: unknown[]) => Promise<boolean>>(() => Promise.resolve(true)),
  disablePush: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
}));
vi.mock('./push', () => ({
  pushSupported: () => push.supported,
  enablePush: push.enablePush,
  disablePush: push.disablePush,
}));

let db: WebLocalDB;
let permission: NotificationPermission;
const requestPermission = vi.fn(() => Promise.resolve(permission));
const client = { rpc: vi.fn() };

beforeEach(() => {
  db = new WebLocalDB('settings-test', { indexedDB: new IDBFactory(), IDBKeyRange });
  permission = 'default';
  vi.stubGlobal('Notification', {
    get permission() {
      return permission;
    },
    requestPermission: () => {
      const p = requestPermission();
      return p.then((r) => (permission = r));
    },
  });
});
afterEach(() => {
  cleanup();
  db.close();
  vi.unstubAllGlobals();
  requestPermission.mockReset();
  push.enablePush.mockClear();
  push.disablePush.mockClear();
  push.supported = false;
});

function settings() {
  const app = {
    local: db,
    session: { install: { auth: { client } } },
    notify: vi.fn(),
  } as unknown as AppState;
  return render(
    <AppContext.Provider value={app}>
      <TipProvider>
        <AlertSettings />
      </TipProvider>
    </AppContext.Provider>,
  );
}

const theSwitch = (view: ReturnType<typeof settings>) =>
  view.getByRole('switch', { name: 'Notify me when lots are ending' });

/** The switch, once this browser's settings are read. */
const ready = (view: ReturnType<typeof settings>) =>
  waitFor(() => expect(theSwitch(view).hasAttribute('disabled')).toBe(false));

describe('alert setting', () => {
  it('says why it asks, and asks only when switched on', async () => {
    const view = settings();
    await ready(view);
    expect(theSwitch(view).getAttribute('aria-checked')).toBe('false');
    expect(view.container.textContent).toContain('24 hours, 1 hour and 10 minutes');
    expect(requestPermission).not.toHaveBeenCalled();
    requestPermission.mockResolvedValueOnce('granted');
    fireEvent.click(theSwitch(view));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(theSwitch(view).getAttribute('aria-checked')).toBe('true'));
    expect(await readAlertPrefs(db)).toEqual({ notify: true, scope: 'all', push: false });
  });

  it('says what did not happen when the browser denies, and stays off', async () => {
    const view = settings();
    await ready(view);
    requestPermission.mockResolvedValueOnce('denied');
    fireEvent.click(theSwitch(view));
    await waitFor(() => expect(view.container.textContent).toContain(t('alerts.settings.denied')));
    expect(theSwitch(view).getAttribute('aria-checked')).toBe('false');
    expect((await readAlertPrefs(db)).notify).toBe(false);
  });

  it('subscribes to Web Push on a grant and unsubscribes when off', async () => {
    push.supported = true;
    permission = 'granted';
    const view = settings();
    await ready(view);
    fireEvent.click(theSwitch(view));
    await waitFor(() => expect(push.enablePush).toHaveBeenCalledWith(client, 'all'));
    await waitFor(async () => expect((await readAlertPrefs(db)).push).toBe(true));
    expect(requestPermission).not.toHaveBeenCalled();
    // Priority only: the server learns the new scope.
    fireEvent.click(view.getByRole('radio', { name: 'Priority lots' }));
    await waitFor(() => expect(push.enablePush).toHaveBeenCalledWith(client, 'priority'));
    expect((await readAlertPrefs(db)).scope).toBe('priority');
    fireEvent.click(theSwitch(view));
    await waitFor(() => expect(push.disablePush).toHaveBeenCalledWith(client));
    await waitFor(async () =>
      expect(await readAlertPrefs(db)).toEqual({ notify: false, scope: 'priority', push: false }),
    );
  });
});

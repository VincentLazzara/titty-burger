// vitest:auction_alerts, the service worker (R-40, R-53): a push always shows its notification,
// tagged per lot so a second one replaces the first (Chrome shows a generic one for a push that
// shows none); a click focuses an open library window and takes it to the lot, or opens one.
import { describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { clockTime } from '@/ui/auctions/format';
import { onNotificationClick, onPush, OPEN_MESSAGE, type SwScope } from './push';

function scope(windows: { url: string; focused?: boolean; navigate?: boolean }[] = []) {
  const shown: { title: string; options: NotificationOptions }[] = [];
  const clients = windows.map((w) => ({
    url: w.url,
    focused: Boolean(w.focused),
    focus: vi.fn(function (this: unknown) {
      return Promise.resolve(this);
    }),
    navigate: w.navigate === false ? undefined : vi.fn(() => Promise.resolve(null)),
    postMessage: vi.fn(),
  }));
  const sw = {
    location: { origin: 'https://saver.test' },
    registration: {
      showNotification: vi.fn((title: string, options: NotificationOptions) => {
        shown.push({ title, options });
        return Promise.resolve();
      }),
    },
    clients: {
      matchAll: vi.fn(() => Promise.resolve(clients)),
      openWindow: vi.fn(() => Promise.resolve(null)),
    },
  };
  return { sw: sw as unknown as SwScope, shown, clients, raw: sw };
}

const data = (value: unknown) => ({ json: () => value });

describe('push', () => {
  it('says when a stale end time was read (as_of), never stale as fresh', async () => {
    const { sw, shown } = scope();
    const asOf = new Date(Date.now() - 2 * 3600_000);
    await onPush(
      sw,
      data({
        title: 'Brass lamp',
        body: 'Ends within 10 minutes',
        url: '/#/auctions?item=a',
        tag: 'lot:a',
        as_of: asOf.toISOString(),
      }),
    );
    expect(shown[0].options.body).toBe(
      t('alerts.withAsOf', {
        text: 'Ends within 10 minutes',
        when: clockTime(asOf.getTime(), Date.now()),
      }),
    );
    // An unreadable as_of leaves the body alone.
    await onPush(sw, data({ title: 'x', body: 'Ends within 1 hour', as_of: 'soon' }));
    expect(shown[1].options.body).toBe('Ends within 1 hour');
  });

  it('shows the alert with its tag and where it opens', async () => {
    const { sw, shown } = scope();
    await onPush(
      sw,
      data({
        title: 'Brass lamp',
        body: 'Ends within 10 minutes',
        url: '/#/auctions?item=a',
        tag: 'lot:a',
      }),
    );
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Brass lamp');
    expect(shown[0].options).toMatchObject({
      body: 'Ends within 10 minutes',
      tag: 'lot:a',
      data: { url: '/#/auctions?item=a' },
    });
  });

  it('shows a notification even for a push it cannot read', async () => {
    const { sw, shown } = scope();
    await onPush(sw, { json: () => JSON.parse('{') });
    await onPush(sw, null);
    expect(shown).toHaveLength(2);
    expect(shown[0].title).toBe('A saved lot is ending soon');
    expect(shown[0].options.data).toEqual({ url: '/#/auctions' });
  });
});

describe('notification click', () => {
  const note = (url: string) => ({ data: { url }, close: vi.fn() }) as unknown as Notification;

  it('focuses an open library window and takes it to the lot', async () => {
    const { sw, clients, raw } = scope([
      { url: 'https://elsewhere.test/' },
      { url: 'https://saver.test/#/' },
    ]);
    const n = note('/#/auctions?item=a');
    await onNotificationClick(sw, n);
    expect(n.close).toHaveBeenCalled();
    expect(clients[1].focus).toHaveBeenCalled();
    expect(clients[1].navigate).toHaveBeenCalledWith('https://saver.test/#/auctions?item=a');
    expect(raw.clients.openWindow).not.toHaveBeenCalled();
  });

  it('asks a window it cannot navigate to go there itself', async () => {
    const { sw, clients } = scope([{ url: 'https://saver.test/#/', navigate: false }]);
    await onNotificationClick(sw, note('/#/auctions'));
    expect(clients[0].postMessage).toHaveBeenCalledWith({
      type: OPEN_MESSAGE,
      url: 'https://saver.test/#/auctions',
    });
  });

  it('opens the library when no window is open', async () => {
    const { sw, raw } = scope();
    await onNotificationClick(sw, note('/#/auctions?item=a'));
    expect(raw.clients.openWindow).toHaveBeenCalledWith('https://saver.test/#/auctions?item=a');
  });

  it('never opens another site', async () => {
    const { sw, raw } = scope();
    await onNotificationClick(sw, note('https://evil.test/'));
    expect(raw.clients.openWindow).toHaveBeenCalledWith('https://saver.test/#/auctions');
  });
});

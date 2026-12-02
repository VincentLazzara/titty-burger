// @vitest-environment jsdom
// vitest:bench_dialog (WP-10.69): "Make Bench project" sits in the open item's More menu. Its dialog
// posts the item to Bench with the session's token, shows "Open in Bench" with the project's
// address, and words a failure (a 401 after a fresh token, no network) with Try again. "Move to
// Trash after" is remembered in this browser's preferences; when it is on, Saver trashes the item
// itself with Organizer.moveToTrash, only after Bench made the project, and the toast carries the
// link. Bench is never asked to trash (trash_after is always false).
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { DEFAULT_PREFS, type Prefs } from '@/prefs/prefs';
import { AppContext, type AppState } from '@/ui/app/context';
import { ItemDock } from './ItemDock';
import { PinsContext } from './pins';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const BENCH = 'https://bench.bench-hub.workers.dev';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const OK = { project_id: 'p1', url: `${BENCH}/#/projects/p1`, created: true, media: 2 };

function setup({ trashAfter = false, replies = [json(200, OK)] as (Response | Error)[] } = {}) {
  const item = {
    id: 'i1',
    type: 'link',
    title: 'Desk',
    source_url: 'https://shop.example/desk',
    deleted_at: null,
  } as Row;
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      const next = replies.shift();
      if (!next || next instanceof Error) throw next ?? new TypeError('network');
      return next;
    }),
  );
  const accessToken = vi.fn(async (_user: string, o?: { refresh?: boolean }) =>
    o?.refresh ? 'fresh-token' : 'session-token',
  );
  const organize = {
    setFavorite: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
  };
  const notify = vi.fn();
  let prefs: Prefs = { ...DEFAULT_PREFS, benchTrashAfter: trashAfter };
  const setPrefs = vi.fn((update: (p: Prefs) => Prefs) => {
    prefs = update(prefs);
    view();
  });
  const app = () =>
    ({
      account: {
        userId: 'u1',
        sessionState: async () => 'valid',
        tokens: { accessToken },
      },
      organize,
      notify,
      prefs,
      setPrefs,
      cache: {},
      library: { index: { collections: [], memberships: new Map() }, assets: new Map() },
    }) as unknown as AppState;
  const tree = () => (
    <AppContext.Provider value={app()}>
      <PinsContext.Provider value={false}>
        <ItemDock item={item} />
      </PinsContext.Provider>
    </AppContext.Provider>
  );
  const r = render(tree());
  function view() {
    r.rerender(tree());
  }
  return { calls, organize, notify, setPrefs, accessToken, prefs: () => prefs };
}

async function openDialog() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' });
  const menu = await screen.findByRole('menu');
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Make Bench project' }));
  return screen.findByRole('dialog', { name: 'Make a Bench project' });
}

describe('Make Bench project', () => {
  it('posts the item with the session’s token and shows Open in Bench', async () => {
    const { calls, organize } = setup();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    const open = await within(dialog).findByRole('link', { name: 'Open in Bench' });
    expect(open.getAttribute('href')).toBe(`${BENCH}/#/projects/p1`);
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
    expect(within(dialog).getByRole('status').textContent).toBe('The project is ready in Bench.');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BENCH}/v1/import/saver`);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(
      'Bearer session-token',
    );
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      saver_item_id: 'i1',
      trash_after: false,
    });
    expect(organize.moveToTrash).not.toHaveBeenCalled();
  });

  it('remembers Move to Trash after in this browser’s preferences', async () => {
    const { setPrefs, prefs } = setup();
    const dialog = await openDialog();
    const box = within(dialog).getByRole('checkbox', { name: /Move to Trash after/ });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    expect(setPrefs).toHaveBeenCalledTimes(1);
    expect(prefs().benchTrashAfter).toBe(true);
    expect((box as HTMLInputElement).checked).toBe(true);
  });

  it('trashes through Saver’s own outbox only after Bench made the project', async () => {
    let answer!: (r: Response) => void;
    const pending = new Promise<Response>((resolve) => (answer = resolve));
    const { calls, organize, notify } = setup({ trashAfter: true, replies: [] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(url), init: init! });
        return pending;
      }),
    );
    const dialog = await openDialog();
    expect(
      (within(dialog).getByRole('checkbox', { name: /Move to Trash after/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(organize.moveToTrash).not.toHaveBeenCalled();
    expect(JSON.parse(calls[0].init.body as string).trash_after).toBe(false);
    answer(json(200, OK));
    await waitFor(() => expect(organize.moveToTrash).toHaveBeenCalledWith(['i1']));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        t('bench.doneTrashed'),
        expect.objectContaining({ action: expect.objectContaining({ label: 'Open in Bench' }) }),
      ),
    );
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
    const [, opts] = notify.mock.calls[0] as unknown as [string, { action: { run(): void } }];
    opts.action.run();
    expect(winOpen).toHaveBeenCalledWith(`${BENCH}/#/projects/p1`, '_blank', 'noopener,noreferrer');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not trash after a partial import, says how many pictures are missing, and retries', async () => {
    const partial = { ...OK, created: true, media: 1, partial: true, skipped: 2 };
    const { calls, organize, notify } = setup({
      trashAfter: true,
      replies: [json(201, partial), json(200, { ...OK, created: false })],
    });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(`${t('bench.partial', { count: 2 })} ${t('bench.partialKept')}`);
    expect(within(dialog).getByRole('link', { name: 'Open in Bench' })).toBeTruthy();
    expect(organize.moveToTrash).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    // Try again: this time every picture is copied, so the item goes to Trash.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(organize.moveToTrash).toHaveBeenCalledWith(['i1']));
    expect(calls).toHaveLength(2);
  });

  it('words one missing picture', async () => {
    setup({ replies: [json(201, { ...OK, partial: true, skipped: 1 })] });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      t('bench.partial', { count: 1 }),
    );
  });

  it('keeps the link and says so when the trash fails', async () => {
    const { organize } = setup({ trashAfter: true });
    organize.moveToTrash.mockImplementation(() => Promise.reject(new Error('disk')));
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    expect(await within(dialog).findByRole('link', { name: 'Open in Bench' })).toBeTruthy();
    expect(
      within(dialog)
        .getByRole('alert')
        .textContent?.startsWith(t('bench.trashFailed', { reason: '' })),
    ).toBe(true);
  });

  it('words a 401 after a fresh token, and does not trash', async () => {
    const { calls, organize, accessToken } = setup({
      trashAfter: true,
      replies: [json(401, {}), json(401, {})],
    });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(t('bench.error.signed_out'));
    expect(calls).toHaveLength(2);
    expect(accessToken).toHaveBeenLastCalledWith('u1', { refresh: true });
    expect(organize.moveToTrash).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('words a network failure and makes the project on Try again', async () => {
    const { calls } = setup({ replies: [new TypeError('Failed to fetch'), json(200, OK)] });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make project' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(t('bench.error.offline'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('link', { name: 'Open in Bench' })).toBeTruthy();
    expect(calls).toHaveLength(2);
  });
});

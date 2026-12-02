// @vitest-environment jsdom
// vitest:web_capture (WP-10.28, R-10, R-51, 07 §4.10), the bar: it keeps `data-quick-note`; focus
// opens it; text starts a draft that ⌘↵ saves as a note where it was written; a lone URL saves
// on Enter as a bookmark; Esc closes it and keeps the draft; pasted text from elsewhere opens it
// prefilled; the toast comes only after the local commit, says where it went and offers Open
// (AU-8); the note takes the time it was saved; what was typed just before the bar goes (another
// collection, a closed tab) is kept (AU-11).
import 'fake-indexeddb/auto';
import { IDBKeyRange } from 'fake-indexeddb';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Organizer } from '@/core/organize';
import { createdMs } from '@/core/scope';
import { draftKey, QuickNoteDraft } from '@/data/drafts';
import { t } from '@/messages/t';
import { WebLocalDB } from '@/prefs/db';
import { offlineAccount } from '@/test/account';
import { AppContext, type AppState } from '@/ui/app/context';
import { CaptureBar, CAPTURE_TEXT_EVENT } from './CaptureBar';
import { SideCapture } from './SideCapture';
import { captureMessages, useCapture } from './useCapture';
import { revealFor } from '@/ui/page/reveal';
import { parseRoute } from '@/ui/route';
import { SearchContext, type SearchApi } from '@/ui/search/context';

afterEach(cleanup);

async function setup() {
  const { account, idb } = await offlineAccount(uuid7());
  const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
  const organize = new Organizer(account);
  const trip = await organize.createCollection('Lisbon trip');
  const toasts: { message: string; itemsAtToast: number }[] = [];
  const notify = vi.fn(async (message: string) => {
    toasts.push({ message, itemsAtToast: (await account.store.rows('items')).length });
  });
  const app = {
    account,
    local,
    organize,
    online: false,
    notify,
    library: {
      index: { collectionById: new Map([[trip, { id: trip, name: 'Lisbon trip' }]]) },
    },
  } as unknown as AppState;
  const wrap = (node: ReactNode) => <AppContext.Provider value={app}>{node}</AppContext.Provider>;
  return { account, local, organize, trip, toasts, notify, wrap };
}

const field = (c: HTMLElement) => c.querySelector<HTMLTextAreaElement>('[data-quick-note]')!;
const bar = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-capture-bar]')!;

describe('capture bar', () => {
  it('opens on focus, keeps a draft, and closes on Esc with the draft kept', async () => {
    const { local, wrap } = await setup();
    const { container } = render(wrap(<CaptureBar collectionId={null} />));
    const input = field(container);
    expect(input.placeholder).toBe(t('capture.placeholder'));
    expect(bar(container).dataset.open).toBe('false');
    fireEvent.focus(input);
    expect(bar(container).dataset.open).toBe('true');
    fireEvent.change(input, { target: { value: 'buy film' } });
    await waitFor(async () =>
      expect((await local.drafts.get(draftKey(null)))?.text).toMatch(/\nbuy film$/),
    );
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(bar(container).dataset.open).toBe('false');
    expect(input.value).toBe('buy film');
  });

  // Round 2: a press on a sidebar entry takes the focus on pointerdown; the bar closed then, the
  // entries below slid up under the pointer, and the release landed on another one: no click.
  it('stays open until a press elsewhere is over, so what is below holds still under it', async () => {
    const { wrap } = await setup();
    const { container } = render(
      wrap(
        <>
          <CaptureBar collectionId={null} />
          <a href="#/">Home</a>
        </>,
      ),
    );
    const input = field(container);
    const home = container.querySelector('a')!;
    act(() => input.focus());
    expect(bar(container).dataset.open).toBe('true');
    fireEvent.pointerDown(home);
    act(() => home.focus());
    expect(bar(container).dataset.open).toBe('true');
    fireEvent.pointerUp(home);
    await waitFor(() => expect(bar(container).dataset.open).toBe('false'));
    // The keyboard closes it at once: nothing is under a pointer.
    act(() => input.focus());
    act(() => home.focus());
    expect(bar(container).dataset.open).toBe('false');
  });

  it('saves the note with ⌘↵ where it was written, and says so after the commit', async () => {
    const { account, trip, toasts, wrap } = await setup();
    const { container } = render(wrap(<CaptureBar collectionId={trip} />));
    const input = field(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'tiles on Rua Augusta' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(toasts.length).toBe(1));
    expect(toasts[0]).toEqual({ message: 'Note saved to Lisbon trip', itemsAtToast: 1 });
    const [note] = await account.store.rows('items');
    expect(note).toMatchObject({
      type: 'note',
      captured_by: 'web',
      body_md: 'tiles on Rua Augusta',
    });
    expect(
      (await account.store.rowsOfItem('item_collections', note.id)).map((r) => r.collection_id),
    ).toEqual([trip]);
    expect(input.value).toBe('');
  });

  it('saves a lone URL on Enter as a bookmark, and leaves other text alone', async () => {
    const { account, toasts, wrap } = await setup();
    const { container } = render(wrap(<CaptureBar collectionId={null} />));
    const input = field(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'a note, not a link' } });
    const plain = fireEvent.keyDown(input, { key: 'Enter' });
    expect(plain).toBe(true); // not prevented: a new line
    fireEvent.change(input, { target: { value: 'https://example.com/lamp' } });
    expect(container.textContent).toContain('example.com');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(toasts.length).toBe(1));
    expect(toasts[0].itemsAtToast).toBe(1);
    const [item] = await account.store.rows('items');
    expect(item).toMatchObject({ type: 'bookmark', source_url: 'https://example.com/lamp' });
    expect(input.value).toBe('');
  });

  it('saves two links on two lines, or a title and its link, as bookmarks (AU-6)', async () => {
    const { account, toasts, wrap } = await setup();
    const { container } = render(wrap(<CaptureBar collectionId={null} />));
    const input = field(container);
    fireEvent.focus(input);
    fireEvent.change(input, {
      target: { value: 'https://example.com/one\nhttps://example.org/two\n' },
    });
    expect(container.textContent).toContain(t('capture.linksReady', { count: 2 }));
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(toasts.length).toBe(1));
    fireEvent.change(input, { target: { value: 'Great lamp\nhttps://example.com/lamp' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(toasts.length).toBe(2));
    const rows = await account.store.rows('items');
    expect(
      rows
        .map((r) => [r.type, r.source_url, r.title ?? null])
        .sort((x, y) => String(x[1]).localeCompare(String(y[1]))),
    ).toEqual([
      ['bookmark', 'https://example.com/lamp', 'Great lamp'],
      ['bookmark', 'https://example.com/one', null],
      ['bookmark', 'https://example.org/two', null],
    ]);
    expect(input.value).toBe('');
  });

  // AU-8: the toast said only "Note saved": not where, and no way to it. The user's library has
  // two pairs of the same note saved minutes apart.
  it('says where the note went and opens it there', async () => {
    const { account, trip, notify, wrap } = await setup();
    location.hash = '#/auctions';
    const { container, rerender } = render(wrap(<CaptureBar collectionId={null} />));
    const input = field(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'call the framer' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const [home] = await account.store.rows('items');
    const [message, opts] = notify.mock.calls[0] as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(message).toBe('Note saved to Home');
    expect(opts.action?.label).toBe('Open');
    act(() => opts.action!.run());
    expect(location.hash).toBe(`#/?item=${home.id}`);

    rerender(wrap(<CaptureBar collectionId={trip} />));
    fireEvent.change(field(container), { target: { value: 'tiles on Rua Augusta' } });
    await act(async () => {
      fireEvent.keyDown(field(container), { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    const note = (await account.store.rows('items')).find((r) => r.id !== home.id)!;
    const [inTrip, tripOpts] = notify.mock.calls[1] as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(inTrip).toBe('Note saved to Lisbon trip');
    act(() => tripOpts.action!.run());
    expect(location.hash).toBe(`#/c/${trip}?item=${note.id}`);
    // Under the note, the page shows the tab its cards are on, at the card (ui/page/reveal.ts).
    expect(revealFor(trip)).toMatchObject({ collectionId: trip, itemIds: [note.id] });
  });

  it('says where links went: Open for one, Show for several', async () => {
    const { account, trip, notify, wrap } = await setup();
    location.hash = '#/';
    const { container } = render(wrap(<CaptureBar collectionId={trip} />));
    const input = field(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'https://example.com/lamp' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const [one, oneOpts] = notify.mock.calls[0] as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(one).toBe('Link saved to Lisbon trip');
    expect(oneOpts.action?.label).toBe('Open');
    fireEvent.change(input, { target: { value: 'https://example.com/a\nhttps://example.com/b' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    const [two, twoOpts] = notify.mock.calls[1] as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(two).toBe('2 links saved to Lisbon trip');
    expect(twoOpts.action?.label).toBe('Show');
    act(() => twoOpts.action!.run());
    expect(location.hash).toBe(`#/c/${trip}`);
    // Review: Show asked for no card, and on a page with tabs the links were on no tab shown.
    const links = (await account.store.rows('items')).filter((r) =>
      ['https://example.com/a', 'https://example.com/b'].includes(r.source_url as string),
    );
    expect(revealFor(trip)).toMatchObject({ collectionId: trip });
    expect([...(revealFor(trip) as { itemIds: string[] }).itemIds].sort()).toEqual(
      links.map((r) => r.id).sort(),
    );
  });

  // AU-8: the note's id was made when the draft began (the bar's mount, or the last save), and a
  // note the server has not answered for yet goes by its id's time (createdMs): a note begun two
  // hours earlier sorted two hours down the feed until the sync's echo.
  it('gives the note the time it was saved, not the time its draft began', async () => {
    const start = Date.now() + 86_400_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(start);
      const { account, wrap } = await setup();
      const { container } = render(wrap(<CaptureBar collectionId={null} />));
      const input = field(container);
      fireEvent.focus(input);
      vi.setSystemTime(start + 2 * 3_600_000);
      fireEvent.change(input, { target: { value: 'written two hours later' } });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
      });
      await waitFor(async () => expect(await account.store.rows('items')).toHaveLength(1));
      const [note] = await account.store.rows('items');
      expect(createdMs(note)).toBeGreaterThanOrEqual(start + 2 * 3_600_000);
    } finally {
      vi.useRealTimers();
    }
  });

  // The report sheet's review (feedback.md, 1): typing while a save runs started a keep that
  // wrote the saved draft back, so the next ⌘↵ rewrote the saved note. The field waits instead.
  it('holds the field while it saves, so nothing typed then brings the saved draft back', async () => {
    const { account, local, wrap } = await setup();
    const { container } = render(wrap(<CaptureBar collectionId={null} />));
    const input = field(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'first note' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(input.readOnly).toBe(true);
    fireEvent.change(input, { target: { value: 'first note and more' } });
    await waitFor(async () => expect(await account.store.rows('items')).toHaveLength(1));
    await waitFor(() => expect(input.readOnly).toBe(false));
    await new Promise((r) => setTimeout(r, 400));
    expect(await local.drafts.get(draftKey(null))).toBeUndefined();
    const [note] = await account.store.rows('items');
    expect(note.body_md).toBe('first note');
  });

  it('opens with text pasted elsewhere in the window', async () => {
    const { wrap } = await setup();
    const { container } = render(wrap(<CaptureBar collectionId={null} />));
    act(() => {
      window.dispatchEvent(
        new CustomEvent(CAPTURE_TEXT_EVENT, {
          detail: { collectionId: null, text: 'pasted words' },
          cancelable: true,
        }),
      );
    });
    expect(bar(container).dataset.open).toBe('true');
    expect(field(container).value).toBe('pasted words');
  });
});

// AU-11: the bar keeps its draft 250 ms after the last key; going away cleared that wait
// without keeping, so the last words typed before a switch of collection or a closed tab were lost.
describe('the draft when the bar goes (AU-11)', () => {
  it('keeps what was typed just before switching collections', async () => {
    const { local, trip, wrap } = await setup();
    const keep = vi.spyOn(QuickNoteDraft.prototype, 'keep');
    try {
      const { container, rerender } = render(
        wrap(<SideCapture route={parseRoute(`#/c/${trip}`)} />),
      );
      fireEvent.focus(field(container));
      fireEvent.change(field(container), { target: { value: 'tiles on Rua Augusta' } });
      expect(keep).not.toHaveBeenCalled();
      // At once: another place's bar takes this one's place.
      rerender(wrap(<SideCapture route={parseRoute('#/')} />));
      expect(keep).toHaveBeenCalledWith(expect.objectContaining({ text: 'tiles on Rua Augusta' }));
      await waitFor(async () =>
        expect((await local.drafts.get(draftKey(trip)))?.text).toMatch(/\ntiles on Rua Augusta$/),
      );
      rerender(wrap(<SideCapture route={parseRoute(`#/c/${trip}`)} />));
      await waitFor(() => expect(field(container).value).toBe('tiles on Rua Augusta'));
    } finally {
      keep.mockRestore();
    }
  });

  it('keeps what was typed just before the tab closes or hides', async () => {
    const { local, wrap } = await setup();
    const keep = vi.spyOn(QuickNoteDraft.prototype, 'keep');
    try {
      const { container } = render(wrap(<CaptureBar collectionId={null} />));
      fireEvent.focus(field(container));
      fireEvent.change(field(container), { target: { value: 'buy film' } });
      expect(keep).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('pagehide'));
      expect(keep).toHaveBeenCalledWith(expect.objectContaining({ text: 'buy film' }));
      await waitFor(async () =>
        expect((await local.drafts.get(draftKey(null)))?.text).toMatch(/\nbuy film$/),
      );
      fireEvent.change(field(container), { target: { value: 'buy film, 400' } });
      const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      hidden.mockRestore();
      expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'buy film, 400' }));
    } finally {
      keep.mockRestore();
    }
  });
});

describe('the draft when the page goes (AU-11)', () => {
  it('comes back after a reload, though the write the page started as it went is lost', async () => {
    const { wrap } = await setup();
    const first = render(wrap(<CaptureBar collectionId={null} />));
    fireEvent.focus(field(first.container));
    fireEvent.change(field(first.container), { target: { value: 'buy film' } });
    // Firefox drops an IndexedDB write started on pagehide (the round 2 probe).
    const lost = vi.spyOn(QuickNoteDraft.prototype, 'keep').mockResolvedValue(undefined);
    try {
      window.dispatchEvent(new Event('pagehide'));
      first.unmount();
    } finally {
      lost.mockRestore();
    }
    const again = render(wrap(<CaptureBar collectionId={null} />));
    await waitFor(() => expect(field(again.container).value).toBe('buy film'));
  });

  // Found while checking the review's reload case: the 250 ms keep had started its write, the
  // page went before the write was done, and nothing was rescued (the draft no longer waited).
  it('comes back too when the page goes while the keep is still being written', async () => {
    const { wrap } = await setup();
    const first = render(wrap(<CaptureBar collectionId={null} />));
    fireEvent.focus(field(first.container));
    // The write never finishes before the page goes.
    const slow = vi
      .spyOn(QuickNoteDraft.prototype, 'keep')
      .mockImplementation(() => new Promise<void>(() => undefined));
    try {
      fireEvent.change(field(first.container), { target: { value: 'buy film' } });
      await waitFor(() => expect(slow).toHaveBeenCalled());
      window.dispatchEvent(new Event('pagehide'));
      first.unmount();
    } finally {
      slow.mockRestore();
    }
    const again = render(wrap(<CaptureBar collectionId={null} />));
    await waitFor(() => expect(field(again.container).value).toBe('buy film'));
  });
});

// Round 2 review of AU-8: the way to what was saved.
describe('the way to what was just saved', () => {
  const searchWith = (clear: () => void) =>
    ({ chips: [], typing: 'tram', within: null, active: true, clear }) as unknown as SearchApi;

  // ⌘K "tram", then a note written and saved: Open showed the note, but under it the main area
  // kept the search's results, without the note.
  it('ends a search that is on before it opens or shows', async () => {
    const { trip, notify, wrap } = await setup();
    location.hash = `#/c/${trip}`;
    const clear = vi.fn();
    const { container } = render(
      <SearchContext.Provider value={searchWith(clear)}>
        {wrap(<CaptureBar collectionId={trip} />)}
      </SearchContext.Provider>,
    );
    fireEvent.focus(field(container));
    fireEvent.change(field(container), { target: { value: 'shelf heights' } });
    await act(async () => {
      fireEvent.keyDown(field(container), { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const [, opts] = notify.mock.calls[0] as unknown as [string, { action: { run(): void } }];
    expect(clear).not.toHaveBeenCalled();
    act(() => opts.action.run());
    expect(clear).toHaveBeenCalledTimes(1);
    expect(location.hash).toMatch(new RegExp(`^#/c/${trip}\\?item=`));

    fireEvent.change(field(container), {
      target: { value: 'https://example.com/a\nhttps://example.com/b' },
    });
    await act(async () => {
      fireEvent.keyDown(field(container), { key: 'Enter' });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    const [, show] = notify.mock.calls[1] as unknown as [string, { action: { run(): void } }];
    act(() => show.action.run());
    expect(clear).toHaveBeenCalledTimes(2);
  });

  // The bar's own files (pasted into it, or picked with the clip) said "Saved 2 items to …" with
  // no way to them.
  it('offers Open for one file saved in the bar and Show for several', async () => {
    const { trip, notify, wrap } = await setup();
    location.hash = '#/';
    const { result } = renderHook(() => useCapture(trip), {
      wrapper: ({ children }) => wrap(children),
    });
    let one: string[] = [];
    await act(async () => {
      one = (await result.current.run([{ kind: 'url', url: 'https://example.com/one' }])).saved;
    });
    const [message, opts] = notify.mock.calls.at(-1)! as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(message).toMatch(/^Saved 1 item to Lisbon trip/);
    expect(opts.action?.label).toBe('Open');
    act(() => opts.action!.run());
    expect(location.hash).toBe(`#/c/${trip}?item=${one[0]}`);
    let two: string[] = [];
    await act(async () => {
      two = (
        await result.current.run([
          { kind: 'url', url: 'https://example.com/two' },
          { kind: 'url', url: 'https://example.org/three' },
        ])
      ).saved;
    });
    const [, several] = notify.mock.calls.at(-1)! as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(several.action?.label).toBe('Show');
    act(() => several.action!.run());
    expect(location.hash).toBe(`#/c/${trip}`);
    expect(revealFor(trip)).toMatchObject({ itemIds: two });
  });

  // A paste or drop on a collection's page keeps Undo as its toast's one action; the page shows
  // what it saved, on the tab its cards are on (on Notes, a dropped picture was on no tab shown).
  it('shows what a paste or drop saved on a collection’s page, and nothing on Home', async () => {
    const { trip, wrap } = await setup();
    const onTrip = renderHook(() => useCapture(trip), {
      wrapper: ({ children }) => wrap(children),
    });
    let saved: string[] = [];
    await act(async () => {
      saved = (
        await onTrip.result.current.run([{ kind: 'url', url: 'https://example.com/pasted' }], {
          undoable: true,
        })
      ).saved;
    });
    expect(revealFor(trip)).toMatchObject({ collectionId: trip, itemIds: saved });
    revealFor(trip, Date.now() + 60_000); // lets the request go
    const onHome = renderHook(() => useCapture(null), {
      wrapper: ({ children }) => wrap(children),
    });
    await act(async () => {
      await onHome.result.current.run([{ kind: 'url', url: 'https://example.com/home' }], {
        undoable: true,
      });
    });
    expect(revealFor(trip)).toBeNull();
  });
});

describe('a capture pasted or dropped on the window (AU-6 review)', () => {
  it('says what it saved with Undo, which puts the items in Trash', async () => {
    const { account, notify, wrap } = await setup();
    const { result } = renderHook(() => useCapture(null), {
      wrapper: ({ children }) => wrap(children),
    });
    let saved: string[] = [];
    await act(async () => {
      saved = (
        await result.current.run(
          [
            { kind: 'url', url: 'https://example.com/one' },
            { kind: 'url', url: 'https://example.org/two' },
          ],
          { undoable: true },
        )
      ).saved;
    });
    const [message, opts] = notify.mock.calls.at(-1)! as unknown as [
      string,
      { action: { label: string; run(): void } },
    ];
    expect(message).toMatch(/^Saved 2 items/);
    expect(opts.action.label).toBe('Undo');
    await act(async () => opts.action.run());
    await waitFor(async () => {
      const rows = await Promise.all(saved.map((id) => account.store.row('items', id)));
      expect(rows.every((r) => r?.deleted_at != null)).toBe(true);
    });
  });
});

describe('capture toasts', () => {
  const url = { kind: 'url' as const, url: 'https://example.com/' };
  it('say what was saved and where, and name what was not', () => {
    // AU-8: where it went, Home too (a paste on Images or Auctions saves to no collection).
    expect(captureMessages({ saved: ['a', 'b', 'c'], failed: [] }, null, true)).toEqual({
      saved: 'Saved 3 items to Home',
      failed: null,
    });
    expect(captureMessages({ saved: ['a'], failed: [] }, 'Lisbon trip', false).saved).toBe(
      `Saved 1 item to Lisbon trip. ${t('capture.offline')}`,
    );
    expect(
      captureMessages(
        { saved: [], failed: [{ input: url, name: 'huge.mov', reason: 'too_large' }] },
        null,
        true,
      ),
    ).toEqual({ saved: null, failed: t('capture.tooLarge', { name: 'huge.mov' }) });
    expect(
      captureMessages(
        {
          saved: [],
          failed: [
            { input: url, name: 'a', reason: 'error' },
            { input: url, name: 'b', reason: 'error' },
          ],
        },
        null,
        true,
      ).failed,
    ).toBe('2 items were not saved');
  });

  it('in the sidebar, names the collection it saves to, and saves there', async () => {
    const { account, trip, toasts, wrap } = await setup();
    const { container, rerender } = render(wrap(<SideCapture route={parseRoute('#/')} />));
    expect(bar(container).dataset.variant).toBe('side');
    expect(field(container).placeholder).toBe(t('capture.placeholderSide'));
    rerender(wrap(<SideCapture route={parseRoute(`#/c/${trip}`)} />));
    const input = field(container);
    expect(input.placeholder).toBe(t('capture.placeholderIn', { name: 'Lisbon trip' }));
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'azulejo museum' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(toasts.length).toBe(1));
    const [note] = await account.store.rows('items');
    const members = await account.store.rows('item_collections');
    expect(members.find((m) => m.item_id === note.id)?.collection_id).toBe(trip);
  });
});

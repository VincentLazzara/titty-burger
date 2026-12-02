// @vitest-environment jsdom
// vitest:report_problem ("Report a problem", user 2026-11-29): ⌥⇧B (Alt+Shift+B) or the account
// menu opens a small sheet at once with the focus in its text box; Escape closes it and keeps the
// draft; a pasted picture is attached; ⌘↵ (Ctrl↵) saves the note with its context, and the toast
// "Saved to Saver feedback" comes only after the local commit, with Open. Round 2: the note takes
// the time it was saved, and what was typed just before the tab closes or the sheet goes is kept.
import 'fake-indexeddb/auto';
import { IDBKeyRange } from 'fake-indexeddb';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { uuid7 } from '@saver/extension/sync/hlc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Organizer } from '@/core/organize';
import { createdMs } from '@/core/scope';
import { QuickNoteDraft } from '@/data/drafts';
import { WebLocalDB } from '@/prefs/db';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { offlineAccount } from '@/test/account';
import { AppContext, type AppState } from '@/ui/app/context';
import { parseRoute } from '@/ui/route';
import { openReport, ReportProblem, REPORT_DRAFT_KEY } from './ReportProblem';

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:shot');
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

async function setup() {
  const { account, idb } = await offlineAccount(uuid7());
  const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
  const organize = new Organizer(account);
  const trip = await organize.createCollection('Lisbon trip');
  const toasts: { message: string; notesAtToast: number }[] = [];
  const notify = vi.fn(async (message: string) => {
    const notes = (await account.store.rows('items')).filter((i) => i.type === 'note');
    toasts.push({ message, notesAtToast: notes.length });
  });
  const app = {
    account,
    local,
    organize,
    online: false,
    notify,
    prefs: DEFAULT_PREFS,
    library: {
      index: {
        collectionById: new Map([[trip, { id: trip, name: 'Lisbon trip' }]]),
        byId: new Map([['0193b-tram', { id: '0193b-tram', title: 'Tram 28', type: 'bookmark' }]]),
      },
    },
  } as unknown as AppState;
  const route = parseRoute(`#/c/${trip}?item=0193b-tram`);
  const mount = () =>
    render(
      <AppContext.Provider value={app}>
        <ReportProblem route={route} selectedIds={['0193c-one', '0193d-two']} />
      </AppContext.Provider>,
    );
  const view = mount();
  return { account, local, trip, toasts, notify, view, mount };
}

const notes = async (account: Awaited<ReturnType<typeof setup>>['account']) =>
  (await account.store.rows('items')).filter((i) => i.type === 'note');
const png = () =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9])], 'shot.png', { type: 'image/png' });

const field = () => document.querySelector<HTMLTextAreaElement>('[data-report-field]');
const press = (init: KeyboardEventInit) =>
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })));
const shortcut = () => press({ key: 'ı', code: 'KeyB', altKey: true, shiftKey: true });

describe('report a problem', () => {
  it('opens on ⌥⇧B with the focus in its text box, and Escape closes it keeping the draft', async () => {
    const { local } = await setup();
    expect(field()).toBeNull();
    await shortcut();
    expect(field()).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(field()));
    fireEvent.change(field()!, { target: { value: 'The tram card has no picture' } });
    await waitFor(async () =>
      expect((await local.drafts.get(REPORT_DRAFT_KEY))?.text).toMatch(/\nThe tram card/),
    );
    fireEvent.keyDown(field()!, { key: 'Escape' });
    await waitFor(() => expect(field()).toBeNull());
    await shortcut();
    expect(field()!.value).toBe('The tram card has no picture');
  });

  it('takes the shortcut from another text box without typing into it, and gives it the focus back', async () => {
    await setup();
    const other = document.createElement('textarea');
    other.value = 'my note';
    document.body.append(other);
    other.focus();
    const key = new KeyboardEvent('keydown', {
      key: 'ı',
      code: 'KeyB',
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => void other.dispatchEvent(key));
    expect(key.defaultPrevented).toBe(true);
    expect(other.value).toBe('my note');
    expect(field()).not.toBeNull();
    // Escape gives the focus back to where it was.
    fireEvent.keyDown(field()!, { key: 'Escape' });
    await waitFor(() => expect(field()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(other));
    other.remove();
  });

  it('knows B by its letter on another layout, and not while composing', async () => {
    await setup();
    await press({ key: 'B', code: 'KeyN', altKey: true, shiftKey: true, isComposing: true });
    expect(field()).toBeNull();
    await press({ key: 'B', code: 'KeyN', altKey: true, shiftKey: true });
    expect(field()).not.toBeNull();
  });

  it('ignores B with ⌘ or without Alt and Shift', async () => {
    await setup();
    await press({ key: 'b', code: 'KeyB', metaKey: true, shiftKey: true });
    await press({ key: 'B', code: 'KeyB', shiftKey: true });
    expect(field()).toBeNull();
  });

  it('opens from the account menu and says what it adds', async () => {
    await setup();
    await act(async () => openReport());
    expect(field()).not.toBeNull();
    expect(document.body.textContent).toContain(
      'Adds this page, 2 selected items, the browser and the build',
    );
  });

  it('saves with ⌘↵: a note in Saver feedback tagged bug, with its context, then the toast', async () => {
    const { account, toasts } = await setup();
    await shortcut();
    fireEvent.change(field()!, { target: { value: 'Paste does nothing' } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toEqual({ message: 'Saved to Saver feedback', notesAtToast: 1 });
    await waitFor(() => expect(field()).toBeNull());
    const [note] = (await account.store.rows('items')).filter((i) => i.type === 'note');
    const body = String(note.body_md);
    expect(body).toMatch(/^Paste does nothing\n\n## Context\n/);
    expect(body).toContain('- Selected: `0193c-one`, `0193d-two`');
    expect(body).toContain('- Open item: Tram 28 (`0193b-tram`, bookmark)');
    expect(body).toContain('- Collection: Lisbon trip (');
    expect(body).toContain('- Online: no');
    expect((await account.store.rowsOfItem('item_tags', note.id)).map((r) => r.tag)).toEqual([
      'bug',
    ]);
    const feedback = (await account.store.rows('collections')).find(
      (c) => c.name === 'Saver feedback',
    );
    const member = await account.store.rowsOfItem('item_collections', note.id);
    expect(member.map((m) => m.collection_id)).toEqual([feedback?.id]);
    // The next report starts empty.
    await shortcut();
    expect(field()!.value).toBe('');
  });

  it('attaches a pasted picture and saves it as the note image', async () => {
    const { account, toasts } = await setup();
    await shortcut();
    const shot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9])], 'shot.png', {
      type: 'image/png',
    });
    fireEvent.paste(field()!, { clipboardData: { files: [shot], getData: () => '' } });
    await waitFor(() => expect(document.querySelectorAll('[data-report-image]')).toHaveLength(1));
    fireEvent.change(field()!, { target: { value: 'See the screenshot' } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: 'Enter', ctrlKey: true });
    });
    await waitFor(() => expect(toasts).toHaveLength(1));
    const [note] = (await account.store.rows('items')).filter((i) => i.type === 'note');
    const [asset] = await account.store.rowsOfItem('assets', note.id);
    expect(asset).toMatchObject({ role: 'note_image', mime: 'image/png' });
    expect(String(note.body_md)).toContain(`![Photo](saver-asset:${asset.id})`);
  });

  it('attaches a dropped picture', async () => {
    await setup();
    await shortcut();
    const sheet = document.querySelector('[data-report-sheet]')!;
    fireEvent.dragOver(sheet, { dataTransfer: { types: ['Files'], files: [png()] } });
    fireEvent.drop(sheet, { dataTransfer: { types: ['Files'], files: [png()] } });
    await waitFor(() => expect(document.querySelectorAll('[data-report-image]')).toHaveLength(1));
  });

  it('pastes the text that comes with a picture', async () => {
    await setup();
    await shortcut();
    const kept = fireEvent.paste(field()!, {
      clipboardData: { files: [png()], getData: () => 'Tram 28 at dusk' },
    });
    expect(kept).toBe(true);
    await waitFor(() => expect(document.querySelectorAll('[data-report-image]')).toHaveLength(1));
  });

  it.each(['typed into', 'closed'])(
    'does not bring the draft back when %s while saving',
    async (how) => {
      const { account, local, toasts, view, mount } = await setup();
      await shortcut();
      // A picture whose bytes arrive when the test says: the save waits on it.
      let release: (bytes: ArrayBuffer) => void = () => undefined;
      const slow = Object.assign(png(), {
        arrayBuffer: () => new Promise<ArrayBuffer>((done) => (release = done)),
      });
      fireEvent.paste(field()!, { clipboardData: { files: [slow], getData: () => '' } });
      fireEvent.change(field()!, { target: { value: 'Paste does nothing' } });
      await act(async () => {
        fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true });
      });
      // While it saves: the box is read-only, and a keystroke or an Escape changes nothing.
      expect(field()!.readOnly).toBe(true);
      if (how === 'typed into')
        fireEvent.change(field()!, { target: { value: 'Paste does nothing, again' } });
      else fireEvent.keyDown(field()!, { key: 'Escape' });
      await act(async () => release(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]).buffer));
      await waitFor(() =>
        expect(toasts.map((x) => x.message)).toEqual(['Saved to Saver feedback']),
      );
      await new Promise((r) => setTimeout(r, 400));
      expect(await local.drafts.get(REPORT_DRAFT_KEY)).toBeUndefined();
      expect((await notes(account)).map((n) => String(n.body_md).split('\n')[0])).toEqual([
        'Paste does nothing',
      ]);
      // After a reload the sheet opens empty.
      view.unmount();
      mount();
      await new Promise((r) => setTimeout(r, 50));
      await shortcut();
      expect(field()!.value).toBe('');
    },
  );

  it('says Saved once the note is committed, even if clearing the draft then fails', async () => {
    const { account, local, toasts, notify } = await setup();
    vi.spyOn(local.drafts, 'delete').mockRejectedValueOnce(new Error('quota'));
    await shortcut();
    fireEvent.paste(field()!, { clipboardData: { files: [png()], getData: () => '' } });
    fireEvent.change(field()!, { target: { value: 'See the screenshot' } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0].message).toBe('Saved to Saver feedback');
    expect(notify).not.toHaveBeenCalledWith(expect.anything(), 'error');
    const [note] = await notes(account);
    expect(await account.store.rowsOfItem('assets', note.id)).toHaveLength(1);
    // The next report is a new note, not a second save of this one.
    await shortcut();
    expect(field()!.value).toBe('');
  });

  it('offers Open, which shows the note in Saver feedback', async () => {
    const { account, notify } = await setup();
    location.hash = '#/';
    await shortcut();
    fireEvent.change(field()!, { target: { value: 'Paste does nothing' } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true });
    });
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const [, opts] = notify.mock.calls[0] as unknown as [
      string,
      { action?: { label: string; run(): void } },
    ];
    expect(opts.action?.label).toBe('Open');
    const [note] = await notes(account);
    const [member] = await account.store.rowsOfItem('item_collections', note.id);
    act(() => opts.action!.run());
    expect(location.hash).toBe(`#/c/${member.collection_id as string}?item=${note.id}`);
  });

  // AU-8's sweep: the sheet's draft id was made when the library mounted it, so a report written
  // hours later sorted hours down Saver feedback until the sync's echo.
  it('gives the note the time it was saved, not the time the sheet was mounted', async () => {
    const start = Date.now() + 86_400_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(start);
      const { account } = await setup();
      vi.setSystemTime(start + 3 * 3_600_000);
      await shortcut();
      fireEvent.change(field()!, { target: { value: 'Paste does nothing' } });
      await act(async () => {
        fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true });
      });
      await waitFor(async () => expect(await notes(account)).toHaveLength(1));
      const [note] = await notes(account);
      expect(createdMs(note)).toBeGreaterThanOrEqual(start + 3 * 3_600_000);
    } finally {
      vi.useRealTimers();
    }
  });

  // AU-11's sweep: the sheet keeps its draft 250 ms after the last key, and nothing kept the
  // words typed in those 250 ms when the tab closed or the library went (signing out).
  it('keeps what was typed just before the tab closes, or the sheet goes', async () => {
    const { local, view } = await setup();
    const keep = vi.spyOn(QuickNoteDraft.prototype, 'keep');
    try {
      await shortcut();
      fireEvent.change(field()!, { target: { value: 'The tram card' } });
      expect(keep).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('pagehide'));
      expect(keep).toHaveBeenCalledWith(expect.objectContaining({ text: 'The tram card' }));
      fireEvent.change(field()!, { target: { value: 'The tram card has no picture' } });
      view.unmount();
      expect(keep).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: 'The tram card has no picture' }),
      );
      await waitFor(async () =>
        expect((await local.drafts.get(REPORT_DRAFT_KEY))?.text).toMatch(/\nThe tram card has/),
      );
    } finally {
      keep.mockRestore();
    }
  });

  it('comes back after a reload, though the write the page started as it went is lost', async () => {
    const { view, mount } = await setup();
    await shortcut();
    fireEvent.change(field()!, { target: { value: 'The tram card has no picture' } });
    // Firefox drops an IndexedDB write started on pagehide (the round 2 probe).
    const lost = vi.spyOn(QuickNoteDraft.prototype, 'keep').mockResolvedValue(undefined);
    try {
      window.dispatchEvent(new Event('pagehide'));
      view.unmount();
    } finally {
      lost.mockRestore();
    }
    mount();
    await new Promise((r) => setTimeout(r, 50));
    await shortcut();
    await waitFor(() => expect(field()!.value).toBe('The tram card has no picture'));
  });

  // The round 2 review's reload case: the 250 ms keep had started its write, and the page went
  // before the write was done; nothing was rescued, as the draft no longer waited.
  it('comes back too when the page goes while the keep is still being written', async () => {
    const { view, mount } = await setup();
    await shortcut();
    const slow = vi
      .spyOn(QuickNoteDraft.prototype, 'keep')
      .mockImplementation(() => new Promise<void>(() => undefined));
    try {
      fireEvent.change(field()!, { target: { value: 'The tram card has no picture' } });
      await waitFor(() => expect(slow).toHaveBeenCalled());
      window.dispatchEvent(new Event('pagehide'));
      view.unmount();
    } finally {
      slow.mockRestore();
    }
    mount();
    await new Promise((r) => setTimeout(r, 50));
    await shortcut();
    await waitFor(() => expect(field()!.value).toBe('The tram card has no picture'));
  });

  it('does not save an empty report', async () => {
    const { account, notify } = await setup();
    await shortcut();
    await act(async () => {
      fireEvent.keyDown(field()!, { key: 'Enter', metaKey: true });
    });
    expect(notify).not.toHaveBeenCalled();
    expect((await account.store.rows('items')).filter((i) => i.type === 'note')).toEqual([]);
  });
});

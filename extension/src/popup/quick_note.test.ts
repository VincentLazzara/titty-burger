// vitest:popup_quick_note (WP-10.61): the quick note in the toolbar popup. Typing keeps a draft of
// its own (kind popup_note), so a closed popup reopens it and the sidebar never edits it; "Attach this page" is on by default and gives
// the note the page; Save (and Ctrl/Cmd+Enter) sends the sidebar's saveNote, says so and empties
// the box; a failed save keeps the draft. With the page this popup just bookmarked attached, the
// note goes on that bookmark (CAP-03), after its own note; refused there, it is a note item with
// the page; a draft added to a bookmark never reopens, even when its delete failed. Text typed
// before a draft reopened is added to it. The last tests save through the event page (saveNote,
// bookmarkPage and bookmarkNote) into a signed-in account.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Request } from '../background/messages';
import { Drafts, DraftsDB } from '../panel/drafts';
import { saveNote, type SaveNoteRequest } from '../panel/save';
import { bookmarkNote, bookmarkPage, type BookmarkRequest, type SavedBookmark } from './bookmark';
import { UNASSIGNED } from '../sync/db';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import { QuickNote } from './quick_note';

const PAGE = { url: 'https://shop.example/tables/walnut', title: 'Walnut table', tabId: 4 };
const NO_PAGE = { url: null, title: null, tabId: 5 };

type BookmarkTarget = { itemId: string; note: string; url: string };

function popup(
  drafts: Drafts,
  send: (r: Request) => Promise<unknown>,
  store = { id: null as string | null },
  bookmark: { current: BookmarkTarget | null; shown: SavedBookmark[] } = {
    current: null,
    shown: [],
  },
) {
  const dom = new JSDOM(
    `<textarea id="e"></textarea><input id="a" type="checkbox" checked><div id="p"></div>
     <button id="s"></button><p id="st"></p>`,
  );
  const doc = dom.window.document;
  const get = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
  const view = {
    editor: get<HTMLTextAreaElement>('e'),
    attach: get<HTMLInputElement>('a'),
    page: get('p'),
    save: get<HTMLButtonElement>('s'),
    status: get('st'),
  };
  const applied: string[] = [];
  const note = new QuickNote(view, {
    drafts,
    send: (r) => send(r) as Promise<never>,
    remembered: async () => store.id,
    remember: async (id) => {
      store.id = id;
    },
    newId: uuid7,
    now: () => new Date().toISOString(),
    t: (key, ...subs) => (subs.length ? `${key}:${subs.join(',')}` : key),
    bookmarkFor: (url) =>
      bookmark.current?.url === url
        ? { itemId: bookmark.current.itemId, note: bookmark.current.note }
        : null,
    bookmarked: (saved) => bookmark.shown.push(saved),
    applied: async () => [...applied],
    markApplied: async (id) => {
      applied.push(id);
    },
  });
  note.wire();
  const type = (text: string) => {
    view.editor.value = text;
    view.editor.dispatchEvent(new dom.window.Event('input'));
  };
  const key = (init: Record<string, unknown>) =>
    view.editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, ...init }));
  const toggle = (on: boolean) => {
    view.attach.checked = on;
    view.attach.dispatchEvent(new dom.window.Event('change'));
  };
  return { note, view, type, key, toggle, store, applied };
}

const newDrafts = () => new Drafts(new DraftsDB({ indexedDB: new IDBFactory(), IDBKeyRange }));
const ACCOUNT = 'acct-1';

describe('popup quick note', () => {
  it('keeps a draft as you type and reopens it in the next popup', async () => {
    const drafts = newDrafts();
    const first = popup(drafts, async () => null);
    await first.note.open(ACCOUNT, PAGE);
    expect(first.view.attach.checked).toBe(true);
    expect(first.view.page.textContent).toBe('Walnut table');
    expect(first.view.save.disabled).toBe(true);
    first.type('Measure the hallway');
    expect(first.view.save.disabled).toBe(false);
    await first.note.settle();
    const kept = await drafts.list(ACCOUNT, 'popup_note');
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      body: 'Measure the hallway',
      url: PAGE.url,
      kind: 'popup_note',
    });
    expect(await drafts.list(ACCOUNT, 'note')).toEqual([]);
    expect(first.store.id).toBe(kept[0].id);

    // The popup closed; the next one opens on another page and shows the draft with its page.
    const second = popup(drafts, async () => null, first.store);
    await second.note.open(ACCOUNT, { url: 'https://other.example/', title: 'Other', tabId: 9 });
    expect(second.view.editor.value).toBe('Measure the hallway');
    expect(second.view.page.textContent).toBe('Walnut table');
    expect(second.view.status.textContent).toBe('noteDraftReopened');
    // Another account does not see it.
    const third = popup(drafts, async () => null, first.store);
    await third.note.open('acct-2', PAGE);
    expect(third.view.editor.value).toBe('');
  });

  it('Save sends saveNote with the page, says saved and empties the box', async () => {
    const drafts = newDrafts();
    const sent: SaveNoteRequest[] = [];
    const p = popup(drafts, async (r) => {
      sent.push(r as SaveNoteRequest);
      return { itemId: (r as SaveNoteRequest).draftId, created: true };
    });
    await p.note.open(ACCOUNT, PAGE);
    p.type('Oil finish, not wax');
    p.key({ key: 'Enter', ctrlKey: true });
    // The save runs on its own; wait for it to finish (the box empties).
    await vi.waitFor(() => expect(p.view.editor.value).toBe(''));
    await p.note.settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      cmd: 'saveNote',
      account: ACCOUNT,
      body: 'Oil finish, not wax',
      url: PAGE.url,
      title: PAGE.title,
    });
    expect(p.view.editor.value).toBe('');
    expect(p.view.status.textContent).toBe('quickNoteSaved');
    expect(p.store.id).toBeNull();
    expect(p.view.attach.checked).toBe(true);
    // Cmd+Enter on a Mac and Enter alone: only the shortcut saves.
    p.type('Second');
    p.key({ key: 'Enter' });
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toHaveLength(1);
    p.key({ key: 'Enter', metaKey: true });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });

  it('"Attach this page" off: the note has no page; no web page: the option is off and disabled', async () => {
    const drafts = newDrafts();
    const sent: SaveNoteRequest[] = [];
    const send = async (r: Request) => {
      sent.push(r as SaveNoteRequest);
      return { itemId: 'x', created: true };
    };
    const p = popup(drafts, send);
    await p.note.open(ACCOUNT, PAGE);
    p.type('No page please');
    p.toggle(false);
    await p.note.save();
    expect(sent[0]).toMatchObject({ url: null, title: null, body: 'No page please' });

    const q = popup(newDrafts(), send);
    await q.note.open(UNASSIGNED, NO_PAGE);
    expect(q.view.attach.checked).toBe(false);
    expect(q.view.attach.disabled).toBe(true);
    expect(q.view.page.textContent).toBe('quickNoteNoPage');
    q.type('Signed out');
    await q.note.save();
    expect(q.view.status.textContent).toBe('quickNoteSavedSignedOut');
  });

  it('a failed save keeps the text and the draft, and says why', async () => {
    const drafts = newDrafts();
    const p = popup(drafts, async () => {
      throw new Error('disk full');
    });
    await p.note.open(ACCOUNT, PAGE);
    p.type('Keep me');
    expect(await p.note.save()).toBeNull();
    await p.note.settle();
    expect(p.view.editor.value).toBe('Keep me');
    expect(p.view.status.textContent).toBe('noteSaveFailed:disk full');
    expect(p.view.status.classList.contains('error')).toBe(true);
    expect((await drafts.list(ACCOUNT, 'popup_note'))[0].body).toBe('Keep me');
    expect(p.view.save.disabled).toBe(false);
  });

  it('never opens the sidebar’s draft for the same page: the two editors keep apart', async () => {
    const drafts = newDrafts();
    await drafts.put({
      id: uuid7(),
      kind: 'note',
      account: ACCOUNT,
      url: PAGE.url,
      title: PAGE.title,
      tabId: 4,
      body: 'From the sidebar',
      assets: [],
      updatedAt: new Date().toISOString(),
    });
    const p = popup(drafts, async () => null);
    await p.note.open(ACCOUNT, PAGE);
    expect(p.view.editor.value).toBe('');
    p.type('From the popup');
    await p.note.settle();
    const sidebar = await drafts.list(ACCOUNT, 'note');
    expect(sidebar.map((d) => d.body)).toEqual(['From the sidebar']);
    // A remembered id that names a sidebar draft is not reopened either.
    const q = popup(drafts, async () => null, { id: sidebar[0].id });
    await q.note.open(ACCOUNT, PAGE);
    expect(q.view.editor.value).toBe('From the popup');
  });

  it('with the page this popup bookmarked attached, the note goes on the bookmark after its note', async () => {
    const drafts = newDrafts();
    const sent: Request[] = [];
    const bookmark = {
      current: {
        itemId: 'bm-1',
        note: 'Bought in 2019.\n',
        url: PAGE.url,
      } as BookmarkTarget | null,
      shown: [] as SavedBookmark[],
    };
    const send = async (r: Request) => {
      sent.push(r);
      if (r.cmd === 'bookmarkNote') {
        return { itemId: r.itemId, created: false, collectionId: null, note: r.body, tags: [] };
      }
      return { itemId: 'note-1', created: true };
    };
    const p = popup(drafts, send, undefined, bookmark);
    await p.note.open(ACCOUNT, PAGE);
    p.type('Check the legs');
    await p.note.settle();
    expect(await drafts.list(ACCOUNT, 'popup_note')).toHaveLength(1);
    expect(await p.note.save()).toEqual({ itemId: 'bm-1', created: false });
    expect(sent).toEqual([
      { cmd: 'bookmarkNote', itemId: 'bm-1', body: 'Bought in 2019.\n\nCheck the legs' },
    ]);
    // The popup shows the bookmark with its new note; the draft is gone and the box is empty.
    expect(bookmark.shown.map((b) => b.note)).toEqual(['Bought in 2019.\n\nCheck the legs']);
    expect(await drafts.list(ACCOUNT, 'popup_note')).toEqual([]);
    expect(p.store.id).toBeNull();
    expect(p.view.editor.value).toBe('');
    expect(p.view.status.textContent).toBe('quickNoteOnBookmark');

    // A bookmark with no note gets the note alone.
    bookmark.current = { itemId: 'bm-1', note: '', url: PAGE.url };
    p.type('Only this');
    await p.note.save();
    expect(sent.at(-1)).toEqual({ cmd: 'bookmarkNote', itemId: 'bm-1', body: 'Only this' });

    // "Attach this page" off: a note item of its own.
    p.type('Not about the page');
    p.toggle(false);
    await p.note.save();
    expect(sent.at(-1)).toMatchObject({ cmd: 'saveNote', url: null, body: 'Not about the page' });
    expect(p.view.status.textContent).toBe('quickNoteSaved');

    // Undo removed the bookmark: a note item with the page.
    bookmark.current = null;
    p.type('After undo');
    await p.note.save();
    expect(sent.at(-1)).toMatchObject({ cmd: 'saveNote', url: PAGE.url, body: 'After undo' });
  });

  it('a reopened draft about another page is a note item, not a note on this page’s bookmark', async () => {
    const drafts = newDrafts();
    const store = { id: null as string | null };
    const first = popup(drafts, async () => null, store);
    await first.note.open(ACCOUNT, { url: 'https://other.example/', title: 'Other', tabId: 9 });
    first.type('About the other page');
    await first.note.settle();
    const sent: Request[] = [];
    const bookmark = {
      current: { itemId: 'bm-1', note: '', url: PAGE.url } as BookmarkTarget,
      shown: [] as SavedBookmark[],
    };
    const second = popup(
      drafts,
      async (r) => {
        sent.push(r);
        return { itemId: 'n', created: true };
      },
      store,
      bookmark,
    );
    await second.note.open(ACCOUNT, PAGE);
    await second.note.save();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ cmd: 'saveNote', url: 'https://other.example/' });
  });

  it('the bookmark refuses the note: a note item with the page instead', async () => {
    const drafts = newDrafts();
    const sent: Request[] = [];
    const bookmark = {
      current: { itemId: 'bm-1', note: '', url: PAGE.url } as BookmarkTarget,
      shown: [] as SavedBookmark[],
    };
    const p = popup(
      drafts,
      async (r) => {
        sent.push(r);
        if (r.cmd === 'bookmarkNote') throw new Error('not_a_bookmark');
        return { itemId: (r as SaveNoteRequest).draftId, created: true };
      },
      undefined,
      bookmark,
    );
    await p.note.open(ACCOUNT, PAGE);
    p.type('Keep me');
    const saved = await p.note.save();
    expect(saved).toMatchObject({ created: true });
    expect(sent.map((r) => r.cmd)).toEqual(['bookmarkNote', 'saveNote']);
    expect(sent[1]).toMatchObject({ body: 'Keep me', url: PAGE.url, title: PAGE.title });
    expect(bookmark.shown).toEqual([]);
    expect(p.view.status.textContent).toBe('quickNoteSaved');
    expect(p.view.editor.value).toBe('');
  });

  it('both refused: the text and the draft stay, and it says why', async () => {
    const drafts = newDrafts();
    const bookmark = {
      current: { itemId: 'bm-1', note: '', url: PAGE.url } as BookmarkTarget,
      shown: [] as SavedBookmark[],
    };
    const p = popup(
      drafts,
      async () => {
        throw new Error('database closed');
      },
      undefined,
      bookmark,
    );
    await p.note.open(ACCOUNT, PAGE);
    p.type('Keep me');
    expect(await p.note.save()).toBeNull();
    await p.note.settle();
    expect(p.view.editor.value).toBe('Keep me');
    expect(p.view.status.textContent).toBe('noteSaveFailed:database closed');
    expect((await drafts.list(ACCOUNT, 'popup_note'))[0].body).toBe('Keep me');
  });

  it('on the bookmark but its draft could not be deleted: it never reopens to be added twice', async () => {
    const drafts = newDrafts();
    const store = { id: null as string | null };
    const bookmark = {
      current: { itemId: 'bm-1', note: '', url: PAGE.url } as BookmarkTarget,
      shown: [] as SavedBookmark[],
    };
    const sent: Request[] = [];
    const p = popup(
      drafts,
      async (r) => {
        sent.push(r);
        return { itemId: 'bm-1', created: false, collectionId: null, note: 'x', tags: [] };
      },
      store,
      bookmark,
    );
    await p.note.open(ACCOUNT, PAGE);
    p.type('Only once');
    await p.note.settle();
    const id = store.id!;
    const del = vi.spyOn(drafts, 'delete').mockRejectedValueOnce(new Error('locked'));
    expect(await p.note.save()).toEqual({ itemId: 'bm-1', created: false });
    expect(p.applied).toEqual([id]);
    expect(p.view.status.textContent).toBe('quickNoteOnBookmark');
    // The draft is still stored, and still remembered (say remember(null) failed too).
    expect(await drafts.get(id)).not.toBeNull();
    store.id = id;
    del.mockRestore();
    // The next popup on that page does not reopen it, and deletes it.
    const next = popup(drafts, async () => null, store);
    (next.applied as string[]).push(...p.applied);
    await next.note.open(ACCOUNT, PAGE);
    expect(next.view.editor.value).toBe('');
    await vi.waitFor(async () => expect(await drafts.get(id)).toBeNull());
    expect(sent).toHaveLength(1);
  });

  it('text typed before a draft reopens is added to it after a blank line, and kept', async () => {
    const drafts = newDrafts();
    const store = { id: null as string | null };
    const first = popup(drafts, async () => null, store);
    await first.note.open(ACCOUNT, PAGE);
    first.type('Measure the hallway\n');
    await first.note.settle();
    const second = popup(drafts, async () => null, store);
    // Typed while open() still reads the drafts (the account is not known yet).
    second.view.editor.value = 'and the stairs';
    await second.note.open(ACCOUNT, PAGE);
    expect(second.view.editor.value).toBe('Measure the hallway\n\nand the stairs');
    expect(second.view.status.textContent).toBe('noteDraftReopened');
    await second.note.settle();
    const kept = await drafts.list(ACCOUNT, 'popup_note');
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      id: store.id,
      body: 'Measure the hallway\n\nand the stairs',
      url: PAGE.url,
    });
  });

  it('a drafts store that cannot be read says so instead of going dead', async () => {
    const p = popup(newDrafts(), async () => null);
    p.note.failed(new Error('IndexedDB is closed'));
    expect(p.view.status.textContent).toBe('quickNoteDraftFailed:IndexedDB is closed');
    expect(p.view.status.classList.contains('error')).toBe(true);
  });
});

describe('popup quick note with the event page', () => {
  const stack = new TestStack();
  let user: ScenarioUser;
  beforeAll(async () => {
    user = await stack.createUser('popup-note');
  });
  afterAll(async () => {
    if (user) await stack.deleteUser(user.id).catch(() => undefined);
  });

  it('saves one note item with the page as its source and deletes the draft', async () => {
    const dev = new SimDevice(stack, 'firefox-popup-note', 'firefox');
    const account = await dev.install.signInWithPassword(user.email, user.password);
    const drafts = newDrafts();
    const p = popup(drafts, (r) => saveNote(dev.install, r as SaveNoteRequest, drafts));
    await p.note.open(user.id, PAGE);
    p.type('Ask about the drawer');
    const saved = await p.note.save();
    expect(saved?.created).toBe(true);
    expect(await account.store.row('items', saved!.itemId)).toMatchObject({
      type: 'note',
      body_md: 'Ask about the drawer',
      source_url: PAGE.url,
      source_title: PAGE.title,
      source_domain: 'shop.example',
      captured_by: 'extension',
    });
    expect(await drafts.list(user.id, 'popup_note')).toEqual([]);
  }, 60_000);

  it('a note on the page the popup bookmarked becomes that bookmark’s note, not a second item', async () => {
    const dev = new SimDevice(stack, 'firefox-popup-bookmark-note', 'firefox');
    const account = await dev.install.signInWithPassword(user.email, user.password);
    const url = 'https://shop.example/tables/oak';
    const bookmarked = await bookmarkPage(dev.install, {
      cmd: 'bookmarkPage',
      url,
      title: 'Oak table',
    });
    let current: BookmarkTarget = { itemId: bookmarked.itemId, note: bookmarked.note, url };
    const bookmark = { current, shown: [] as SavedBookmark[] };
    const drafts = newDrafts();
    const p = popup(
      drafts,
      async (r) => {
        if (r.cmd === 'bookmarkNote') {
          const request = r as Extract<BookmarkRequest, { cmd: 'bookmarkNote' }>;
          const saved = await bookmarkNote(dev.install, request.itemId, request.body);
          current = { itemId: saved.itemId, note: saved.note, url };
          bookmark.current = current;
          return saved;
        }
        return saveNote(dev.install, r as SaveNoteRequest, drafts);
      },
      undefined,
      bookmark,
    );
    await p.note.open(user.id, { url, title: 'Oak table', tabId: 3 });
    p.type('Measure the legs');
    await p.note.save();
    p.type('And the top');
    await p.note.save();
    expect(await account.store.row('items', bookmarked.itemId)).toMatchObject({
      type: 'bookmark',
      body_md: 'Measure the legs\n\nAnd the top',
    });
    const notes = (await account.store.rows('items')).filter(
      (r) => r.type === 'note' && r.source_url === url,
    );
    expect(notes).toEqual([]);
    expect(await drafts.list(user.id, 'popup_note')).toEqual([]);
  }, 60_000);
});

// Toolbar popup (WP-2.15, CAP-03, CAP-02): opening it bookmarks the page. The quick note
// (WP-10.61, quick_note.ts) comes first and has the focus; with "Attach this page" its note goes on
// the bookmark just saved (CAP-03 "Bookmark page → Add note"), else it is a note item saved by the
// sidebar's path. Under it, one line says the page was saved, with Undo (a failed step says so on a
// line of its own under it); "More" unfolds the bookmark's own note (read-only: what the quick note
// is added after), its tags, collection and "Also save for reading" (WP-2.20), and the popup
// remembers whether it was open. "Recent saves" shows each item's sync state. A default_popup suppresses
// action.onClicked, so this page performs the save.
import { send, type RecentItem, type State } from '../background/messages';
import type { SavedBookmark } from './bookmark';
import { NOT_WEB_PAGE, type SavedForReading } from '../content/reading/save';
import { element, localize, t } from '../ui/i18n';
import { drafts } from '../panel/drafts';
import { pageContext } from '../panel/command';
import { UNASSIGNED } from '../sync/db';
import { uuid7 } from '../sync/hlc';
import { APPLIED_KEPT, POPUP_APPLIED_KEY, POPUP_DRAFT_KEY, QuickNote } from './quick_note';

const RECENT_LIMIT = 10;
/** localStorage (this browser only): "More" was left open. */
const MORE_KEY = 'saver.popup.bookmarkMore';

function row(item: RecentItem): HTMLLIElement {
  const li = document.createElement('li');
  let picture: HTMLElement;
  if (item.thumbnail) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = URL.createObjectURL(
      new Blob([item.thumbnail as Uint8Array<ArrayBuffer>], {
        type: item.thumbnailMime ?? 'image/webp',
      }),
    );
    picture = img;
  } else {
    picture = document.createElement('div');
    picture.className = 'placeholder';
  }
  const text = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = item.title || item.domain || t(`type_${item.type}`);
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = [t(`type_${item.type}`), item.domain, t(item.statusKey)]
    .filter(Boolean)
    .join(' · ');
  text.append(title, meta);
  li.append(picture, text);
  return li;
}

/**
 * The page the popup acts on: the active tab. A popup opened in a tab (the e2e tests) names its
 * page with ?tab=<id>.
 */
async function targetTab(): Promise<browser.tabs.Tab | undefined> {
  const named = new URLSearchParams(location.search).get('tab');
  if (named !== null) return browser.tabs.get(Number(named));
  return (await browser.tabs.query({ active: true, currentWindow: true }))[0];
}

/** "Save for reading" for the active tab; opening the popup granted activeTab for it. */
async function saveForReading(): Promise<void> {
  const button = element<HTMLButtonElement>('save-reading');
  const status = element('reading-status');
  button.disabled = true;
  status.textContent = t('readingSaving');
  try {
    const tab = await targetTab();
    if (tab?.id === undefined) throw new Error(NOT_WEB_PAGE);
    const saved = await send<SavedForReading>({ cmd: 'saveForReading', tabId: tab.id });
    status.textContent = t(
      saved.type === 'video'
        ? 'readingSavedVideo'
        : saved.snapshotId
          ? 'readingSaved'
          : 'readingSavedFromAddress',
    );
  } catch (error) {
    const notWeb = error instanceof Error && error.message === NOT_WEB_PAGE;
    status.textContent = t(notWeb ? 'readingNotWebPage' : 'readingFailed');
    button.disabled = false;
  }
}

let current: SavedBookmark | null = null;
/** The address and title of the page `current` was saved for. */
let currentPage: { url: string; title: string | null } | null = null;
let collections: State['collections'] = [];

function moreOpen(): boolean {
  try {
    return localStorage.getItem(MORE_KEY) === '1';
  } catch {
    return false;
  }
}

function setMore(open: boolean, remember: boolean): void {
  element('bookmark-more').setAttribute('aria-expanded', String(open));
  element('bookmark-actions').hidden = !open || !current;
  if (!remember) return;
  try {
    localStorage.setItem(MORE_KEY, open ? '1' : '0');
  } catch {
    // Storage blocked: the choice lasts while the popup is open.
  }
}

/** The bookmark controls are offered only while a bookmark is saved. */
function showSaved(saved: boolean): void {
  element('bookmark-undo').hidden = !saved;
  element('bookmark-more').hidden = !saved;
  const title = element('bookmark-title');
  title.textContent = saved ? currentPage?.title || currentPage?.url || '' : '';
  title.title = saved ? (currentPage?.url ?? '') : '';
  title.hidden = !saved || title.textContent === '';
  setMore(saved && moreOpen(), false);
}

function say(key: string, ...args: string[]): void {
  element('bookmark-status').textContent = t(key, ...args);
  sayError(null);
}

/** An error, on its own line under the bookmark's line; null clears it. */
function sayError(key: string | null): void {
  const line = element('bookmark-error');
  line.textContent = key ? t(key) : '';
  line.hidden = !key;
}

function show(update: SavedBookmark): void {
  // A change (tag, collection, note) answers created: false; the line keeps saying how it was saved.
  const saved =
    current?.itemId === update.itemId ? { ...update, created: current.created } : update;
  current = saved;
  const select = element<HTMLSelectElement>('bookmark-collection');
  const inbox = new Option(t('bookmarkInbox'), '');
  select.replaceChildren(inbox, ...collections.map((c) => new Option(c.name, c.id)));
  select.value = saved.collectionId ?? '';
  const name = collections.find((c) => c.id === saved.collectionId)?.name;
  say(saved.created ? (name ? 'bookmarkSavedIn' : 'bookmarkSaved') : 'bookmarkAlready', name ?? '');
  showSaved(true);
  const note = saved.note.trim();
  element('bookmark-note').textContent = note;
  element('bookmark-note').title = note;
  element('bookmark-note-block').hidden = note === '';
  element('bookmark-tags').replaceChildren(
    ...saved.tags.map((tag) => {
      const li = document.createElement('li');
      li.textContent = tag;
      return li;
    }),
  );
}

/** One change on the saved bookmark; a failure keeps the earlier state and says so. */
async function change(request: Parameters<typeof send>[0]): Promise<boolean> {
  try {
    show(await send<SavedBookmark>(request));
    return true;
  } catch {
    sayError('bookmarkStepFailed');
    return false;
  }
}

async function saveBookmark(): Promise<void> {
  try {
    const tab = await targetTab();
    if (!tab?.url || !/^https?:\/\//i.test(tab.url)) throw new Error(NOT_WEB_PAGE);
    currentPage = { url: tab.url, title: tab.title ?? null };
    show(
      await send<SavedBookmark>({
        cmd: 'bookmarkPage',
        url: tab.url,
        title: tab.title ?? null,
        tabId: tab.id,
      }),
    );
  } catch (error) {
    const notWeb = error instanceof Error && error.message === NOT_WEB_PAGE;
    element('bookmark-status').textContent = '';
    sayError(notWeb ? 'bookmarkNotWebPage' : 'bookmarkFailed');
  }
}

function wireBookmark(): void {
  element('bookmark-undo').addEventListener('click', () => {
    if (!current) return;
    void send({ cmd: 'bookmarkUndo', itemId: current.itemId }).then(
      () => {
        current = null;
        showSaved(false);
        say('bookmarkUndone');
      },
      () => sayError('bookmarkStepFailed'),
    );
  });
  element('bookmark-more').addEventListener('click', () => {
    const open = element('bookmark-more').getAttribute('aria-expanded') !== 'true';
    setMore(open, true);
  });
  const addTag = () => {
    const input = element<HTMLInputElement>('bookmark-tag');
    if (!current || input.value.trim() === '') return;
    const tag = input.value;
    void change({ cmd: 'bookmarkTag', itemId: current.itemId, tag }).then((ok) => {
      if (ok) input.value = '';
    });
  };
  element('bookmark-tag-add').addEventListener('click', addTag);
  element('bookmark-tag').addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Enter') addTag();
  });
  element('bookmark-collection').addEventListener('change', (event) => {
    if (!current) return;
    const value = (event.target as HTMLSelectElement).value;
    void change({
      cmd: 'bookmarkCollection',
      itemId: current.itemId,
      collectionId: value === '' ? null : value,
    });
  });
}

async function readApplied(): Promise<string[]> {
  const stored = (await browser.storage.local.get(POPUP_APPLIED_KEY))[POPUP_APPLIED_KEY];
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
}

/** The quick note (quick_note.ts): wired at once, filled when the account is known. */
function quickNote(): QuickNote {
  const note = new QuickNote(
    {
      editor: element<HTMLTextAreaElement>('quick-note-editor'),
      attach: element<HTMLInputElement>('quick-note-attach'),
      page: element('quick-note-page'),
      save: element<HTMLButtonElement>('quick-note-save'),
      status: element('quick-note-status'),
    },
    {
      drafts: drafts(),
      send,
      remembered: async () =>
        ((await browser.storage.local.get(POPUP_DRAFT_KEY))[POPUP_DRAFT_KEY] as string) ?? null,
      remember: async (id) => {
        if (id) await browser.storage.local.set({ [POPUP_DRAFT_KEY]: id });
        else await browser.storage.local.remove(POPUP_DRAFT_KEY);
      },
      newId: uuid7,
      now: () => new Date().toISOString(),
      t,
      bookmarkFor: (url) =>
        current && currentPage?.url === url ? { itemId: current.itemId, note: current.note } : null,
      bookmarked: (saved) => show(saved),
      applied: readApplied,
      markApplied: async (id) => {
        const ids = [...(await readApplied()).filter((a) => a !== id), id].slice(-APPLIED_KEPT);
        await browser.storage.local.set({ [POPUP_APPLIED_KEY]: ids });
      },
    },
  );
  note.wire();
  const mac = navigator.platform.startsWith('Mac');
  element('quick-note-keys').textContent = t(mac ? 'quickNoteShortcutMac' : 'quickNoteShortcut');
  element('quick-note-save').setAttribute(
    'aria-keyshortcuts',
    mac ? 'Meta+Enter' : 'Control+Enter',
  );
  return note;
}

async function main() {
  localize();
  const note = quickNote();
  element('quick-note-editor').focus();
  element('bookmark-tag').setAttribute('aria-label', t('bookmarkTagsLabel'));
  element('save-reading').addEventListener('click', () => void saveForReading());
  element('open-settings').addEventListener('click', () => {
    void browser.runtime.openOptionsPage().then(() => window.close());
  });
  wireBookmark();
  const state = await send<State>({ cmd: 'state' });
  collections = state.collections;
  void targetTab()
    .catch(() => undefined)
    .then((tab) => note.open(state.userId ?? UNASSIGNED, pageContext(tab)))
    .then(() => {
      // A reopened draft: the caret goes after its text.
      const editor = element<HTMLTextAreaElement>('quick-note-editor');
      if (document.activeElement === editor || document.activeElement === document.body) {
        editor.focus();
        editor.setSelectionRange(editor.value.length, editor.value.length);
      }
    })
    .catch((error) => note.failed(error));
  const account = element('popup-account');
  if (!state.signedIn || state.session !== 'valid') {
    account.textContent = state.session === 'expired' ? t('sessionExpired') : t('popupSignIn');
    account.hidden = false;
  }
  await saveBookmark();
  const items = await send<RecentItem[]>({ cmd: 'recent', limit: RECENT_LIMIT });
  element('recent').replaceChildren(...items.map(row));
  element('recent-empty').hidden = items.length > 0;
}

void main();

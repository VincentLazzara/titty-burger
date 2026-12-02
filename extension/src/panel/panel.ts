// The quick-note sidebar (CAP-05, WP-2.18): a Markdown editor beside the page, with the page
// title and URL attached. Every edit is kept at once as a draft in IndexedDB (drafts.ts), so a
// closed sidebar or a restart loses nothing. Save asks the event page to turn the draft into a note
// item; Cancel deletes the draft. The sidebar stays on the page it was opened for until the
// shortcut is pressed on another page.
import { isChangedEvent, send, type State } from '../background/messages';
import { UNASSIGNED } from '../sync/db';
import { uuid7 } from '../sync/hlc';
import { element, localize, t } from '../ui/i18n';
import { libraryItemUrl } from '../ui/library';
import { contextKey, QUICK_NOTE_COMMAND, type OpenRequest } from './command';
import { PanelDrop } from './drop';
import { drafts as sharedDrafts, type Draft, type PageContext } from './drafts';
import { applyFormat, diff, type Format } from './markdown';
import { ACCOUNT_CHANGED, type SavedNote } from './save';

const store = sharedDrafts();
const editor = element<HTMLTextAreaElement>('editor');
const saveButton = element<HTMLButtonElement>('save');
const cancelButton = element<HTMLButtonElement>('cancel');
const formatButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-format]')];

let windowId = -1;
let activeTabId: number | null = null;
let shortcut = '';
let account = UNASSIGNED;
let draft: Draft = fresh({ url: null, title: null, tabId: null });
let busy = false;

// Draft writes run one at a time; `dirty` makes the loop write the newest body once more.
let writing: Promise<void> | null = null;
let dirty = false;
let frozen = false;

// Opening, switching, Save and Cancel run in order.
let queue: Promise<unknown> = Promise.resolve();
function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task).catch((error) => setStatus(t('noteFailed', reason(error)), true));
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function fresh(context: PageContext): Draft {
  return {
    id: uuid7(),
    kind: 'note',
    account,
    url: context.url ?? '',
    title: context.title,
    tabId: context.tabId,
    body: '',
    assets: [],
    updatedAt: new Date().toISOString(),
  };
}

const contextOf = (d: Draft): PageContext => ({
  url: d.url || null,
  title: d.title,
  tabId: d.tabId,
});

function scheduleWrite(): void {
  if (frozen) return;
  dirty = true;
  writing ??= (async () => {
    try {
      while (dirty && !frozen) {
        dirty = false;
        draft = { ...draft, updatedAt: new Date().toISOString() };
        await store.put(draft);
      }
    } catch (error) {
      setStatus(t('noteDraftFailed', reason(error)), true);
    } finally {
      writing = null;
    }
  })();
}

async function settle(): Promise<void> {
  while (writing) await writing;
}

function setStatus(text: string, error = false): void {
  const status = element('status');
  status.textContent = text;
  status.classList.toggle('error', error);
}

function updateControls(): void {
  saveButton.disabled = busy || editor.value.trim() === '';
  cancelButton.disabled = busy;
  editor.readOnly = busy;
  for (const button of formatButtons) button.disabled = busy;
}

function updateHint(): void {
  const hint = element('other-tab');
  const elsewhere = draft.url !== '' && activeTabId !== null && activeTabId !== draft.tabId;
  hint.hidden = !elsewhere || !shortcut;
  if (!hint.hidden) hint.textContent = t('noteOtherTab', shortcut);
}

async function renderDrafts(): Promise<void> {
  const others = (await store.list(account, 'note')).filter(
    (d) => d.id !== draft.id && d.body.trim() !== '',
  );
  element('drafts').hidden = others.length === 0;
  element('drafts-summary').textContent = t('noteDrafts', others.length);
  element('drafts-list').replaceChildren(
    ...others.map((d) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.draft = d.id;
      button.textContent = d.title || d.url || t('noteDraftNoPage');
      const snippet = document.createElement('span');
      snippet.className = 'snippet';
      snippet.textContent = d.body.slice(0, 80);
      button.append(snippet);
      button.addEventListener('click', () => enqueue(() => openDraft(d.id)));
      const li = document.createElement('li');
      li.append(button);
      return li;
    }),
  );
}

async function render(reopened: boolean): Promise<void> {
  element('page-title').textContent = draft.url ? draft.title || draft.url : '';
  element('page-url').textContent = draft.url;
  element('page-url').title = draft.url;
  const none = element('page-none');
  none.hidden = draft.url !== '';
  none.textContent = shortcut ? t('notePageNoneShortcut', shortcut) : t('notePageNone');
  editor.value = draft.body;
  editor.setSelectionRange(draft.body.length, draft.body.length);
  editor.focus();
  setStatus(reopened ? t('noteDraftReopened') : '');
  updateControls();
  updateHint();
  await renderDrafts();
}

/** Shows the account's draft for the page, or a new empty draft that is kept on the first edit. */
async function openPage(context: PageContext): Promise<void> {
  await settle();
  const existing = await store.forPage(account, 'note', context.url);
  if (existing) {
    draft = { ...existing, title: context.title ?? existing.title, tabId: context.tabId };
    await store.put(draft);
  } else {
    draft = fresh(context);
  }
  await render(existing !== null && existing.body.trim() !== '');
}

async function openDraft(id: string): Promise<void> {
  await settle();
  const found = await store.get(id);
  if (!found || found.account !== account) return;
  draft = found;
  await render(true);
}

async function captureAccount(): Promise<string> {
  const state = await send<State>({ cmd: 'state' });
  return state.userId ?? UNASSIGNED;
}

/** Sign-in, sign-out or an account switch: show the new capture target's draft for the page. */
async function checkAccount(): Promise<void> {
  const next = await captureAccount();
  if (next === account) return;
  await settle();
  account = next;
  await openPage(contextOf(draft));
  setStatus(t('noteAccountChanged'));
}

async function save(): Promise<void> {
  const body = editor.value;
  if (body.trim() === '') return;
  busy = true;
  updateControls();
  draft = { ...draft, body };
  frozen = true;
  try {
    await settle();
    await send<SavedNote>({
      cmd: 'saveNote',
      draftId: draft.id,
      account,
      body,
      url: draft.url || null,
      title: draft.title,
    });
    frozen = false;
    dirty = false;
    draft = fresh(contextOf(draft));
    busy = false;
    await render(false);
    setStatus(account === UNASSIGNED ? t('noteSavedSignedOut') : t('noteSaved'));
  } catch (error) {
    frozen = false;
    busy = false;
    updateControls();
    if (reason(error) === ACCOUNT_CHANGED) {
      await checkAccount();
      return;
    }
    scheduleWrite();
    setStatus(t('noteSaveFailed', reason(error)), true);
  }
}

async function cancel(): Promise<void> {
  frozen = true;
  try {
    await settle();
    await store.delete(draft.id);
    dirty = false;
    draft = fresh(contextOf(draft));
    frozen = false;
    await render(false);
    setStatus(t('noteDiscarded'));
  } finally {
    frozen = false;
  }
}

function format(kind: Format): void {
  const before = { text: editor.value, start: editor.selectionStart, end: editor.selectionEnd };
  const after = applyFormat(before, kind);
  const change = diff(before.text, after.text);
  editor.focus();
  editor.setSelectionRange(change.from, change.to);
  // execCommand keeps the edit in the editor's undo history; it fails when the panel has no focus.
  const done = change.insert
    ? document.execCommand('insertText', false, change.insert)
    : change.to === change.from || document.execCommand('delete');
  if (!done || editor.value !== after.text) editor.value = after.text;
  editor.setSelectionRange(after.start, after.end);
  onEdit();
}

function onEdit(): void {
  if (busy) return;
  if (editor.value === draft.body) return updateControls();
  draft = { ...draft, body: editor.value };
  updateControls();
  scheduleWrite();
}

function setUpControls(): void {
  localize();
  element('format-bar').setAttribute('aria-label', t('noteFormatBar'));
  editor.setAttribute('aria-label', t('noteEditorLabel'));
  for (const button of formatButtons) {
    const kind = button.dataset.format!;
    button.textContent = t(`noteFormatShort_${kind}`);
    button.title = t(`noteFormat_${kind}`);
    button.setAttribute('aria-label', t(`noteFormat_${kind}`));
    // Keep the editor selection: a click on a button would move the focus first.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => format(kind as Format));
  }
  editor.addEventListener('input', onEdit);
  editor.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!saveButton.disabled) enqueue(save);
    }
  });
  saveButton.addEventListener('click', () => enqueue(save));
  cancelButton.addEventListener('click', () => enqueue(cancel));
}

/** Drop anything on the sidebar to save it (WP-10.61). */
function setUpDrop(): void {
  new PanelDrop(
    document,
    {
      overlay: element('drop-overlay'),
      overlayText: element('drop-overlay-text'),
      results: element<HTMLUListElement>('drop-results'),
      editor,
    },
    {
      t,
      send: (request) => send(request),
      request: (origins) => browser.permissions.request({ origins }),
      link: (itemId) => libraryItemUrl(itemId),
      windowId: () => (windowId >= 0 ? windowId : null),
    },
  ).start();
}

async function main(): Promise<void> {
  setUpControls();
  setUpDrop();
  updateControls();
  const current = await browser.windows.getCurrent();
  windowId = current.id ?? -1;
  const commands = await browser.commands.getAll();
  shortcut = commands.find((c) => c.name === QUICK_NOTE_COMMAND)?.shortcut ?? '';
  account = await captureAccount();
  activeTabId = (await browser.tabs.query({ active: true, windowId }))[0]?.id ?? null;

  const key = contextKey(windowId);
  browser.storage.onChanged.addListener((changes, area) => {
    const request = changes[key]?.newValue as OpenRequest | undefined;
    if (area === 'session' && request) enqueue(() => openPage(request));
  });
  browser.tabs.onActivated.addListener((info) => {
    if (info.windowId !== windowId) return;
    activeTabId = info.tabId;
    updateHint();
  });
  browser.runtime.onMessage.addListener((message: unknown) => {
    if (isChangedEvent(message)) enqueue(checkAccount);
    return undefined;
  });
  window.addEventListener('focus', () => enqueue(checkAccount));

  const request = (await browser.storage.session.get(key))[key] as OpenRequest | undefined;
  if (request) return openPage(request);
  // Opened from Firefox's sidebar menu: the newest unfinished draft, else a note with no page.
  const latest = (await store.list(account, 'note')).find((d) => d.body.trim() !== '');
  if (latest) {
    draft = latest;
    return render(true);
  }
  return openPage({ url: null, title: null, tabId: null });
}

enqueue(main);

// Quick note in the toolbar popup (WP-10.61, CAP-05): a note box beside the popup's bookmark. The
// text is kept as a draft as you type (panel/drafts.ts, kind `popup_note`), so closing the popup
// loses nothing: it reopens the next time. Its drafts are its own: the sidebar keeps its draft in
// memory while it is open, so the two must never edit the same one. "Attach this page"
// (on by default, as the sidebar attaches its page) gives the note the page's title and address.
// Save (or Ctrl/Cmd+Enter) sends the draft to the event page by the sidebar's path (panel/save.ts
// saveNote), which turns it into a note item with the draft's id. One exception (CAP-03, "Bookmark
// page → Add note"): when the attached page is the one this popup just bookmarked, the note is added
// to that bookmark's note (bookmark.ts bookmarkNote, after any note it has) and the draft is deleted
// before the popup says so; a draft whose delete failed is remembered as applied and never reopens,
// so it cannot be added twice. When the bookmark refuses the note (Undo removed it, say), the note
// is saved as a note item with the page instead. Text typed before the draft reopened is added to
// it, after a blank line.
import type { Request } from '../background/messages';
import type { SavedBookmark } from './bookmark';
import type { Draft, Drafts, PageContext } from '../panel/drafts';
import { ACCOUNT_CHANGED, type SavedNote } from '../panel/save';
import { UNASSIGNED } from '../sync/db';

/** storage.local: the popup's current draft, so it reopens after the popup closed. */
export const POPUP_DRAFT_KEY = 'saver.popupNote.draft';
export const POPUP_DRAFT_KIND = 'popup_note';
/** storage.local: drafts already added to a bookmark whose delete failed, the newest few. */
export const POPUP_APPLIED_KEY = 'saver.popupNote.applied';
export const APPLIED_KEPT = 20;

export interface QuickNoteDeps {
  drafts: Drafts;
  send<T>(request: Request): Promise<T>;
  /** The remembered draft id (storage.local). */
  remembered(): Promise<string | null>;
  remember(id: string | null): Promise<void>;
  newId(): string;
  now(): string;
  t(key: string, ...substitutions: (string | number)[]): string;
  /** The bookmark this popup saved for `url`, if it is still saved: the note goes on it. */
  bookmarkFor?(url: string): { itemId: string; note: string } | null;
  /** The bookmark after its note changed. */
  bookmarked?(saved: SavedBookmark): void;
  /** Drafts already added to a bookmark whose delete failed (storage.local): never reopened. */
  applied?(): Promise<string[]>;
  markApplied?(id: string): Promise<void>;
}

export interface QuickNoteView {
  editor: HTMLTextAreaElement;
  attach: HTMLInputElement;
  page: HTMLElement;
  save: HTMLButtonElement;
  status: HTMLElement;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class QuickNote {
  private account = UNASSIGNED;
  /** The page the popup was opened on (null: not a web page). */
  private page: PageContext = { url: null, title: null, tabId: null };
  /** The page that "Attach this page" attaches: the draft's own page when it has one. */
  private attachable: PageContext = { url: null, title: null, tabId: null };
  private draft: Draft | null = null;
  private busy = false;
  /** open() has run: the account is known, so edits can be kept. */
  private opened = false;
  private writing: Promise<void> | null = null;
  private dirty = false;
  private frozen = false;

  constructor(
    private readonly view: QuickNoteView,
    private readonly deps: QuickNoteDeps,
  ) {}

  wire(): void {
    const { editor, attach, save } = this.view;
    editor.addEventListener('input', () => this.onEdit());
    attach.addEventListener('change', () => this.onEdit());
    editor.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void this.save();
      }
    });
    save.addEventListener('click', () => void this.save());
  }

  /** Shows the remembered draft, else the account's popup draft for this page, else an empty box. */
  async open(account: string, page: PageContext): Promise<void> {
    this.account = account;
    this.page = page.url ? page : { url: null, title: null, tabId: page.tabId };
    let draft: Draft | null = null;
    const applied = new Set((await this.deps.applied?.().catch(() => null)) ?? []);
    const usable = (found: Draft | null): found is Draft => {
      if (!found || !found.body.trim()) return false;
      if (!applied.has(found.id)) return true;
      // Already on its bookmark: try the delete again, never show it.
      void this.deps.drafts.delete(found.id).catch(() => undefined);
      return false;
    };
    const id = await this.deps.remembered().catch(() => null);
    if (id) {
      const found = await this.deps.drafts.get(id);
      if (usable(found) && found.account === account && found.kind === POPUP_DRAFT_KIND) {
        draft = found;
      }
    }
    if (!draft && this.page.url) {
      const found = await this.deps.drafts.forPage(account, POPUP_DRAFT_KIND, this.page.url);
      if (usable(found)) draft = found;
    }
    // Text typed before the account was known: the box's text when there is no draft to reopen,
    // else added after the draft's text.
    const typed = this.view.editor.value;
    if (draft && typed.trim()) {
      const before = draft.body.trimEnd();
      draft = { ...draft, body: before ? `${before}\n\n${typed}` : typed };
    }
    this.draft = draft;
    this.attachable =
      draft && draft.url ? { url: draft.url, title: draft.title, tabId: draft.tabId } : this.page;
    this.view.editor.value = draft?.body ?? typed;
    this.view.attach.checked = draft ? draft.url !== '' : this.attachable.url !== null;
    this.setStatus(draft ? this.deps.t('noteDraftReopened') : '');
    this.opened = true;
    // Kept as the draft at once (a reopened one with the typed text, or a new one).
    if (typed.trim()) this.onEdit();
    this.render();
  }

  private render(): void {
    const { attach, page, save, editor } = this.view;
    const url = this.attachable.url;
    attach.disabled = this.busy || url === null;
    if (url === null) attach.checked = false;
    page.textContent = url ? this.attachable.title || url : this.deps.t('quickNoteNoPage');
    page.title = url ?? '';
    save.disabled = this.busy || editor.value.trim() === '';
    editor.readOnly = this.busy;
  }

  private setStatus(text: string, error = false): void {
    this.view.status.textContent = text;
    this.view.status.classList.toggle('error', error);
  }

  private attached(): PageContext {
    return this.view.attach.checked && this.attachable.url
      ? this.attachable
      : { url: null, title: null, tabId: this.page.tabId };
  }

  private onEdit(): void {
    if (this.busy || !this.opened) return;
    const body = this.view.editor.value;
    const context = this.attached();
    if (!this.draft) {
      if (body.trim() === '') return this.render();
      this.draft = {
        id: this.deps.newId(),
        kind: POPUP_DRAFT_KIND,
        account: this.account,
        url: '',
        title: null,
        tabId: null,
        body: '',
        assets: [],
        updatedAt: this.deps.now(),
      };
    }
    this.draft = {
      ...this.draft,
      body,
      url: context.url ?? '',
      title: context.title,
      tabId: context.tabId,
    };
    this.render();
    this.scheduleWrite();
  }

  private scheduleWrite(): void {
    if (this.frozen) return;
    this.dirty = true;
    this.writing ??= (async () => {
      try {
        while (this.dirty && !this.frozen && this.draft) {
          this.dirty = false;
          this.draft = { ...this.draft, updatedAt: this.deps.now() };
          await this.deps.drafts.put(this.draft);
          await this.deps.remember(this.draft.id);
        }
      } catch (error) {
        this.setStatus(this.deps.t('quickNoteDraftFailed', reason(error)), true);
      } finally {
        this.writing = null;
      }
    })();
  }

  /** open() failed (the drafts database cannot be read): say so; the box stays usable. */
  failed(error: unknown): void {
    this.opened = true;
    this.setStatus(this.deps.t('quickNoteDraftFailed', reason(error)), true);
    this.render();
  }

  /** Waits for the draft writes that are running. */
  async settle(): Promise<void> {
    while (this.writing) await this.writing;
  }

  async save(): Promise<SavedNote | null> {
    const body = this.view.editor.value;
    if (this.busy || !this.opened || body.trim() === '') return null;
    this.onEdit();
    const draft = this.draft!;
    this.busy = true;
    this.frozen = true;
    this.render();
    try {
      await this.settle();
      const bookmark = draft.url ? (this.deps.bookmarkFor?.(draft.url) ?? null) : null;
      const onBookmark = bookmark ? await this.addToBookmark(bookmark, draft, body) : null;
      // Not on a bookmark, or the bookmark refused it: a note item with the page (if attached).
      const saved =
        onBookmark ??
        (await this.deps.send<SavedNote>({
          cmd: 'saveNote',
          draftId: draft.id,
          account: this.account,
          body,
          url: draft.url || null,
          title: draft.url ? draft.title : null,
        }));
      this.draft = null;
      this.dirty = false;
      await this.deps.remember(null).catch(() => undefined);
      this.view.editor.value = '';
      this.attachable = this.page;
      this.view.attach.checked = this.page.url !== null;
      const signedOut = this.account === UNASSIGNED;
      this.setStatus(
        this.deps.t(
          onBookmark
            ? signedOut
              ? 'quickNoteOnBookmarkSignedOut'
              : 'quickNoteOnBookmark'
            : signedOut
              ? 'quickNoteSavedSignedOut'
              : 'quickNoteSaved',
        ),
      );
      return saved;
    } catch (error) {
      const changed = reason(error) === ACCOUNT_CHANGED;
      this.setStatus(
        changed ? this.deps.t('noteAccountChanged') : this.deps.t('noteSaveFailed', reason(error)),
        true,
      );
      return null;
    } finally {
      this.busy = false;
      this.frozen = false;
      this.render();
      if (this.draft) this.scheduleWrite();
    }
  }

  /**
   * The note goes after the bookmark's own note; null when the bookmark refused it (not_a_bookmark
   * after an Undo, say), and nothing changed. Once it is committed, the draft is done with before
   * the popup says so: deleted, or, when the delete fails, remembered as applied (open skips it),
   * so it can never be added a second time.
   */
  private async addToBookmark(
    bookmark: { itemId: string; note: string },
    draft: Draft,
    body: string,
  ): Promise<SavedNote | null> {
    const before = bookmark.note.trimEnd();
    const note = before ? `${before}\n\n${body}` : body;
    let saved: SavedBookmark;
    try {
      saved = await this.deps.send<SavedBookmark>({
        cmd: 'bookmarkNote',
        itemId: bookmark.itemId,
        body: note,
      });
    } catch {
      return null;
    }
    try {
      await this.deps.drafts.delete(draft.id);
    } catch {
      await this.deps.markApplied?.(draft.id).catch(() => undefined);
    }
    this.deps.bookmarked?.(saved);
    return { itemId: bookmark.itemId, created: false };
  }
}

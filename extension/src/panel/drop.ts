// Drop to save in the sidebar (WP-10.61). Firefox's toolbar button takes no drops, so the sidebar
// is the extension's drop target: an image, a link, a tab from the tab strip, selected text, HTML
// or files from the desktop, dropped anywhere on it but the note editor, are saved by the event
// page (background/drops.ts). A drop from page content gets that page as its source only when the
// shelf script of a tab reported the drag's start and that tab is the active one of this sidebar's
// window (the sidebar cannot tell which tab it came from). A drop into the editor stays the
// browser's own: it inserts the text.
// While a drag is over the sidebar, an overlay says what a drop does. A list under the drop box at
// the bottom shows each result for RESULT_MS, a saved item's line linking to it in the web library
// (ui/library.ts); an image the extension could not read offers "Allow and retry" (a click, which
// Firefox counts as a user action for permissions.request; a drop is not one). A line with that
// button stays until a retry saves the image; its RESULT_MS starts then.
import { classifyDrop, carriesSomething, PAGE_CONTENT_TYPE, snapshot } from '../drop/classify';
import type { DropResult, DropSaveRequest } from '../background/drops';
import type { HudState } from '../acquire/capture';

/** A result line stays this long: the list is a confirmation, not a history. */
export const RESULT_MS = 5 * 60_000;

export interface PanelDropDeps {
  t(key: string, ...substitutions: (string | number)[]): string;
  send<T>(request: DropSaveRequest | { cmd: 'imageRetry'; itemId: string }): Promise<T>;
  request(origins: string[]): Promise<boolean>;
  /** The item's page in the web library, or null (libraryItemUrl). */
  link(itemId: string): string | null;
  /** This sidebar's window (windows.getCurrent), null until it is known. */
  windowId(): number | null;
  /** setTimeout (tests pass a fake clock). */
  later?(run: () => void, ms: number): unknown;
}

export interface PanelDropView {
  overlay: HTMLElement;
  overlayText: HTMLElement;
  results: HTMLUListElement;
  /** The note editor: a drop there inserts text as usual. */
  editor: HTMLElement;
}

/** The catalog key that describes one result. */
export function resultKey(result: DropResult): string {
  if (!result.ok) {
    switch (result.reason) {
      case 'video_too_large':
        return 'dropVideoTooLarge';
      case 'too_large':
        return 'dropFileTooLarge';
      case 'unreadable':
        return 'dropUnreadable';
      case 'too_many':
        return 'dropTooMany';
      default:
        return 'dropFailed';
    }
  }
  if (result.imagePending) return result.needsAccess ? 'dropImageNoAccess' : 'dropImagePending';
  if (result.kind === 'file') {
    return result.fileKind === 'image'
      ? 'dropSavedImage'
      : result.fileKind === 'video'
        ? 'dropSavedVideo'
        : 'dropSavedFile';
  }
  const keys: Record<string, string> = {
    image: 'dropSavedImage',
    video_link: 'dropSavedVideoLink',
    link: 'dropSavedLink',
    page: result.already ? 'dropAlreadyBookmark' : 'dropSavedBookmark',
    text: 'dropSavedText',
  };
  return keys[result.kind] ?? 'dropSaved';
}

export class PanelDrop {
  private depth = 0;

  constructor(
    private readonly doc: Document,
    private readonly view: PanelDropView,
    private readonly deps: PanelDropDeps,
  ) {}

  start(): void {
    const doc = this.doc;
    doc.addEventListener('dragenter', (e) => this.onOver(e as DragEvent, true));
    doc.addEventListener('dragover', (e) => this.onOver(e as DragEvent, false));
    doc.addEventListener('dragleave', (e) => this.onLeave(e as DragEvent));
    doc.addEventListener('drop', (e) => void this.onDrop(e as DragEvent));
    doc.addEventListener('dragend', () => this.hide());
    doc.defaultView?.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Escape') this.hide();
    });
  }

  private inEditor(target: EventTarget | null): boolean {
    return (
      target instanceof this.doc.defaultView!.Node && this.view.editor.contains(target as Node)
    );
  }

  private onOver(event: DragEvent, enter: boolean): void {
    const types = event.dataTransfer ? [...event.dataTransfer.types] : [];
    if (!carriesSomething(types)) return;
    if (enter) this.depth++;
    const editor = this.inEditor(event.target);
    this.show(editor);
    if (editor) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  private onLeave(event: DragEvent): void {
    this.depth = Math.max(0, this.depth - 1);
    if (this.depth === 0 || event.relatedTarget === null) this.hide();
  }

  private show(editor: boolean): void {
    this.view.overlay.hidden = false;
    this.view.overlay.dataset.target = editor ? 'editor' : 'save';
    this.view.overlayText.textContent = this.deps.t(editor ? 'dropIntoNote' : 'dropPrompt');
  }

  hide(): void {
    this.depth = 0;
    this.view.overlay.hidden = true;
  }

  /** The drop: read the data now (it is gone after the event), then save. */
  async onDrop(event: DragEvent): Promise<DropResult[] | null> {
    this.hide();
    if (this.inEditor(event.target) || !event.dataTransfer) return null;
    event.preventDefault();
    const dt = event.dataTransfer;
    const fromPage = [...dt.types].includes(PAGE_CONTENT_TYPE);
    const read = snapshot(dt, { fromThisPage: false });
    const entries = classifyDrop(read.snapshot);
    if (!entries.length) {
      this.add(this.deps.t('dropNothing'), true);
      return [];
    }
    const pending = this.add(this.deps.t('dropSaving', entries.length), false);
    try {
      const results = await this.deps.send<DropResult[]>({
        cmd: 'dropSave',
        entries,
        files: read.files,
        // The event page credits a tab only when its shelf script saw the drag start there and
        // it is the active tab of this window.
        fromPage,
        windowId: this.deps.windowId(),
      });
      pending.remove();
      for (const result of results) this.render(result);
      return results;
    } catch (error) {
      pending.textContent = this.deps.t(
        'dropError',
        error instanceof Error ? error.message : String(error),
      );
      pending.classList.add('error');
      return null;
    }
  }

  private add(text: string, error: boolean, itemId?: string, keep = false): HTMLLIElement {
    const li = this.doc.createElement('li');
    const url = itemId ? this.deps.link(itemId) : null;
    if (url) {
      const a = this.doc.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = text;
      li.append(a);
    } else {
      li.textContent = text;
    }
    li.classList.toggle('error', error);
    this.view.results.prepend(li);
    // The newest few, for a few minutes: the list is a confirmation, not a history.
    while (this.view.results.children.length > 6) this.view.results.lastElementChild?.remove();
    if (!keep) this.expire(li);
    return li;
  }

  /** The line goes after RESULT_MS. */
  private expire(li: HTMLLIElement): void {
    const later =
      this.deps.later ??
      ((run: () => void, ms: number) => this.doc.defaultView!.setTimeout(run, ms));
    later(() => li.remove(), RESULT_MS);
  }

  private render(result: DropResult): void {
    const key = resultKey(result);
    const text = result.needsAccess
      ? this.deps.t(key, result.label, result.needsAccess)
      : this.deps.t(key, result.label);
    const retry = !!result.imagePending && !!result.itemId;
    // A line offering "Allow and retry" is not cleared while the offer stands.
    const li = this.add(text, !result.ok || !!result.imagePending, result.itemId, retry);
    li.dataset.kind = result.kind;
    if (result.itemId) li.dataset.item = result.itemId;
    if (result.imagePending && result.itemId) {
      const itemId = result.itemId;
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.textContent = this.deps.t(result.needsAccess ? 'dropAllowRetry' : 'dropRetry');
      button.addEventListener('click', () => {
        // permissions.request first, in the click (a user action).
        const asked = result.origins?.length
          ? this.deps.request(result.origins)
          : Promise.resolve(true);
        button.disabled = true;
        void asked
          .then(async (granted) => {
            if (!granted) {
              li.firstChild!.textContent = this.deps.t(
                'dropAccessDenied',
                result.needsAccess ?? '',
              );
              button.disabled = false;
              return;
            }
            const state = await this.deps.send<HudState>({ cmd: 'imageRetry', itemId });
            if (state.phase === 'saved') {
              li.classList.remove('error');
              li.firstChild!.textContent = this.deps.t('dropSavedImage', result.label);
              button.remove();
              this.expire(li);
            } else {
              li.firstChild!.textContent = this.deps.t('dropRetryFailed', result.label);
              button.disabled = false;
            }
          })
          .catch(() => {
            button.disabled = false;
          });
      });
      li.append(' ', button);
    }
  }
}

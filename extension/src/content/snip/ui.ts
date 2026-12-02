// The in-page snip UI (content/snip.js), CAP-04 and CAP-06: a crosshair overlay over the
// viewport, then a preview card with the captured image, caption, collection and tags. Both live
// in an open Shadow DOM so page styles do not apply. The overlay is removed before the capture,
// so it is never in the image. Escape cancels at every step. Buttons and keys react only to
// trusted (user) events.
import { parseTags, type SnipFields } from './fields';
import { isClick, pixelSize, selection, toPage, type Point, type Rect } from './geometry';
import type { SnipPreview, SnipSaved, SnipStart } from './service';

export const OVERLAY_ID = 'saver-snip-overlay';
export const PREVIEW_ID = 'saver-snip-preview';
const SAVED_HIDE_MS = 2_500;
const ERROR_HIDE_MS = 8_000;

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SnipUiDeps {
  t(key: string, ...substitutions: string[]): string;
  send<T>(message: Record<string, unknown>): Promise<Reply<T>>;
  /** Resolves after the page painted (the overlay is gone). */
  frame?(): Promise<void>;
  /** Draws the PNG on the preview canvas. */
  draw?(canvas: HTMLCanvasElement, png: Uint8Array): Promise<void>;
}

type Mode = 'idle' | 'selecting' | 'capturing' | 'preview';

const OVERLAY_CSS = `
:host { all: initial; }
.shade { position: fixed; inset: 0; background: rgba(0,0,0,.25); }
.box {
  position: fixed; display: none; box-sizing: border-box;
  border: 1px solid #fff; outline: 1px dashed #0a84ff;
  box-shadow: 0 0 0 100vmax rgba(0,0,0,.35);
}
.selecting .shade { display: none; }
.selecting .box { display: block; }
.hint, .size {
  position: fixed; padding: 4px 10px; border-radius: 6px; background: rgba(0,0,0,.75);
  color: #fff; font: 13px/1.4 system-ui, -apple-system, sans-serif; pointer-events: none;
}
.hint { top: 12px; left: 50%; transform: translateX(-50%); }
.size { display: none; font-size: 11px; }
.selecting .size { display: block; }
`;

const CARD_CSS = `
:host { all: initial; }
.card {
  box-sizing: border-box; width: 340px; max-height: calc(100vh - 32px);
  display: flex; flex-direction: column;
  padding: 12px 14px; border-radius: 10px; background: #fff; color: #1d1d1f;
  border: 1px solid rgba(0,0,0,.12); box-shadow: 0 6px 24px rgba(0,0,0,.18);
  font: 13px/1.4 system-ui, -apple-system, sans-serif;
}
@media (prefers-color-scheme: dark) {
  .card { background: #2c2c2e; color: #f5f5f7; border-color: rgba(255,255,255,.14); }
  textarea, input, select { background: #1c1c1e; color: inherit; }
}
.head { display: flex; align-items: center; gap: 8px; flex: none; }
.body { flex: 1 1 auto; min-height: 0; overflow: auto; }
.title { margin: 0; font-size: 14px; font-weight: 600; flex: 1; }
.badge {
  padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 600;
  background: rgba(127,127,127,.18);
}
.shot {
  display: block; max-width: 100%; max-height: 160px; margin: 10px auto 4px;
  border: 1px solid rgba(127,127,127,.3);
}
.small { margin: 2px 0 0; opacity: .75; font-size: 12px; overflow-wrap: anywhere; }
.small:empty, .status:empty { display: none; }
label { display: block; margin-top: 10px; font-weight: 600; }
textarea, input, select {
  box-sizing: border-box; width: 100%; margin-top: 4px; font: inherit; font-weight: 400;
  padding: 5px 6px; border-radius: 6px; border: 1px solid rgba(127,127,127,.4);
}
textarea { min-height: 64px; resize: vertical; }
.status { margin: 10px 0 0; }
.actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 12px; flex: none; }
button {
  font: inherit; padding: 4px 12px; border-radius: 6px; cursor: pointer;
  border: 1px solid rgba(127,127,127,.4); background: transparent; color: inherit;
}
button.primary { background: #0a84ff; border-color: #0a84ff; color: #fff; }
button:disabled { opacity: .5; cursor: default; }
`;

const twoFrames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

async function drawPng(canvas: HTMLCanvasElement, png: Uint8Array): Promise<void> {
  const bitmap = await createImageBitmap(
    new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }),
  );
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  bitmap.close();
}

export class SnipUi {
  private mode: Mode = 'idle';
  private overlay: HTMLElement | null = null;
  private preview: HTMLElement | null = null;
  private draftId: string | null = null;
  private busy = false;
  private dirty = false;
  private updating: Promise<void> = Promise.resolve();
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly doc: Document,
    private readonly deps: SnipUiDeps,
  ) {}

  /** The draft id whose preview is open, or null (the event page asks before it reopens one). */
  shows(): string | null {
    return this.mode === 'preview' ? this.draftId : null;
  }

  /** The snip command: reopen a draft, or start the crosshair. A second press keeps the open UI. */
  start(s: SnipStart): void {
    if (this.mode === 'preview') {
      this.field<HTMLTextAreaElement>('caption')?.focus({ preventScroll: true });
      return;
    }
    if (this.mode !== 'idle') return;
    this.removePreview();
    if (s.reopen) void this.reopen(s.reopen);
    else this.crosshair(s);
  }

  private async reopen(draftId: string): Promise<void> {
    this.mode = 'capturing';
    const reply = await this.deps
      .send<SnipPreview>({ cmd: 'snipOpen', draftId })
      .catch((error: unknown) => ({ ok: false as const, error: String(error) }));
    this.mode = 'idle';
    // The draft was saved or discarded meanwhile: start a new snip next time.
    if (reply.ok) this.showPreview(reply.value);
  }

  // -- crosshair ----------------------------------------------------------------------------

  private crosshair(s: SnipStart): void {
    this.mode = 'selecting';
    const doc = this.doc;
    const host = doc.createElement('div');
    host.id = OVERLAY_ID;
    host.style.cssText =
      'all:initial;position:fixed;inset:0;z-index:2147483647;display:block;cursor:crosshair';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = OVERLAY_CSS;
    const frame = doc.createElement('div');
    const shade = this.el('div', 'shade');
    const box = this.el('div', 'box');
    const size = this.el('div', 'size');
    const hint = this.el('div', 'hint', this.deps.t('snipHint'));
    hint.setAttribute('role', 'status');
    frame.append(shade, box, size, hint);
    shadow.append(style, frame);
    doc.documentElement.append(host);
    this.overlay = host;

    const view = () => ({
      width: doc.documentElement.clientWidth || (doc.defaultView?.innerWidth ?? 0),
      height: doc.documentElement.clientHeight || (doc.defaultView?.innerHeight ?? 0),
    });
    let anchor: Point | null = null;
    const show = (rect: Rect | null) => {
      frame.className = rect && !isClick(rect) ? 'selecting' : '';
      if (!rect) return;
      Object.assign(box.style, {
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      const px = pixelSize(rect, doc.defaultView?.devicePixelRatio ?? 1);
      size.textContent = this.deps.t('snipSize', String(px.width), String(px.height));
      Object.assign(size.style, {
        left: `${rect.x}px`,
        top: `${Math.max(rect.y - 24, 0)}px`,
      });
    };
    const point = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });

    host.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!e.isTrusted || e.button !== 0) return;
      anchor = point(e);
      host.setPointerCapture?.(e.pointerId);
      show(selection(anchor, anchor, view()));
    });
    host.addEventListener('pointermove', (e) => {
      if (!anchor || !e.isTrusted) return;
      e.preventDefault();
      show(selection(anchor, point(e), view()));
    });
    host.addEventListener('pointerup', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!anchor || !e.isTrusted || e.button !== 0) return;
      const rect = selection(anchor, point(e), view());
      anchor = null;
      if (isClick(rect)) {
        show(null);
        return;
      }
      void this.capture(s, rect);
    });
    // A right click cancels, as on the Mac; the page menu does not open.
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted) this.stopSelecting();
    });
    this.onKey((e) => {
      if (e.key !== 'Escape') return false;
      this.stopSelecting();
      return true;
    });
  }

  /** Window-level keys while the crosshair is up; `handle` returns true for a key it used. */
  private onKey(handle: (e: KeyboardEvent) => boolean): void {
    const win = this.doc.defaultView;
    if (!win) return;
    const listener = (e: KeyboardEvent) => {
      if (!e.isTrusted || !handle(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    win.addEventListener('keydown', listener, true);
    this.cleanup.push(() => win.removeEventListener('keydown', listener, true));
  }

  private removeOverlay(): void {
    for (const undo of this.cleanup.splice(0)) undo();
    this.overlay?.remove();
    this.overlay = null;
  }

  private stopSelecting(): void {
    this.removeOverlay();
    this.mode = 'idle';
  }

  /** Release: the overlay goes, the page paints, then the event page captures the region. */
  private async capture(s: SnipStart, viewRect: Rect): Promise<void> {
    this.mode = 'capturing';
    const win = this.doc.defaultView;
    const scroll = { x: win?.scrollX ?? 0, y: win?.scrollY ?? 0 };
    const dpr = win?.devicePixelRatio ?? 1;
    this.removeOverlay();
    await (this.deps.frame ?? twoFrames)();
    let reply: Reply<SnipPreview>;
    try {
      reply = await this.deps.send<SnipPreview>({
        cmd: 'snipCapture',
        tabId: s.tabId,
        windowId: s.windowId,
        rect: toPage(viewRect, scroll),
        devicePixelRatio: dpr,
      });
    } catch (error) {
      reply = { ok: false, error: String(error) };
    }
    if (!reply.ok) {
      this.mode = 'idle';
      this.showFailure();
      return;
    }
    this.showPreview(reply.value);
  }

  // -- preview ------------------------------------------------------------------------------

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  private button(text: string, action: string, onClick: () => void, primary = false) {
    const b = this.el('button', primary ? 'primary' : undefined, text);
    b.type = 'button';
    b.dataset.action = action;
    b.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.isTrusted) onClick();
    });
    return b;
  }

  private cardHost(): { host: HTMLElement; card: HTMLElement } {
    this.removePreview();
    const host = this.doc.createElement('div');
    host.id = PREVIEW_ID;
    host.style.cssText =
      'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;display:block';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = this.doc.createElement('style');
    style.textContent = CARD_CSS;
    const card = this.el('section', 'card');
    // Keys typed in the card are not page shortcuts.
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      card.addEventListener(type, (e) => e.stopPropagation());
    }
    shadow.append(style, card);
    this.doc.documentElement.append(host);
    this.preview = host;
    return { host, card };
  }

  private field<T extends HTMLElement>(name: string): T | null {
    return (this.preview?.shadowRoot?.querySelector<T>(`[data-field="${name}"]`) as T) ?? null;
  }

  private showFailure(): void {
    const { card } = this.cardHost();
    card.setAttribute('role', 'alert');
    card.append(
      this.el('p', 'title', this.deps.t('snipCaptureFailed')),
      this.el('p', 'small', this.deps.t('snipCaptureFailedDetail')),
    );
    const actions = this.el('div', 'actions');
    actions.append(this.button(this.deps.t('snipClose'), 'close', () => this.removePreview()));
    card.append(actions);
    this.hideLater(ERROR_HIDE_MS);
  }

  private showPreview(p: SnipPreview): void {
    const t = this.deps.t;
    const { card } = this.cardHost();
    this.mode = 'preview';
    this.draftId = p.draftId;
    this.busy = false;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', t('snipTitle'));
    card.dataset.draft = p.draftId;

    const head = this.el('div', 'head');
    head.append(
      this.el('h2', 'title', t(p.reopened ? 'snipUnfinished' : 'snipTitle')),
      this.el('span', 'badge', t('snipScreenshotLabel')),
    );
    const canvas = this.el('canvas', 'shot');
    canvas.width = p.width;
    canvas.height = p.height;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('snipScreenshotLabel'));
    void (this.deps.draw ?? drawPng)(canvas, p.png).catch(() => undefined);
    const size = this.el('p', 'small', t('snipSize', String(p.width), String(p.height)));
    size.dataset.info = 'size';
    const source = this.el('p', 'small', p.sourceTitle ?? '');
    const detail = this.el('p', 'small', p.reopened ? t('snipUnfinishedDetail') : '');

    const caption = this.el('textarea');
    caption.dataset.field = 'caption';
    caption.value = p.fields.caption;
    const select = this.el('select');
    select.dataset.field = 'collection';
    const inbox = this.el('option', undefined, t('snipInbox'));
    inbox.value = '';
    select.append(inbox);
    for (const c of p.collections) {
      const option = this.el('option', undefined, c.name);
      option.value = c.id;
      select.append(option);
    }
    select.value = p.collections.some((c) => c.id === p.fields.collectionId)
      ? (p.fields.collectionId ?? '')
      : '';
    const tags = this.el('input');
    tags.dataset.field = 'tags';
    tags.type = 'text';
    tags.placeholder = t('snipTagsPlaceholder');
    tags.value = p.fields.tags.join(', ');
    const label = (text: string, control: HTMLElement) => {
      const l = this.el('label', undefined, text);
      l.append(control);
      return l;
    };
    const status = this.el('p', 'status');
    status.dataset.info = 'status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const actions = this.el('div', 'actions');
    actions.append(
      this.button(t('snipCancel'), 'cancel', () => void this.cancel()),
      this.button(t('snipSave'), 'save', () => void this.save(), true),
    );
    // Head and buttons stay visible; the middle scrolls in a short window.
    const body = this.el('div', 'body');
    body.append(
      canvas,
      size,
      source,
      detail,
      label(t('snipCaption'), caption),
      label(t('snipCollection'), select),
      label(t('snipTags'), tags),
      status,
    );
    card.append(head, body, actions);
    for (const control of [caption, select, tags]) {
      control.addEventListener('input', () => this.queueUpdate());
      control.addEventListener('change', () => this.queueUpdate());
    }
    card.addEventListener('keydown', (e) => {
      if (!e.isTrusted || this.mode !== 'preview') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        void this.cancel();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void this.save();
      }
    });
    caption.focus({ preventScroll: true });
  }

  private fields(): SnipFields {
    return {
      caption: this.field<HTMLTextAreaElement>('caption')?.value ?? '',
      collectionId: this.field<HTMLSelectElement>('collection')?.value || null,
      tags: parseTags(this.field<HTMLInputElement>('tags')?.value ?? ''),
    };
  }

  /** Every edit is written to the draft; one write at a time, the newest values win. */
  private queueUpdate(): void {
    if (this.dirty || this.mode !== 'preview') return;
    this.dirty = true;
    const draftId = this.draftId;
    this.updating = this.updating.then(async () => {
      this.dirty = false;
      if (this.mode !== 'preview' || this.draftId !== draftId) return;
      await this.deps
        .send({ cmd: 'snipUpdate', draftId, fields: this.fields() })
        .catch(() => undefined);
    });
  }

  private setStatus(text: string): void {
    const status = this.preview?.shadowRoot?.querySelector('[data-info="status"]');
    if (status) status.textContent = text;
  }

  private setDisabled(disabled: boolean): void {
    for (const el of this.preview?.shadowRoot?.querySelectorAll<
      HTMLButtonElement | HTMLInputElement
    >('button, textarea, input, select') ?? []) {
      el.disabled = disabled;
    }
  }

  private async save(): Promise<void> {
    if (this.busy || this.mode !== 'preview') return;
    this.busy = true;
    const draftId = this.draftId;
    const fields = this.fields();
    this.setDisabled(true);
    this.setStatus(this.deps.t('snipSaving'));
    await this.updating;
    let reply: Reply<SnipSaved>;
    try {
      reply = await this.deps.send<SnipSaved>({ cmd: 'snipSave', draftId, fields });
    } catch (error) {
      reply = { ok: false, error: String(error) };
    }
    if (this.draftId !== draftId) return;
    if (!reply.ok) {
      this.busy = false;
      this.setDisabled(false);
      this.setStatus(this.deps.t('snipSaveFailed'));
      return;
    }
    this.mode = 'idle';
    this.draftId = null;
    this.busy = false;
    this.preview?.shadowRoot
      ?.querySelector('.card')
      ?.setAttribute('data-saved', reply.value.itemId);
    this.setStatus(this.deps.t(reply.value.signedOut ? 'snipSavedSignedOut' : 'snipSaved'));
    this.hideLater(SAVED_HIDE_MS);
  }

  /** Cancel or Escape: the draft is discarded and nothing is saved. */
  private async cancel(): Promise<void> {
    if (this.busy || this.mode !== 'preview') return;
    this.busy = true;
    const draftId = this.draftId;
    this.removePreview();
    await this.updating;
    await this.deps.send({ cmd: 'snipCancel', draftId }).catch(() => undefined);
    this.busy = false;
  }

  private hideLater(ms: number): void {
    const host = this.preview;
    this.hideTimer = setTimeout(() => {
      if (this.preview === host) this.removePreview();
    }, ms);
  }

  private removePreview(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this.preview?.remove();
    this.preview = null;
    if (this.mode === 'preview') {
      this.mode = 'idle';
      this.draftId = null;
    }
  }
}

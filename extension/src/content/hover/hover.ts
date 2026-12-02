// Hover-save buttons in the page (WP-2.16, CAP-07). One overlay host with a Shadow DOM is the only
// thing added to the page. A button appears on the image under the pointer when its natural size
// (or its largest srcset candidate, or a CSS background image's size) is at least the minimum. A
// button is made when its image is first hovered; it stays while it shows Saving…, the retry
// state, or Saved for a moment. IntersectionObserver and MutationObserver keep the buttons on
// their images while the page scrolls or changes. Buttons react only to trusted events and stop
// them there, so an image inside a link does not navigate.
import type { HoverState } from './save';
import {
  MIN_SHOWN_PX,
  backgroundUrl,
  imagePixelSize,
  meetsMinimum,
  parseConfig,
  siteOf,
  type HoverConfig,
  type PixelSize,
} from './rules';

export const HOVER_HOST_ID = 'saver-hover-host';
const SAVED_SHOW_MS = 2500;
const INSET = 8;
/** Elements under the pointer that are checked, top first. */
const STACK_DEPTH = 10;

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
type Phase = 'idle' | 'saving' | 'saved' | 'failed';

export interface HoverDeps {
  t(key: string, ...substitutions: string[]): string;
  send<T>(message: Record<string, unknown>): Promise<Reply<T>>;
  readConfig(): Promise<unknown>;
  onConfig(listener: (value: unknown) => void): void;
  newId(): string;
}

export interface ImageInfo {
  srcUrl: string;
  srcsets: string[];
  baseUrl: string;
  currentSrc: string | null;
  src: string | null;
}

interface View {
  el: Element;
  phase: Phase;
  state: HoverState | null;
  itemId: string | null;
  /** The failed panel was closed: the Retry button shows on hover only. */
  dismissed: boolean;
  showUntil: number;
  /** The attributes that pick the element's image when the view was made. */
  shown: string;
  box: HTMLElement;
}

const CSS = `
:host { all: initial; }
.box {
  position: absolute; display: flex; flex-direction: column; align-items: flex-end; gap: 6px;
  pointer-events: auto; font: 13px/1.3 system-ui, -apple-system, sans-serif;
}
.box[hidden] { display: none; }
.row { display: flex; gap: 4px; }
button {
  all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px;
  height: 30px; padding: 0 12px; border-radius: 15px; cursor: pointer;
  background: rgba(28,28,30,.88); color: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.3);
  font: 600 13px/1 system-ui, -apple-system, sans-serif; white-space: nowrap;
}
button:hover { background: rgba(0,0,0,.96); }
button:focus-visible { outline: 2px solid #0a84ff; outline-offset: 2px; }
button[disabled] { cursor: default; }
.main[data-phase="saved"] { background: #248a3d; }
.main[data-phase="failed"] { background: #b93a00; }
.icon { width: 30px; padding: 0; justify-content: center; }
.spin {
  width: 10px; height: 10px; border: 2px solid rgba(255,255,255,.35); border-top-color: #fff;
  border-radius: 50%; animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.panel {
  box-sizing: border-box; width: 300px; padding: 10px 12px; border-radius: 10px;
  background: #fff; color: #1d1d1f; border: 1px solid rgba(0,0,0,.12);
  box-shadow: 0 6px 24px rgba(0,0,0,.22);
}
.panel p { margin: 0 0 6px; }
.panel .title { font-weight: 600; }
.panel .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.panel button {
  height: 26px; padding: 0 10px; border-radius: 6px; box-shadow: none; font-weight: 500;
  background: transparent; color: inherit; border: 1px solid rgba(127,127,127,.45);
}
.panel button.primary { background: #0a84ff; border-color: #0a84ff; color: #fff; }
@media (prefers-color-scheme: dark) {
  .panel { background: #2c2c2e; color: #f5f5f7; border-color: rgba(255,255,255,.14); }
}
`;

const ICONS = {
  save: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 1.5h7v11L7 10l-3.5 2.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  saved:
    '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  retry:
    '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M11.5 7A4.5 4.5 0 1 1 10 3.6M10.5 1v3h-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  hide: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M1.5 7S3.5 3 7 3s5.5 4 5.5 4-2 4-5.5 4S1.5 7 1.5 7zM2 12L12 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="7" cy="7" r="1.6" fill="currentColor"/></svg>',
};

/** Same as `shown` in acquire/routes.ts: the screenshot refuses an element that changed image. */
export function shownImage(e: Element): string {
  const parts = [e.tagName, e.getAttribute('src'), e.getAttribute('srcset')];
  if (e.parentElement?.tagName === 'PICTURE') {
    for (const s of e.parentElement.querySelectorAll(':scope > source')) {
      parts.push(s.getAttribute('srcset'), s.getAttribute('media'));
    }
  }
  return JSON.stringify(parts);
}

/** Events a button keeps from the page. */
const STOPPED = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'auxclick',
  'dblclick',
];

export class HoverController {
  private active = false;
  private config: HoverConfig = { sites: [], minPx: 200 };
  private host: HTMLElement | null = null;
  private layer: HTMLElement | null = null;
  private readonly views = new Map<Element, View>();
  private hovered: Element | null = null;
  private x = -1;
  private y = -1;
  private frame = 0;
  private io: IntersectionObserver | null = null;
  private mo: MutationObserver | null = null;
  private readonly offscreen = new WeakSet<Element>();
  private readonly loading = new WeakSet<Element>();
  private readonly backgrounds = new Map<string, PixelSize | null | 'loading'>();

  constructor(
    private readonly doc: Document,
    private readonly win: Window & typeof globalThis,
    private readonly deps: HoverDeps,
  ) {}

  async start(): Promise<void> {
    this.deps.onConfig((value) => this.apply(value));
    this.apply(await this.deps.readConfig());
  }

  /** On when this page's site is in the config; off removes every button and listener. */
  apply(value: unknown): void {
    this.config = parseConfig(value);
    const site = siteOf(this.doc.URL);
    const on = !!site && this.config.sites.includes(site);
    if (on && !this.active) this.activate();
    else if (!on && this.active) this.deactivate();
    else if (on) this.schedule();
  }

  get isActive(): boolean {
    return this.active;
  }

  private readonly onMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    this.x = event.clientX;
    this.y = event.clientY;
    this.schedule();
  };

  private readonly onLeave = () => {
    this.x = -1;
    this.hovered = null;
    this.schedule();
  };

  private readonly onScroll = () => this.schedule();

  private activate(): void {
    this.active = true;
    this.doc.addEventListener('pointermove', this.onMove, { capture: true, passive: true });
    this.doc.documentElement.addEventListener('mouseleave', this.onLeave, { passive: true });
    this.win.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    this.win.addEventListener('resize', this.onScroll, { passive: true });
    if ('IntersectionObserver' in this.win) {
      this.io = new this.win.IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) this.offscreen.delete(entry.target);
          else this.offscreen.add(entry.target);
        }
        this.schedule();
      });
    }
    this.mo = new this.win.MutationObserver((records) => this.onMutations(records));
  }

  private deactivate(): void {
    this.active = false;
    this.doc.removeEventListener('pointermove', this.onMove, { capture: true });
    this.doc.documentElement.removeEventListener('mouseleave', this.onLeave);
    this.win.removeEventListener('scroll', this.onScroll, { capture: true });
    this.win.removeEventListener('resize', this.onScroll);
    this.io?.disconnect();
    this.mo?.disconnect();
    this.io = null;
    this.mo = null;
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.views.clear();
    this.hovered = null;
    this.host?.remove();
    this.host = null;
    this.layer = null;
  }

  private schedule(): void {
    if (!this.active || this.frame) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.active) return;
      this.evaluate();
      this.render();
    });
  }

  /** The element under the pointer that gets a button, if any. */
  private evaluate(): void {
    if (this.x < 0) {
      this.hovered = null;
      return;
    }
    const stack = this.doc.elementsFromPoint(this.x, this.y);
    // The pointer is on a button: its image stays the hovered one.
    if (this.host && stack[0] === this.host) return;
    this.hovered = null;
    for (const el of stack.slice(0, STACK_DEPTH)) {
      if (el === this.host || el === this.doc.documentElement || el === this.doc.body) continue;
      const view = this.views.get(el);
      if ((view && view.phase !== 'idle') || this.measure(el)) {
        this.hovered = el;
        this.view(el);
        return;
      }
    }
  }

  private srcsets(img: HTMLImageElement): string[] {
    const out: string[] = [];
    const picture = img.parentElement;
    if (picture?.tagName === 'PICTURE') {
      for (const source of picture.querySelectorAll<HTMLSourceElement>(':scope > source')) {
        const media = source.getAttribute('media');
        const type = source.getAttribute('type');
        if (!source.srcset || (media && !this.win.matchMedia(media).matches)) continue;
        if (type && !/^image\/(jpeg|png|gif|webp|avif)$/i.test(type)) continue;
        out.push(source.srcset);
      }
    }
    if (img.srcset) out.push(img.srcset);
    return out;
  }

  /** The image of an element when it is big enough, else null. */
  measure(el: Element): ImageInfo | null {
    const rect = el.getBoundingClientRect();
    if (rect.width < MIN_SHOWN_PX || rect.height < MIN_SHOWN_PX) return null;
    const baseUrl = this.doc.baseURI;
    if (el.tagName === 'IMG') {
      const img = el as HTMLImageElement;
      if (!img.complete || !img.naturalWidth) {
        this.whenLoaded(img);
        return null;
      }
      const srcsets = this.srcsets(img);
      const size = imagePixelSize({
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        srcsets,
        baseUrl,
      });
      const currentSrc = img.currentSrc || null;
      const src = img.src || null;
      const srcUrl = currentSrc ?? src;
      if (!srcUrl || !meetsMinimum(size, this.config.minPx)) return null;
      return { srcUrl, srcsets, baseUrl, currentSrc, src };
    }
    const url = backgroundUrl(this.win.getComputedStyle(el).backgroundImage, baseUrl);
    if (!url || !meetsMinimum(this.backgroundSize(url), this.config.minPx)) return null;
    return { srcUrl: url, srcsets: [], baseUrl, currentSrc: null, src: url };
  }

  /** A lazy image that has not loaded is checked again when it loads. */
  private whenLoaded(img: HTMLImageElement): void {
    if (this.loading.has(img)) return;
    this.loading.add(img);
    img.addEventListener(
      'load',
      () => {
        this.loading.delete(img);
        this.schedule();
      },
      { once: true, passive: true },
    );
  }

  /** The natural size of a CSS background image, loaded once (normally from the cache). */
  private backgroundSize(url: string): PixelSize | null {
    const known = this.backgrounds.get(url);
    if (known === 'loading') return null;
    if (known !== undefined) return known;
    this.backgrounds.set(url, 'loading');
    const probe = new this.win.Image();
    probe.onload = () => {
      this.backgrounds.set(url, { width: probe.naturalWidth, height: probe.naturalHeight });
      this.schedule();
    };
    probe.onerror = () => this.backgrounds.set(url, null);
    probe.src = url;
    return null;
  }

  private root(): HTMLElement {
    if (this.host?.isConnected && this.layer) return this.layer;
    const host = this.doc.createElement('div');
    host.id = HOVER_HOST_ID;
    host.style.cssText =
      'all:initial;position:fixed;left:0;top:0;width:0;height:0;overflow:visible;' +
      'z-index:2147483646;pointer-events:none;display:block';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = this.doc.createElement('style');
    style.textContent = CSS;
    const layer = this.doc.createElement('div');
    shadow.append(style, layer);
    this.doc.documentElement.append(host);
    this.host = host;
    this.layer = layer;
    return layer;
  }

  private view(el: Element): View {
    let view = this.views.get(el);
    if (view) return view;
    const box = this.doc.createElement('div');
    box.className = 'box';
    box.hidden = true;
    for (const type of STOPPED) {
      box.addEventListener(type, (event) => {
        event.stopPropagation();
        if (type !== 'click') event.preventDefault();
      });
    }
    this.root().append(box);
    view = {
      el,
      phase: 'idle',
      state: null,
      itemId: null,
      dismissed: false,
      showUntil: 0,
      shown: this.imageKey(el),
      box,
    };
    this.views.set(el, view);
    this.io?.observe(el);
    this.mo?.observe(el, { attributes: true, attributeFilter: ['src', 'srcset', 'style'] });
    this.paint(view);
    return view;
  }

  private drop(view: View): void {
    view.box.remove();
    this.views.delete(view.el);
    this.io?.unobserve(view.el);
  }

  /** What picks the element's image: its img attributes, or its CSS background image. */
  private imageKey(el: Element): string {
    if (el.tagName === 'IMG') return shownImage(el);
    return backgroundUrl(this.win.getComputedStyle(el).backgroundImage, this.doc.baseURI) ?? '';
  }

  /** A gallery that shows another image in the same element: Saved no longer applies. */
  private onMutations(records: MutationRecord[]): void {
    for (const record of records) {
      const view = this.views.get(record.target as Element);
      if (!view || view.phase === 'saving' || view.phase === 'failed') continue;
      if (this.imageKey(view.el) !== view.shown) this.drop(view);
    }
    this.schedule();
  }

  private visible(view: View, now: number): boolean {
    if (view.el === this.hovered) return true;
    if (view.phase === 'saving') return true;
    if (view.phase === 'failed') return !view.dismissed;
    return view.phase === 'saved' && now < view.showUntil;
  }

  /** Places each button at the top right corner of the visible part of its image. */
  private render(): void {
    const now = Date.now();
    const width = this.win.innerWidth;
    const height = this.win.innerHeight;
    for (const view of [...this.views.values()]) {
      if (!view.el.isConnected && view.phase !== 'saving') {
        this.drop(view);
        continue;
      }
      if (!this.visible(view, now)) {
        if (view.phase === 'idle') this.drop(view);
        else view.box.hidden = true;
        continue;
      }
      const r = view.el.getBoundingClientRect();
      const top = Math.max(r.top, 0);
      const right = Math.min(r.right, width);
      if (this.offscreen.has(view.el) || r.bottom <= 0 || r.top >= height || right <= 0) {
        view.box.hidden = true;
        continue;
      }
      view.box.hidden = false;
      const w = view.box.offsetWidth;
      const left = Math.max(INSET, Math.min(right - INSET - w, width - INSET - w));
      view.box.style.left = `${Math.round(left)}px`;
      view.box.style.top = `${Math.round(Math.min(top + INSET, height - INSET - 30))}px`;
    }
  }

  private button(text: string, action: string, onClick: () => void, className = '') {
    const b = this.doc.createElement('button');
    b.type = 'button';
    b.dataset.action = action;
    if (className) b.className = className;
    b.textContent = text;
    b.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      event.preventDefault();
      onClick();
    });
    return b;
  }

  private icon(b: HTMLButtonElement, svg: string): HTMLButtonElement {
    const span = this.doc.createElement('span');
    span.innerHTML = svg;
    span.style.display = 'inline-flex';
    b.prepend(span);
    return b;
  }

  /** The button row and, in the retry state, the panel with the reason and the actions. */
  private paint(view: View): void {
    const { t } = this.deps;
    const row = this.doc.createElement('div');
    row.className = 'row';
    let main: HTMLButtonElement;
    switch (view.phase) {
      case 'idle':
        main = this.icon(
          this.button(t('hoverSave'), 'save', () => void this.save(view)),
          ICONS.save,
        );
        main.setAttribute('aria-label', t('hoverSaveLabel'));
        main.title = t('hoverSaveLabel');
        break;
      case 'saving':
        main = this.button(t('hoverSaving'), 'saving', () => undefined);
        main.prepend(Object.assign(this.doc.createElement('span'), { className: 'spin' }));
        main.disabled = true;
        break;
      case 'saved':
        main = this.icon(
          this.button(
            t(view.state?.screenshot ? 'hoverSavedScreenshot' : 'hoverSaved'),
            'saved',
            () => undefined,
          ),
          ICONS.saved,
        );
        main.disabled = true;
        break;
      case 'failed':
        main = this.icon(
          this.button(t('hoverRetry'), 'retry', () => void this.retry(view)),
          ICONS.retry,
        );
        main.disabled = view.state?.canRetry === false;
        break;
    }
    main.className = 'main';
    main.dataset.phase = view.phase;
    row.append(main);
    if (view.phase === 'idle') {
      const hide = this.icon(
        this.button('', 'hide', () => void this.hideSite(), 'icon'),
        ICONS.hide,
      );
      hide.setAttribute('aria-label', t('hoverHideSite'));
      hide.title = t('hoverHideSite');
      row.append(hide);
    }
    view.box.dataset.phase = view.phase;
    view.box.dataset.item = view.itemId ?? '';
    view.box.replaceChildren(row);
    if (view.phase === 'failed' && !view.dismissed) view.box.append(this.panel(view));
  }

  private panel(view: View): HTMLElement {
    const { t } = this.deps;
    const state = view.state;
    const panel = this.doc.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'alert');
    const p = (text: string, className = '') =>
      Object.assign(this.doc.createElement('p'), { textContent: text, className });
    panel.append(p(t('hoverFailedTitle'), 'title'));
    const lines: string[] = [];
    if (state?.canRetry === false) {
      lines.push(t('hoverNotSaved'));
    } else {
      lines.push(t('hoverFailedDetail'));
      if (state?.needsAccess) lines.push(t('hoverNoAccess', state.needsAccess));
      else if (!state?.canScreenshot) lines.push(t('hoverNoScreenshot'));
      if (state?.screenshotFailed) lines.push(t('hoverScreenshotFailed'));
    }
    const detail = p(lines.join(' '), 'detail');
    const actions = this.doc.createElement('div');
    actions.className = 'actions';
    if (state?.canScreenshot) {
      actions.append(
        this.button(
          t('hoverScreenshot'),
          'screenshot',
          () => void this.screenshot(view),
          'primary',
        ),
      );
    }
    if (state?.canRetry !== false && (state?.needsAccess || !state?.canScreenshot)) {
      actions.append(
        this.button(t('hoverOpenSettings'), 'settings', () => void this.openSettings()),
      );
    }
    actions.append(
      this.button(t('hoverClose'), 'close', () => {
        view.dismissed = true;
        this.paint(view);
        this.schedule();
      }),
    );
    panel.append(detail, actions);
    return panel;
  }

  /** Keeps the element for the canvas copy and the screenshot (acquire/routes.ts). */
  private remember(itemId: string, el: Element): void {
    const scope = globalThis as unknown as {
      saverTargets?: Map<string, Element>;
      saverShown?: Map<string, string>;
    };
    scope.saverTargets ??= new Map();
    scope.saverTargets.set(itemId, el);
    scope.saverShown ??= new Map();
    scope.saverShown.set(itemId, shownImage(el));
  }

  private settle(view: View, reply: Reply<HoverState>): void {
    const itemId = view.itemId ?? '';
    const state: HoverState = reply.ok
      ? reply.value
      : { itemId, phase: 'failed', canRetry: false, canScreenshot: false };
    view.state = state;
    view.dismissed = false;
    view.phase = state.phase === 'saved' ? 'saved' : 'failed';
    if (view.phase === 'saved') {
      view.showUntil = Date.now() + SAVED_SHOW_MS;
      this.win.setTimeout(() => this.schedule(), SAVED_SHOW_MS + 50);
    }
    if (this.views.get(view.el) !== view) return;
    this.paint(view);
    this.schedule();
  }

  private busy(view: View): void {
    view.phase = 'saving';
    this.paint(view);
    this.schedule();
  }

  async save(view: View): Promise<void> {
    if (view.phase !== 'idle') return;
    const image = this.measure(view.el);
    if (!image) return;
    const itemId = this.deps.newId();
    this.remember(itemId, view.el);
    view.itemId = itemId;
    this.busy(view);
    const reply = await this.deps.send<HoverState>({ cmd: 'hoverSave', itemId, ...image });
    this.settle(view, reply);
  }

  private async retry(view: View): Promise<void> {
    if (!view.itemId || view.phase !== 'failed') return;
    this.busy(view);
    this.settle(view, await this.deps.send<HoverState>({ cmd: 'hoverRetry', itemId: view.itemId }));
  }

  /** The buttons hide while Firefox captures the tab, so they are not in the screenshot. */
  private async screenshot(view: View): Promise<void> {
    if (!view.itemId) return;
    const host = this.host;
    if (host) host.style.visibility = 'hidden';
    await new Promise((resolve) =>
      this.win.requestAnimationFrame(() => this.win.requestAnimationFrame(resolve)),
    );
    const reply = await this.deps.send<HoverState>({
      cmd: 'hoverScreenshot',
      itemId: view.itemId,
    });
    if (host) host.style.visibility = '';
    this.settle(view, reply);
  }

  private async openSettings(): Promise<void> {
    await this.deps.send({ cmd: 'hoverSettings' });
  }

  /** "Hide on this site" turns the site off in the synced settings; then the config removes us. */
  private async hideSite(): Promise<void> {
    const reply = await this.deps.send({ cmd: 'hoverHide' });
    if (reply.ok) this.deactivate();
  }
}

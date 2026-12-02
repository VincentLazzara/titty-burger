// The in-page drop shelf (WP-10.61): while the user drags something over the page, a "Drop to save
// in Saver" strip slides in along an edge, STRIP_PX deep, and widens to STRIP_NEAR_PX as the
// pointer comes near (shelf_state.ts picks the edge, the timing and the reach).
// The target is an extension page in a frame (shelf/shelf.html, a web-accessible resource): a drop
// on it is dispatched only in that frame's document, which reads the data and sends it to the
// event page itself (background/drops.ts). The page never sees the drop's data and cannot fake or
// stop it. This content script only shows, hides and places the frame, reports the user's trusted
// dragstart (with the dragged image, for the image routes) and its dragend, and follows what the
// frame says through the event page. The frame's host sits in a closed shadow root; its state is on
// the host's data attributes, so tests can read it. The page's own drag events are never cancelled.
// When the event page refuses the page's hello (the option went off, or Firefox no longer gives
// access), the shelf goes dormant: it shows nothing, and asks again on a later trusted dragstart, at
// most once per HELLO_RETRY_MS, or when the script is injected again (revive).
import type { Inspection } from '../../acquire/plan';
import type { DraggedImage } from '../../background/drops';
import {
  HIDDEN,
  nextShelf,
  pickEdge,
  reach,
  STRIP_NEAR_PX,
  STRIP_PX,
  visible,
  type ShelfEdge,
  type ShelfEvent,
  type ShelfState,
} from './shelf_state';

export const SHELF_HOST_ID = 'saver-drop-shelf';
const TICK_MS = 250;
/** A dormant shelf asks the event page again at most this often (on the user's dragstart). */
export const HELLO_RETRY_MS = 10_000;
/** Images kept for the routes and Retry (saverTargets), the newest. */
const KEPT_TARGETS = 20;

/** What the shelf frame reports, relayed by the event page (background/drops.ts). */
export interface ShelfFrameEvent {
  event: 'saverShelf';
  phase: 'over' | 'leave' | 'saving' | 'done';
}

export function isShelfFrameEvent(message: unknown): message is ShelfFrameEvent {
  return (message as ShelfFrameEvent | null)?.event === 'saverShelf';
}

export interface ShelfDeps {
  /** runtime.sendMessage to the event page. */
  send(message: Record<string, unknown>): Promise<unknown>;
  newId(): string;
  /** The shelf frame's address (runtime.getURL('shelf/shelf.html')). */
  frameUrl: string;
  /** The frame's accessible name (catalog key shelfLabel). */
  label: string;
  /** The option "Show a drop target when I drag on a page" (storage.local). */
  optionOn(): Promise<boolean>;
  onOption(listener: (on: boolean) => void): void;
  /** Messages from the event page (runtime.onMessage). */
  onMessage(listener: (message: unknown) => void): void;
  now?(): number;
  /**
   * Only the user's own drags count: a page can dispatch drag events itself, but those are not
   * trusted, so a page cannot make the shelf show or hide (event.isTrusted; tests replace it).
   */
  trusted?(event: Event): boolean;
}

// The host is in the page: page styles must not hide, move or scale it.
const HOST_STYLE: [string, string][] = [
  ['all', 'initial'],
  ['position', 'fixed'],
  ['inset', 'auto'],
  ['width', '0'],
  ['height', '0'],
  ['margin', '0'],
  ['padding', '0'],
  ['border', '0'],
  ['transform', 'none'],
  ['filter', 'none'],
  ['opacity', '1'],
  ['clip-path', 'none'],
  ['display', 'block'],
  ['visibility', 'visible'],
  ['z-index', '2147483646'],
  ['pointer-events', 'none'],
];

// --reach (0 to 1, set by render) is how near the pointer is: the strip widens with it.
const STYLE = `
:host { all: initial !important; }
iframe {
  --depth: calc(${STRIP_PX}px + ${STRIP_NEAR_PX - STRIP_PX}px * var(--reach, 0));
  position: fixed; z-index: 2147483646; box-sizing: border-box;
  border: 0; border-radius: 0; padding: 0; margin: 0;
  background: transparent; color-scheme: light dark;
  transition: transform 160ms ease-out, opacity 160ms ease-out, width 140ms ease-out,
    height 140ms ease-out;
  opacity: 0; pointer-events: none; visibility: hidden;
}
iframe[data-edge="right"] {
  top: 0; right: 0; width: var(--depth); height: 100%; transform: translateX(100%);
  box-shadow: -10px 0 28px -12px rgba(0, 0, 0, 0.35);
}
iframe[data-edge="left"] {
  top: 0; left: 0; width: var(--depth); height: 100%; transform: translateX(-100%);
  box-shadow: 10px 0 28px -12px rgba(0, 0, 0, 0.35);
}
iframe[data-edge="bottom"] {
  left: 0; bottom: 0; width: 100%; height: var(--depth); transform: translateY(100%);
  box-shadow: 0 -10px 28px -12px rgba(0, 0, 0, 0.35);
}
iframe.on { opacity: 1; pointer-events: auto; visibility: visible; transform: none; }
@media (prefers-reduced-motion: reduce) { iframe { transition: none; } }
`;

/** The image under a dragstart: an <img>, or the one <img> of a <picture> or of a dragged link. */
export function draggedImage(target: EventTarget | null): HTMLImageElement | null {
  const el = target as Element | null;
  if (!el || typeof el.tagName !== 'string') return null;
  if (el.tagName === 'IMG') return el as HTMLImageElement;
  if (el.tagName === 'PICTURE') return el.querySelector('img');
  if (el.tagName === 'A') {
    const images = el.querySelectorAll('img');
    const text = (el.textContent ?? '').trim();
    return images.length === 1 && !text ? images[0] : null;
  }
  return null;
}

/** What the image routes read from the element (routes.ts inspect does the same for a menu). */
export function inspectImage(img: HTMLImageElement, baseUrl: string): Inspection {
  const srcsets: string[] = [];
  const picture = img.parentElement;
  if (picture?.tagName === 'PICTURE') {
    for (const source of picture.querySelectorAll<HTMLSourceElement>(':scope > source')) {
      const media = source.getAttribute('media');
      const type = source.getAttribute('type');
      const view = img.ownerDocument.defaultView;
      if (!source.srcset || (media && view?.matchMedia && !view.matchMedia(media).matches)) {
        continue;
      }
      if (type && !/^image\/(jpeg|png|gif|webp|avif)$/i.test(type)) continue;
      srcsets.push(source.srcset);
    }
  }
  if (img.srcset) srcsets.push(img.srcset);
  return { srcsets, baseUrl, currentSrc: img.currentSrc || null, src: img.src || null };
}

/** The attributes that pick an element's image (routes.ts screenshot compares them). */
function shownKey(e: Element): string {
  const parts = [e.tagName, e.getAttribute('src'), e.getAttribute('srcset')];
  if (e.parentElement?.tagName === 'PICTURE') {
    for (const s of e.parentElement.querySelectorAll(':scope > source')) {
      parts.push(s.getAttribute('srcset'), s.getAttribute('media'));
    }
  }
  return JSON.stringify(parts);
}

export class DropShelfController {
  private state: ShelfState = HIDDEN;
  private host: HTMLElement | null = null;
  private frame: HTMLIFrameElement | null = null;
  private edge: ShelfEdge = 'right';
  /** How near the pointer is to the strip (shelf_state.ts reach). */
  private near = 0;
  private timer: number | null = null;
  private on = true;
  /** One per page: the event page accepts drops from the frame that carries it. */
  private readonly token: string;
  /** The hello in flight; resolves to whether the event page took the token. */
  private hello: Promise<boolean> | null = null;
  /** The event page took the token: the frame may load. */
  private introduced = false;
  /** The event page refused the hello: no shelf until a later hello is taken. */
  private dormant = false;
  private lastHello = Number.NEGATIVE_INFINITY;
  /** A dragstart was reported and its dragend not yet. */
  private dragging = false;
  private readonly kept: string[] = [];
  private readonly now: () => number;
  private readonly trusted: (event: Event) => boolean;

  constructor(
    private readonly doc: Document,
    private readonly win: Window,
    private readonly deps: ShelfDeps,
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.trusted = deps.trusted ?? ((event) => event.isTrusted);
    this.token = deps.newId();
  }

  async start(): Promise<void> {
    const opts = { capture: true, passive: true } as const;
    const trustedOnly = (handler: (e: Event) => void) => (e: Event) => {
      if (this.trusted(e)) handler(e);
    };
    this.win.addEventListener(
      'dragstart',
      trustedOnly((e) => this.onDragStart(e)),
      opts,
    );
    for (const type of ['dragenter', 'dragover'] as const) {
      this.win.addEventListener(
        type,
        trustedOnly((e) => this.onPageDrag(e as DragEvent, type)),
        opts,
      );
    }
    this.win.addEventListener(
      'dragleave',
      trustedOnly((e) => this.onPageLeave(e as DragEvent)),
      opts,
    );
    this.win.addEventListener(
      'drop',
      trustedOnly(() => this.dispatch({ type: 'page-drop', at: this.now() })),
      opts,
    );
    this.win.addEventListener(
      'dragend',
      trustedOnly(() => this.onDragEnd()),
      opts,
    );
    // Mouse events do not fire during a drag: one on the page means the drag is over.
    for (const type of ['mousemove', 'mousedown'] as const) {
      this.win.addEventListener(
        type,
        trustedOnly(() => {
          if (this.state.phase !== 'hidden') this.dispatch({ type: 'pointer', at: this.now() });
        }),
        opts,
      );
    }
    this.win.addEventListener(
      'keydown',
      trustedOnly((e) => {
        if ((e as KeyboardEvent).key === 'Escape')
          this.dispatch({ type: 'escape', at: this.now() });
      }),
      opts,
    );
    this.deps.onMessage((message) => this.onFrame(message));
    this.deps.onOption((on) => this.setOption(on));
    this.setOption(await this.deps.optionOn().catch(() => true));
  }

  /** The current phase (tests). */
  get phase(): ShelfState['phase'] {
    return this.state.phase;
  }

  /** Refused by the event page, waiting for a later hello (tests). */
  get isDormant(): boolean {
    return this.dormant;
  }

  /**
   * The script was injected again into this page (a site just granted): a dormant shelf asks the
   * event page again on the next drag.
   */
  revive(): void {
    if (!this.dormant) return;
    this.dormant = false;
    this.lastHello = Number.NEGATIVE_INFINITY;
  }

  private setOption(on: boolean): void {
    this.on = on;
    if (!on) this.dispatch({ type: 'option-off', at: this.now() });
    else {
      this.dormant = false;
      // Turned on again: introduce the frame again before it loads.
      if (!this.hello) this.dropFrame();
    }
  }

  /** Removes the frame: the next mount makes a new one, introduced again. */
  private dropFrame(): void {
    this.host?.remove();
    this.host = null;
    this.frame = null;
    this.introduced = false;
  }

  /** Gives the event page this page's token; refused, the shelf goes dormant. */
  private introduce(): Promise<boolean> {
    if (this.hello) return this.hello;
    this.lastHello = this.now();
    const hello = this.deps
      .send({ cmd: 'shelfHello', token: this.token })
      .catch(() => null)
      .then((reply) => {
        this.hello = null;
        const ok = (reply as { ok?: boolean } | null)?.ok === true;
        if (!ok) {
          // Refused (the option went off, or Firefox no longer gives access): no shelf for now.
          this.dormant = true;
          this.dispatch({ type: 'option-off', at: this.now() });
          this.dropFrame();
          return false;
        }
        this.dormant = false;
        this.introduced = true;
        if (this.frame && !this.frame.getAttribute('src')) {
          this.frame.src = `${this.deps.frameUrl}#${this.token}`;
        }
        return true;
      });
    this.hello = hello;
    return hello;
  }

  /** The user's drag started here: the event page may credit drops to this tab (and image). */
  private onDragStart(event: Event): void {
    if (!this.on) return;
    if (this.dormant) {
      // Ask again, now and then: the access or the option may be back.
      if (this.hello || this.now() - this.lastHello < HELLO_RETRY_MS) return;
      const report = this.dragReport(event);
      void this.introduce().then((ok) => {
        if (ok) this.sendDragStart(report);
      });
      return;
    }
    this.sendDragStart(this.dragReport(event));
  }

  private sendDragStart(image: DraggedImage | null): void {
    this.dragging = true;
    void this.deps.send({ cmd: 'shelfDragStart', image }).catch(() => undefined);
  }

  /** The drag is over: the event page stops crediting sidebar drops to it shortly after. */
  private onDragEnd(): void {
    this.dispatch({ type: 'dragend', at: this.now() });
    if (!this.dragging) return;
    this.dragging = false;
    void this.deps.send({ cmd: 'shelfDragEnd' }).catch(() => undefined);
  }

  /** The image under the dragstart, kept for the routes; null for a drag of anything else. */
  private dragReport(event: Event): DraggedImage | null {
    const image = draggedImage(event.target);
    if (!image || !(image.currentSrc || image.src)) return null;
    const itemId = this.deps.newId();
    this.keep(itemId, image);
    return {
      itemId,
      url: image.currentSrc || image.src,
      inspection: inspectImage(image, this.doc.baseURI),
    };
  }

  /**
   * The image routes and the screenshot find the element under the item id, as after a menu click
   * (routes.ts inspect): content scripts of one extension share this scope.
   */
  private keep(itemId: string, image: HTMLImageElement): void {
    const scope = globalThis as unknown as {
      saverTargets?: Map<string, Element>;
      saverShown?: Map<string, string>;
    };
    scope.saverTargets ??= new Map();
    scope.saverShown ??= new Map();
    scope.saverTargets.set(itemId, image);
    scope.saverShown.set(itemId, shownKey(image));
    this.kept.push(itemId);
    while (this.kept.length > KEPT_TARGETS) {
      const old = this.kept.shift()!;
      scope.saverTargets.delete(old);
      scope.saverShown.delete(old);
    }
  }

  private onPageDrag(event: DragEvent, type: 'dragenter' | 'dragover'): void {
    if (!this.on || this.dormant) return;
    const types = event.dataTransfer ? [...event.dataTransfer.types] : [];
    const wasHidden = this.state.phase === 'hidden';
    this.dispatch({ type, at: this.now(), types });
    if (this.state.phase === 'hidden') return;
    // The edge is picked when the shelf mounts (dispatch above); a new drag starts narrow.
    const near = reach(
      this.edge,
      event.clientX,
      event.clientY,
      this.win.innerWidth,
      this.win.innerHeight,
    );
    if (wasHidden || near !== this.near) {
      this.near = near;
      this.render();
    }
  }

  private onPageLeave(event: DragEvent): void {
    // Leaving the window: no element gets the drag next (entering the frame sets relatedTarget).
    if (event.relatedTarget !== null) return;
    const { clientX: x, clientY: y } = event;
    if (x <= 0 || y <= 0 || x >= this.win.innerWidth || y >= this.win.innerHeight) {
      this.dispatch({ type: 'leave-window', at: this.now() });
    }
  }

  /** The frame's drag state, relayed by the event page. */
  private onFrame(message: unknown): void {
    if (!isShelfFrameEvent(message)) return;
    const at = this.now();
    const map: Record<ShelfFrameEvent['phase'], ShelfEvent> = {
      over: { type: 'enter-shelf', at },
      leave: { type: 'leave-shelf', at },
      saving: { type: 'shelf-drop', at },
      done: { type: 'settled', at },
    };
    const event = map[message.phase];
    if (event) this.dispatch(event);
  }

  dispatch(event: ShelfEvent): void {
    const before = this.state;
    this.state = nextShelf(this.state, event);
    if (before.phase === 'hidden' && this.state.phase !== 'hidden') this.mount();
    this.render();
    if (visible(this.state) && this.timer === null) {
      this.timer = this.win.setInterval(
        () => this.dispatch({ type: 'tick', at: this.now() }),
        TICK_MS,
      );
    } else if (!visible(this.state) && this.timer !== null) {
      this.win.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private mount(): void {
    if (!this.host) {
      const host = this.doc.createElement('div');
      host.id = SHELF_HOST_ID;
      for (const [name, value] of HOST_STYLE) host.style.setProperty(name, value, 'important');
      const root = host.attachShadow({ mode: 'closed' });
      const style = this.doc.createElement('style');
      style.textContent = STYLE;
      const frame = this.doc.createElement('iframe');
      frame.setAttribute('aria-label', this.deps.label);
      frame.setAttribute('tabindex', '-1');
      frame.setAttribute('scrolling', 'no');
      root.append(style, frame);
      this.host = host;
      this.frame = frame;
      // The event page learns the token from this page's top frame first, then from the frame.
      if (this.introduced) frame.src = `${this.deps.frameUrl}#${this.token}`;
      else void this.introduce();
    }
    if (!this.host.isConnected) this.doc.documentElement.append(this.host);
    // Choose the edge with the shelf out of the way, so it cannot be the element found there.
    const frame = this.frame!;
    frame.classList.remove('on');
    this.edge = pickEdge(
      (x, y) =>
        typeof this.doc.elementFromPoint === 'function' ? this.doc.elementFromPoint(x, y) : null,
      this.win.innerWidth,
      this.win.innerHeight,
    );
  }

  private render(): void {
    const frame = this.frame;
    const host = this.host;
    if (!frame || !host) return;
    const phase = this.state.phase;
    frame.dataset.edge = this.edge;
    // Over the strip, and while it saves and says the result, it stays wide.
    const near = phase === 'shown' || phase === 'ending' ? this.near : phase === 'hidden' ? 0 : 1;
    frame.style.setProperty('--reach', String(near));
    frame.classList.toggle('on', phase !== 'hidden');
    host.dataset.phase = phase;
    host.dataset.reach = String(near);
    host.dataset.edge = this.edge;
  }
}

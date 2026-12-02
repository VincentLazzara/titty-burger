// The save HUD (WP-1.1, WP-2.14): one card per save in a Shadow DOM at the top right of the page,
// so page styles do not apply. States: "Saving…", "Saved" and a failure. An image file that could
// not be saved offers Retry and "Save a screenshot instead". A saved item shows its destination
// and offers Add note, Tags and Collection; a product or auction also shows its listing values,
// with "Unknown" for the values the page did not give and Edit for a correction. The page is not
// changed except for the host element. Buttons react only to trusted (user) events.
// WP-10.11 (ADR-0013 §1): the card works on pages that trap focus and keys, as Amazon's image
// viewer does. Its events stay inside the host; while it shows, capture guards on window keep
// its keys and focus changes from page listeners and put focus back in its text box when page
// script takes it right after the user went there, unless the user moved it (a press on the page,
// Tab, or a frame or another app taking focus). Listeners on one target run in the order they
// were added, so the guards are added once, when the script is injected, and stay (doing nothing
// while no card shows): a page listener added later, as a viewer opened after the first save,
// runs after them. With a modal <dialog> open, the card mounts
// inside the dialog, since the rest of the page is inert under it.
import type { HudState, ImageReply } from '../../acquire/capture';
import type { CollectionChoices, HudCollection, ListingField, SavedInfo } from './types';

export const HOST_ID = 'saver-hud-host';
const SAVED_HIDE_MS = 8_000;
/** How long after the user's last action in the card page script may not take focus from it. */
const FOCUS_HOLD_MS = 1_500;
/** Focus put back at most this often per user action, so the card never fights a page. */
const MAX_RESTORES = 3;

/** Events that stop at the host: page shortcuts and "click outside" handlers never see them. */
const CONTAINED = [
  'keydown',
  'keyup',
  'keypress',
  'beforeinput',
  'input',
  'paste',
  'copy',
  'cut',
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'wheel',
  'focusin',
  'focusout',
] as const;

/** Events the window guard stops before page capture listeners ("click outside", paste
 * blockers, focus traps) see them. The card's own key, click and input handlers are run by the
 * guard (`inside`), since the stopped event no longer reaches them. */
const GUARDED = [
  'keydown',
  'keyup',
  'keypress',
  'beforeinput',
  'input',
  'paste',
  'copy',
  'cut',
  'focus',
  'blur',
  'focusin',
  'focusout',
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
] as const;

/** Event types whose card handlers the guard runs. */
type Handled = 'keydown' | 'click' | 'input';

/** Elements that hold a nested browsing context: focus in them is the user's, in another frame. */
const FRAMES = new Set(['IFRAME', 'FRAME', 'OBJECT', 'EMBED']);
const isFrame = (node: Node | null | undefined) => !!node && FRAMES.has(node.nodeName);

/**
 * The open modal dialog, last in the page, or null. The page outside it is inert and it draws
 * above everything else, so the card must live in it. An engine without modal dialogs (no
 * `showModal`, or no `:modal` selector) takes any open dialog.
 */
export function modalDialog(doc: Document): HTMLElement | null {
  const dialogs = doc.defaultView?.HTMLDialogElement;
  let open: Element[] | null = null;
  if (typeof dialogs?.prototype.showModal === 'function') {
    try {
      open = Array.from(doc.querySelectorAll('dialog:modal'));
    } catch {
      open = null;
    }
  }
  open ??= Array.from(doc.querySelectorAll('dialog[open]'));
  return (open.at(-1) as HTMLElement | undefined) ?? null;
}

export interface HudDeps {
  t(key: string, ...substitutions: string[]): string;
  send<T>(message: Record<string, unknown>): Promise<T>;
  /** True for a user event; tests replace it. */
  trusted?(event: Event): boolean;
}

const FIELD_LABELS: Record<string, string> = {
  current_bid: 'hudFieldCurrentBid',
  bid_count: 'hudFieldBidCount',
  ends_at: 'hudFieldEndsAt',
  starts_at: 'hudFieldStartsAt',
  lot_number: 'hudFieldLotNumber',
  pickup_location: 'hudFieldPickup',
  price: 'hudFieldPrice',
  shop: 'hudFieldShop',
};

const PROBLEM_KEYS: Record<string, string> = {
  challenge: 'hudListingChallenge',
  blocked: 'hudListingBlocked',
  no_access: 'hudListingNoAccess',
  failed: 'hudListingFailed',
};

const CSS = `
:host { all: initial; }
.stack { display: flex; flex-direction: column; gap: 8px; width: 340px; }
.card {
  box-sizing: border-box; padding: 12px 14px; border-radius: 10px;
  background: #fff; color: #1d1d1f; border: 1px solid rgba(0,0,0,.12);
  box-shadow: 0 6px 24px rgba(0,0,0,.18);
  font: 13px/1.4 system-ui, -apple-system, sans-serif;
  max-height: calc(100vh - 32px); overflow: auto;
}
@media (prefers-color-scheme: dark) {
  .card { background: #2c2c2e; color: #f5f5f7; border-color: rgba(255,255,255,.14); }
  textarea, input { background: #1c1c1e; color: inherit; }
}
.head { display: flex; align-items: center; gap: 8px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #8e8e93; flex: none; }
.card[data-phase="saved"] .dot { background: #34c759; }
.card[data-phase="failed"] .dot { background: #ff9f0a; }
.title { margin: 0; font-weight: 600; flex: 1; }
.detail { margin: 6px 0 0; opacity: .8; }
.detail:empty { display: none; }
.actions, .tools { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.actions:empty, .tools:empty, .panel:empty, .fields:empty { display: none; }
.panel { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
button {
  font: inherit; padding: 4px 10px; border-radius: 6px; cursor: pointer;
  border: 1px solid rgba(127,127,127,.4); background: transparent; color: inherit;
}
button.primary { background: #0a84ff; border-color: #0a84ff; color: #fff; }
button.close { border: 0; padding: 2px; line-height: 0; opacity: .6; }
button.link { border: 0; padding: 0 2px; color: #0a84ff; }
button[aria-pressed="true"] { font-weight: 600; }
button[aria-pressed="true"]::before { content: "✓ "; }
textarea, input[type="text"], input[type="search"], input[type="number"],
input[type="datetime-local"] {
  box-sizing: border-box; width: 100%; font: inherit;
  padding: 5px 6px; border-radius: 6px; border: 1px solid rgba(127,127,127,.4);
}
textarea { min-height: 56px; resize: vertical; }
.row { display: flex; gap: 6px; align-items: center; }
.row input { flex: 1; }
.small { margin: 0; opacity: .8; }
.small:empty { display: none; }
.fields { margin: 8px 0 0; display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; }
.field { display: contents; }
.field dt { opacity: .7; }
.field dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.field[data-unknown="true"] .value { font-style: italic; opacity: .7; }
.edited { margin-left: 4px; font-size: 11px; opacity: .7; }
.editor { display: flex; flex-direction: column; gap: 4px; }
.tags { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
.tag { padding: 1px 4px 1px 8px; border-radius: 10px; background: rgba(127,127,127,.18); }
.tag[data-rule="true"] { font-style: italic; }
.choices { display: flex; flex-direction: column; align-items: stretch; max-height: 180px;
  overflow: auto; gap: 2px; }
.choices button { text-align: left; border-color: transparent; }
.choices button:hover { border-color: rgba(127,127,127,.4); }
.choices button[hidden] { display: none; }
label.remember { display: flex; gap: 6px; align-items: center; }
`;

const CLOSE_ICON =
  '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
type Panel = 'note' | 'tags' | 'collection' | null;

interface Card {
  state: HudState;
  panel: Panel;
  /** The listing field being corrected. */
  editing: string | null;
  /** A short result line ("Note saved") or an error. */
  message: string | null;
}

/** "YYYY-MM-DDTHH:MM" in the page's zone, for a datetime-local field. */
function localInput(iso: string | number | null): string {
  if (typeof iso !== 'string') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export class Hud {
  private host: HTMLElement | null = null;
  private stack: HTMLElement | null = null;
  private readonly cards = new Map<string, Card>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Removes the dialog watch; set while the host is mounted. */
  private unwatch: (() => void) | null = null;
  /** The modal dialog the host lives in. */
  private dialog: HTMLElement | null = null;
  /** The card's key, click and input handlers, run by the window guard (which stops the event
   * before them). */
  private readonly handlers = new WeakMap<
    EventTarget,
    Partial<Record<Handled, (event: Event) => void>>
  >();
  /** Event order: the user's last action in the card and outside it, and the restores since. */
  private tick = 0;
  private hold = { tick: 0, at: 0, restores: 0 };
  private outsideTick = 0;

  constructor(
    private readonly doc: Document,
    private readonly deps: HudDeps,
  ) {
    this.guard();
  }

  private trusted(event: Event): boolean {
    return this.deps.trusted ? this.deps.trusted(event) : event.isTrusted;
  }

  private root(): HTMLElement {
    if (this.host && this.stack) {
      this.place();
      return this.stack;
    }
    const host = this.doc.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;display:block';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = this.doc.createElement('style');
    style.textContent = CSS;
    const stack = this.doc.createElement('div');
    stack.className = 'stack';
    shadow.append(style, stack);
    // Keys, input and pointer events in the card are not the page's (bubble phase).
    for (const type of CONTAINED) host.addEventListener(type, (e) => e.stopPropagation());
    this.host = host;
    this.stack = stack;
    this.place();
    this.watchDialogs();
    return stack;
  }

  /** The host goes in the open modal dialog, else on <html>; moving it keeps the cards and focus. */
  private place(): void {
    const host = this.host;
    if (!host) return;
    const dialog = modalDialog(this.doc);
    const parent = dialog ?? this.doc.documentElement;
    if (host.parentNode !== parent) {
      const active = host.shadowRoot?.activeElement as HTMLElement | null | undefined;
      parent.append(host);
      active?.focus({ preventScroll: true });
    }
    if (dialog !== this.dialog) {
      this.dialog?.removeEventListener('close', this.onDialogClose);
      dialog?.addEventListener('close', this.onDialogClose);
      this.dialog = dialog;
    }
  }

  private readonly onDialogClose = () => this.place();

  /**
   * Capture guards on window, added once and never removed, so they run before every page
   * listener on window added after them: while a card shows, they stop its keys and focus
   * changes before page listeners (focus traps, shortcuts) see them. With no card they do
   * nothing.
   */
  private guard(): void {
    const win = this.doc.defaultView;
    if (!win) return;
    const onEvent = (event: Event) => {
      const host = this.host;
      if (!host) return;
      this.tick++;
      const path = event.composedPath();
      if (!path.includes(host)) {
        // A press on the page, or this window losing focus (the user went into a frame, whose
        // presses this window never hears, or to another app): focus is the user's to move.
        if (
          event.type === 'pointerdown' ||
          event.type === 'mousedown' ||
          (event.type === 'blur' && event.target === win)
        ) {
          this.outsideTick = this.tick;
        }
        // A page element losing focus to the card (relatedTarget is the host, retargeted): page
        // focus traps do not hear of it.
        const to = (event as FocusEvent).relatedTarget as Node | null | undefined;
        if ((event.type === 'focusout' || event.type === 'blur') && to && host.contains(to)) {
          event.stopImmediatePropagation();
        }
        return;
      }
      event.stopImmediatePropagation();
      this.inside(event, path);
    };
    for (const type of GUARDED) win.addEventListener(type, onEvent, { capture: true });
  }

  /** While the host is mounted, a dialog opening or closing moves it. */
  private watchDialogs(): void {
    const win = this.doc.defaultView;
    if (this.unwatch || !win) return;
    const observer = new win.MutationObserver(() => this.place());
    observer.observe(this.doc.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    this.unwatch = () => {
      observer.disconnect();
      this.dialog?.removeEventListener('close', this.onDialogClose);
      this.dialog = null;
    };
  }

  /** A guarded event in the card, stopped before the page: run what the card itself does. */
  private inside(event: Event, path: EventTarget[]): void {
    const target = path[0];
    switch (event.type) {
      case 'keydown':
        this.held();
        if ((event as KeyboardEvent).key === 'Tab') this.outsideTick = this.tick;
        this.handlers.get(target)?.keydown?.(event);
        break;
      case 'click':
      case 'input': {
        // The innermost handler, as the card's handlers stop the event there (a click on the
        // close button's icon goes to the button).
        const type = event.type as Handled;
        for (const node of path) {
          if (node === this.host) break;
          const handler = this.handlers.get(node)?.[type];
          if (handler) {
            handler(event);
            break;
          }
        }
        break;
      }
      case 'pointerdown':
      case 'mousedown':
      case 'focusin': {
        this.held();
        const card = path.find((n) => (n as Node).parentNode === this.stack) as
          HTMLElement | undefined;
        if (card?.dataset.item) this.keep(card.dataset.item);
        break;
      }
      case 'focusout':
        this.restoreFocus(
          target as HTMLElement,
          (event as FocusEvent).relatedTarget as Node | null,
        );
        break;
    }
  }

  /** The user acted in the card: page script may not take focus from it for a while. */
  private held(): void {
    this.hold = { tick: this.tick, at: Date.now(), restores: 0 };
  }

  /**
   * Focus left a text box in the card. When page script took it (no user press outside the card
   * or Tab since the user's last action there, and soon after it), it goes back.
   */
  private restoreFocus(from: HTMLElement, to: Node | null): void {
    const host = this.host;
    const win = this.doc.defaultView;
    if (!host || !win || (to && host.contains(to)) || isFrame(to)) return;
    if (from.tagName !== 'TEXTAREA' && from.tagName !== 'INPUT') return;
    const hold = this.hold;
    if (this.outsideTick > hold.tick || Date.now() - hold.at > FOCUS_HOLD_MS) return;
    if (hold.restores >= MAX_RESTORES) return;
    win.setTimeout(() => {
      if (!from.isConnected || this.outsideTick > hold.tick || hold !== this.hold) return;
      if (host.shadowRoot?.activeElement === from || (!to && !this.doc.hasFocus())) return;
      if (isFrame(this.doc.activeElement)) return;
      hold.restores++;
      from.focus({ preventScroll: true });
    }, 0);
  }

  private cardElement(itemId: string): HTMLElement {
    const stack = this.root();
    let card = stack.querySelector<HTMLElement>(`[data-item="${CSS_ESCAPE(itemId)}"]`);
    if (!card) {
      card = this.doc.createElement('section');
      card.className = 'card';
      card.dataset.item = itemId;
      card.setAttribute('role', 'status');
      card.setAttribute('aria-live', 'polite');
      card.addEventListener('pointerenter', () => this.keep(itemId));
      card.addEventListener('focusin', () => this.keep(itemId));
      stack.append(card);
    }
    return card;
  }

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: { className?: string; text?: string; action?: string } = {},
  ): HTMLElementTagNameMap[K] {
    const el = this.doc.createElement(tag);
    if (props.className) el.className = props.className;
    if (props.text !== undefined) el.textContent = props.text;
    if (props.action) el.dataset.action = props.action;
    return el;
  }

  private button(text: string, action: string, onClick: () => void, className?: string) {
    const b = this.el('button', { text, action, className });
    b.type = 'button';
    this.on(b, 'click', (event) => {
      if (!this.trusted(event)) return;
      event.stopPropagation();
      onClick();
    });
    return b;
  }

  /** A card handler: a listener, and the guard's copy for when it stops the event first. */
  private on(el: HTMLElement, type: Handled, handler: (event: Event) => void): void {
    el.addEventListener(type, handler);
    this.handlers.set(el, { ...this.handlers.get(el), [type]: handler });
  }

  /** Enter in a field runs `onEnter` (user key presses only). */
  private onEnter(input: HTMLElement, onEnter: () => void): void {
    const handle = (event: Event) => {
      if ((event as KeyboardEvent).key !== 'Enter' || !this.trusted(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onEnter();
    };
    this.on(input, 'keydown', handle);
  }

  show(state: HudState): void {
    const prev = this.cards.get(state.itemId);
    const problem = prev?.state.saved?.listing?.problem;
    if (state.saved?.listing && !state.saved.listing.problem && problem) {
      state = { ...state, saved: { ...state.saved, listing: { ...state.saved.listing, problem } } };
    }
    const saved = state.phase === 'saved';
    this.cards.set(state.itemId, {
      state,
      panel: !saved
        ? null
        : prev?.state.phase === 'saved'
          ? prev.panel
          : state.saved?.openPicker
            ? 'collection'
            : null,
      editing: saved && prev?.state.phase === 'saved' ? prev.editing : null,
      message: null,
    });
    this.render(state.itemId);
  }

  private render(itemId: string, focus?: string): void {
    const entry = this.cards.get(itemId);
    if (!entry) return;
    const { t } = this.deps;
    const { state } = entry;
    const card = this.cardElement(itemId);
    card.dataset.phase = state.phase;
    card.dataset.screenshot = String(!!state.screenshot);
    if (state.saved) card.dataset.type = state.saved.type;
    const head = this.el('div', { className: 'head' });
    const title = state.titleKey
      ? t(state.titleKey)
      : state.phase === 'saving'
        ? t('hudSaving')
        : state.phase === 'saved'
          ? t(state.screenshot ? 'hudSavedScreenshot' : 'hudSaved')
          : t('hudFailed');
    const close = this.el('button', { className: 'close', action: 'close' });
    close.type = 'button';
    close.setAttribute('aria-label', t('hudClose'));
    close.innerHTML = CLOSE_ICON;
    this.on(close, 'click', (event) => {
      if (this.trusted(event)) this.remove(itemId);
    });
    head.append(
      this.el('span', { className: 'dot' }),
      this.el('p', { className: 'title', text: title }),
      close,
    );
    const detail = this.el('p', { className: 'detail', text: this.detail(state) });
    const actions = this.el('div', { className: 'actions' });
    const fields = this.el('dl', { className: 'fields' });
    const tools = this.el('div', { className: 'tools' });
    const panel = this.el('div', { className: 'panel' });
    if (state.phase === 'failed') {
      if (state.canRetry !== false) {
        actions.append(this.button(t('hudRetry'), 'retry', () => void this.retry(itemId)));
      }
      if (state.canScreenshot) {
        actions.append(
          this.button(
            t('hudScreenshot'),
            'screenshot',
            () => void this.screenshot(itemId),
            'primary',
          ),
        );
      }
    } else if (state.phase === 'saved') {
      const info = state.saved;
      for (const field of info?.listing?.fields ?? []) fields.append(this.field(entry, field));
      if (!info || info.canNote) {
        tools.append(this.button(t('hudAddNote'), 'add-note', () => this.open(itemId, 'note')));
      }
      if (info) {
        tools.append(this.button(t('hudTags'), 'tags', () => this.open(itemId, 'tags')));
        tools.append(
          this.button(t('hudCollection'), 'collection', () => this.open(itemId, 'collection')),
        );
      }
      this.panel(entry, panel);
    }
    card.replaceChildren(head, detail, actions, fields, tools, panel);
    if (focus) card.querySelector<HTMLElement>(focus)?.focus();
    this.clearTimer(itemId);
    if (state.phase === 'saved' && !entry.panel && !entry.editing) this.hideLater(itemId);
  }

  private detail(state: HudState): string {
    const { t } = this.deps;
    if (state.phase === 'saving') {
      return state.asking?.length ? t('hudAsking', state.asking.join(', ')) : '';
    }
    if (state.phase === 'failed') {
      const lines: string[] = [];
      if (state.detailKey) lines.push(t(state.detailKey));
      else if (state.deniedHost) lines.push(t('hudDenied', state.deniedHost));
      else if (state.canRetry === false) lines.push(t('hudTryFromMenu'));
      else lines.push(t('hudFailedDetail'));
      if (state.screenshotFailed) lines.push(t('hudScreenshotFailed'));
      return lines.join(' ');
    }
    const info = state.saved;
    if (!info) return '';
    const lines = [info.collection ? t('hudInCollection', info.collection.name) : t('hudInInbox')];
    if (info.detailKey) lines.push(t(info.detailKey));
    const problem = info.listing?.problem;
    if (problem) lines.push(t(PROBLEM_KEYS[problem] ?? 'hudListingFailed'));
    return lines.join(' ');
  }

  // -- listing values ---------------------------------------------------------------------

  private format(field: ListingField): string {
    const { t } = this.deps;
    const v = field.value;
    if (v === null || v === '') return t('hudUnknown');
    if (field.type === 'money') {
      const n = Number(v);
      if (field.currency) {
        try {
          return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency: field.currency,
          }).format(n);
        } catch {
          return `${n} ${field.currency}`;
        }
      }
      return `${new Intl.NumberFormat().format(n)} ${t('hudCurrencyUnknown')}`;
    }
    if (field.type === 'time') {
      const d = new Date(String(v));
      if (Number.isNaN(d.getTime())) return String(v);
      const text = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(d);
      return field.tzAssumed ? `${text} ${t('hudTzAssumed')}` : text;
    }
    return String(v);
  }

  private field(entry: Card, field: ListingField): HTMLElement {
    const { t } = this.deps;
    const itemId = entry.state.itemId;
    const label = t(FIELD_LABELS[field.key] ?? field.key);
    const row = this.el('div', { className: 'field' });
    row.dataset.field = field.key;
    row.dataset.unknown = String(field.value === null || field.value === '');
    row.dataset.edited = String(!!field.edited);
    const dd = this.el('dd');
    if (entry.editing === field.key) {
      dd.append(this.editor(entry, field, label));
    } else {
      dd.append(this.el('span', { className: 'value', text: this.format(field) }));
      if (field.edited) dd.append(this.el('span', { className: 'edited', text: t('hudEdited') }));
      const edit = this.button(
        t('hudEdit'),
        'edit-field',
        () => {
          entry.editing = field.key;
          entry.message = null;
          this.render(itemId, '[data-role="field-input"]');
        },
        'link',
      );
      edit.dataset.field = field.key;
      edit.setAttribute('aria-label', t('hudEditField', label));
      dd.append(edit);
    }
    row.append(this.el('dt', { text: label }), dd);
    return row;
  }

  private editor(entry: Card, field: ListingField, label: string): HTMLElement {
    const { t } = this.deps;
    const itemId = entry.state.itemId;
    const box = this.el('div', { className: 'editor' });
    const input = this.el('input');
    input.dataset.role = 'field-input';
    input.setAttribute('aria-label', label);
    if (field.type === 'time') {
      input.type = 'datetime-local';
      input.value = localInput(field.value);
    } else if (field.type === 'money' || field.type === 'int') {
      input.type = 'number';
      input.min = '0';
      input.step = field.type === 'int' ? '1' : '0.01';
      input.value = field.value === null ? '' : String(field.value);
    } else {
      input.type = 'text';
      input.value = field.value === null ? '' : String(field.value);
    }
    const error = this.el('p', { className: 'small', text: entry.message ?? '' });
    const save = async () => {
      const raw = input.value.trim();
      let value: string | number | null;
      if (field.type === 'time') {
        const d = raw ? new Date(raw) : null;
        value = d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
      } else if (field.type === 'money' || field.type === 'int') {
        const n = raw === '' ? NaN : Number(raw);
        value = Number.isFinite(n) && n >= 0 ? n : null;
      } else {
        value = raw || null;
      }
      if (value === null) {
        error.textContent = t('hudCorrectFailed');
        return;
      }
      const reply = await this.request<SavedInfo>({
        cmd: 'hudCorrect',
        itemId,
        key: field.key,
        value,
      });
      if (!reply.ok) {
        error.textContent = t('hudCorrectFailed');
        return;
      }
      entry.editing = null;
      this.update(itemId, reply.value);
    };
    this.onEnter(input, () => void save());
    const buttons = this.el('div', { className: 'row' });
    buttons.append(
      this.button(t('hudSave'), 'save-field', () => void save(), 'primary'),
      this.button(t('hudCancel'), 'cancel-field', () => {
        entry.editing = null;
        this.render(itemId);
      }),
    );
    box.append(input, buttons, error);
    return box;
  }

  // -- note, tags, collection -------------------------------------------------------------

  private open(itemId: string, panel: Exclude<Panel, null>): void {
    const entry = this.cards.get(itemId);
    if (!entry) return;
    entry.panel = entry.panel === panel ? null : panel;
    entry.message = null;
    const focus =
      panel === 'note'
        ? 'textarea'
        : panel === 'tags'
          ? '[data-role="tag-input"]'
          : '[data-role="collection-filter"]';
    this.render(itemId, entry.panel ? focus : undefined);
  }

  /** A reply with the item's new view: keep the card, close the panel. */
  private update(itemId: string, info: SavedInfo | null, message: string | null = null): void {
    const entry = this.cards.get(itemId);
    if (!entry) return;
    if (info && entry.state.saved) {
      const problem = entry.state.saved.listing?.problem ?? null;
      const listing = info.listing ? { ...info.listing, problem } : info.listing;
      entry.state = {
        ...entry.state,
        saved: { ...info, listing, detailKey: entry.state.saved.detailKey },
      };
    }
    entry.panel = null;
    entry.message = message;
    this.render(itemId);
  }

  private panel(entry: Card, box: HTMLElement): void {
    if (entry.message && !entry.panel) {
      box.append(this.el('p', { className: 'small', text: entry.message }));
      return;
    }
    if (entry.panel === 'note') this.notePanel(entry, box);
    else if (entry.panel === 'tags') this.tagsPanel(entry, box);
    else if (entry.panel === 'collection') this.collectionPanel(entry, box);
    else if (entry.state.saved && entry.state.saved.tags.length) {
      const tags = entry.state.saved.tags.map((g) => g.tag).join(', ');
      box.append(this.el('p', { className: 'small', text: tags }));
    }
  }

  private notePanel(entry: Card, box: HTMLElement): void {
    const { t } = this.deps;
    const itemId = entry.state.itemId;
    const field = this.el('textarea');
    field.setAttribute('aria-label', t('hudNoteLabel'));
    field.placeholder = t('hudNoteLabel');
    field.value = entry.state.saved?.note ?? '';
    const status = this.el('p', { className: 'small' });
    const save = this.button(t('hudSaveNote'), 'save-note', () => void submit(), 'primary');
    this.on(field, 'input', () => {
      if (status.dataset.empty) {
        status.textContent = '';
        delete status.dataset.empty;
      }
    });
    const submit = async () => {
      const body = field.value;
      if (!body.trim()) {
        status.textContent = t('hudNoteEmpty');
        status.dataset.empty = 'true';
        field.focus();
        return;
      }
      save.disabled = true;
      const reply = await this.request<SavedInfo>({ cmd: 'hudNote', itemId, body });
      save.disabled = false;
      if (reply.ok) this.update(itemId, reply.value, t('hudNoteSaved'));
      else status.textContent = t('hudNoteFailed');
    };
    box.append(field, save, status);
  }

  private tagsPanel(entry: Card, box: HTMLElement): void {
    const { t } = this.deps;
    const itemId = entry.state.itemId;
    const status = this.el('p', { className: 'small' });
    const change = async (tag: string, remove: boolean) => {
      const reply = await this.request<SavedInfo>({ cmd: 'hudTag', itemId, tag, remove });
      if (!reply.ok) {
        status.textContent = t('hudTagFailed');
        return;
      }
      if (entry.state.saved)
        entry.state = { ...entry.state, saved: { ...entry.state.saved, tags: reply.value.tags } };
      this.render(itemId, '[data-role="tag-input"]');
    };
    const list = this.el('ul', { className: 'tags' });
    for (const tag of entry.state.saved?.tags ?? []) {
      const li = this.el('li', { className: 'tag', text: tag.tag });
      li.dataset.rule = String(tag.rule);
      if (tag.rule) li.title = t('hudRuleTag');
      const remove = this.button('×', 'remove-tag', () => void change(tag.tag, true), 'link');
      remove.dataset.tag = tag.tag;
      remove.setAttribute('aria-label', t('hudRemoveTag', tag.tag));
      li.append(remove);
      list.append(li);
    }
    const input = this.el('input');
    input.type = 'text';
    input.dataset.role = 'tag-input';
    input.placeholder = t('hudTagLabel');
    input.setAttribute('aria-label', t('hudTagLabel'));
    const add = () => {
      if (input.value.trim()) void change(input.value, false);
    };
    this.onEnter(input, add);
    const row = this.el('div', { className: 'row' });
    row.append(input, this.button(t('hudAddTag'), 'add-tag', add));
    box.append(list, row, status);
  }

  private collectionPanel(entry: Card, box: HTMLElement): void {
    const { t } = this.deps;
    const itemId = entry.state.itemId;
    const current = entry.state.saved?.collection?.id ?? '';
    const filter = this.el('input');
    filter.type = 'search';
    filter.dataset.role = 'collection-filter';
    filter.placeholder = t('hudFindCollection');
    filter.setAttribute('aria-label', t('hudFindCollection'));
    const choices = this.el('div', { className: 'choices' });
    const status = this.el('p', { className: 'small' });
    const remember = this.el('input');
    remember.type = 'checkbox';
    remember.dataset.role = 'remember';
    const label = this.el('label', { className: 'remember' });
    label.append(remember, this.doc.createTextNode(t('hudRemember')));
    const pick = async (collectionId: string | null) => {
      const reply = await this.request<SavedInfo>({
        cmd: 'hudMove',
        itemId,
        collectionId,
        remember: remember.checked,
      });
      if (reply.ok) this.update(itemId, reply.value);
      else status.textContent = t('hudMoveFailed');
    };
    const option = (c: HudCollection | null) => {
      const b = this.button(
        c ? c.name : t('hudInbox'),
        'pick-collection',
        () => void pick(c?.id ?? null),
      );
      b.dataset.collection = c?.id ?? '';
      b.setAttribute('aria-pressed', String((c?.id ?? '') === current));
      return b;
    };
    const apply = () => {
      const q = filter.value.trim().toLowerCase();
      let shown = 0;
      for (const b of choices.querySelectorAll<HTMLButtonElement>('button')) {
        b.hidden = !!q && !(b.textContent ?? '').toLowerCase().includes(q);
        if (!b.hidden) shown++;
      }
      status.textContent = shown ? '' : t('hudNoMatch');
    };
    this.on(filter, 'input', apply);
    box.append(filter, choices, label, status);
    void this.request<CollectionChoices>({ cmd: 'hudCollections' }).then((reply) => {
      if (!reply.ok) {
        status.textContent = t('hudMoveFailed');
        return;
      }
      const { remembered, recent, all } = reply.value;
      const listed = new Set<string>();
      const ordered: HudCollection[] = [];
      for (const c of [...(remembered ? [remembered] : []), ...recent, ...all]) {
        if (!listed.has(c.id)) {
          listed.add(c.id);
          ordered.push(c);
        }
      }
      choices.replaceChildren(option(null), ...ordered.map(option));
      if (!all.length) status.textContent = t('hudNoCollections');
      else apply();
    });
  }

  // -- image file -------------------------------------------------------------------------

  private async request<T>(message: Record<string, unknown>): Promise<Reply<T>> {
    try {
      return await this.deps.send<Reply<T>>(message);
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }

  private async retry(itemId: string): Promise<void> {
    this.show({ itemId, phase: 'saving' });
    const reply = await this.request<ImageReply>({ cmd: 'imageRetry', itemId });
    this.show(reply.ok ? reply.value : { itemId, phase: 'failed', canScreenshot: false });
  }

  /** The HUD hides while Firefox captures the tab, so it is not in the screenshot. */
  private async screenshot(itemId: string): Promise<void> {
    const host = this.host;
    if (host) host.style.visibility = 'hidden';
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const reply = await this.request<ImageReply>({ cmd: 'imageScreenshot', itemId });
    if (host) host.style.visibility = '';
    this.show(
      reply.ok
        ? reply.value
        : { itemId, phase: 'failed', canScreenshot: false, screenshotFailed: true },
    );
  }

  // -- lifetime ---------------------------------------------------------------------------

  private keep(itemId: string): void {
    this.clearTimer(itemId);
  }

  private clearTimer(itemId: string): void {
    const timer = this.timers.get(itemId);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(itemId);
  }

  private hideLater(itemId: string): void {
    this.clearTimer(itemId);
    this.timers.set(
      itemId,
      setTimeout(() => {
        const card = this.stack?.querySelector<HTMLElement>(`[data-item="${CSS_ESCAPE(itemId)}"]`);
        const active = (card?.getRootNode() as ShadowRoot | undefined)?.activeElement ?? null;
        if (card && !card.matches(':hover') && !card.contains(active)) {
          this.remove(itemId);
        }
      }, SAVED_HIDE_MS),
    );
  }

  private remove(itemId: string): void {
    this.clearTimer(itemId);
    this.cards.delete(itemId);
    this.stack?.querySelector(`[data-item="${CSS_ESCAPE(itemId)}"]`)?.remove();
    if (this.stack && !this.stack.children.length) {
      this.unwatch?.();
      this.unwatch = null;
      this.host?.remove();
      this.host = null;
      this.stack = null;
    }
  }
}

/** Item ids are UUIDs; anything else is dropped from the selector. */
function CSS_ESCAPE(value: string): string {
  return value.replace(/[^0-9a-f-]/gi, '');
}

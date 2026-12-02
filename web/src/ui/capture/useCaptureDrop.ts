// Window-wide paste and drop (R-51, 07 §4.10; contract C15). Mounted on Home (collectionId null)
// and on a collection's page:
// - files dragged over the window show a full-pane overlay, "Drop to save to Home" or "to
//   Lisbon trip" over the collection's wash; dropped, they save at once (images as `image`, other
//   files as `file`); links dragged in from another window save as bookmarks, one each;
// - a paste outside a text field saves its files or images at once, saves text that is only links
//   (a lone URL, several, or a title line and its URL; captureLinks) as bookmarks, and opens the
//   capture bar with any other text (CAPTURE_TEXT_EVENT).
// Drags that start inside the library (a card's image) are not captures and show no overlay.
import { useEffect, useRef } from 'react';
import {
  captureLinks,
  fileInputs,
  linkInputs,
  uriListLinks,
  type CaptureInput,
} from '@/data/capture';
import { t } from '@/messages/t';
import { useCollectionLook } from '@/ui/look/identity';
import { CAPTURE_TEXT_EVENT, type CaptureTextDetail } from './CaptureBar';
import { useCapture } from './useCapture';
import '@/styles/capture.css';

export interface CaptureDropOptions {
  collectionId: string | null;
  /** Saves what was dropped or pasted. */
  save(inputs: CaptureInput[]): void;
  /** The overlay's title: "Drop to save to Home" or "to <collection>". */
  label(): string;
  /** A CSS background for the overlay's frame (the collection's wash), or null. */
  wash(): string | null;
  /** The element the overlay covers; the window when there is none. */
  pane?(): Element | null;
}

const DROP_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>';
const FADE_MS = 240;

/** A field the user types in, or a dialog: its paste is its own. */
function editable(target: EventTarget | null): boolean {
  if (!target || !(target as Element).closest) return false;
  return Boolean(
    (target as Element).closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="dialog"], [role="alertdialog"]',
    ),
  );
}

const carries = (e: DragEvent) => {
  const list = Array.from(e.dataTransfer?.types ?? []);
  return list.includes('Files') || list.includes('text/uri-list');
};

/** Installs the listeners on `win`; returns the function that removes them and the overlay. */
export function installCaptureDrop(win: Window, options: CaptureDropOptions): () => void {
  const doc = win.document;
  let depth = 0;
  let inside = false;
  let overlay: HTMLDivElement | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const place = (el: HTMLElement) => {
    const r = options.pane?.()?.getBoundingClientRect();
    const box =
      r && r.width > 0 && r.height > 0
        ? r
        : { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
    el.style.left = `${box.left}px`;
    el.style.top = `${box.top}px`;
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
  };

  const build = (): HTMLDivElement => {
    const el = doc.createElement('div');
    el.className = 'capture-drop';
    el.dataset.captureDrop = '';
    el.dataset.on = 'false';
    el.setAttribute('role', 'status');
    const frame = doc.createElement('div');
    frame.className = 'capture-drop-frame';
    const card = doc.createElement('div');
    card.className = 'capture-drop-card';
    const icon = doc.createElement('span');
    icon.className = 'capture-drop-icon';
    icon.innerHTML = DROP_ICON;
    const title = doc.createElement('div');
    title.className = 'capture-drop-title';
    const hint = doc.createElement('div');
    hint.className = 'capture-drop-hint';
    card.append(icon, title, hint);
    el.append(frame, card);
    doc.body.append(el);
    return el;
  };

  const show = () => {
    clearTimeout(hideTimer);
    const el = (overlay ??= build());
    const frame = el.children[0] as HTMLElement;
    const card = el.children[1] as HTMLElement;
    const wash = options.wash();
    if (wash) frame.style.setProperty('--capture-wash', wash);
    else frame.style.removeProperty('--capture-wash');
    card.children[1].textContent = options.label();
    card.children[2].textContent = t('capture.dropHint');
    place(el);
    win.requestAnimationFrame(() => (el.dataset.on = 'true'));
  };

  const hide = () => {
    depth = 0;
    const el = overlay;
    if (!el) return;
    el.dataset.on = 'false';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      el.remove();
      if (overlay === el) overlay = null;
    }, FADE_MS);
  };

  /** Hides the overlay while the pointer is over a place that is not the library; depth stays. */
  const conceal = () => {
    if (overlay) overlay.dataset.on = 'false';
  };

  const onDragStart = () => (inside = true);
  const onDragEnd = () => {
    inside = false;
    hide();
  };
  // A drop another handler took (the notebook's editor inserts a picture and cancels it) is its
  // own, and a field, a dialog (the item overlay, the stack sheet) or the notebook is not the
  // library: nothing dropped there becomes a new item. The window listener runs last (bubble).
  const elsewhere = (e: DragEvent) =>
    editable(e.target) || Boolean((e.target as Element | null)?.closest?.('[data-notebook]'));
  const onDragEnter = (e: DragEvent) => {
    if (inside || !carries(e)) return;
    depth += 1;
    if (e.defaultPrevented || elsewhere(e)) return conceal();
    e.preventDefault();
    show();
  };
  const onDragOver = (e: DragEvent) => {
    if (inside || !carries(e)) return;
    if (e.defaultPrevented) return conceal();
    // Cancelled even where nothing saves, so the browser never opens the file in place of the app.
    e.preventDefault();
    if (elsewhere(e)) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      return conceal();
    }
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (overlay?.dataset.on !== 'true') show();
  };
  const onDragLeave = (e: DragEvent) => {
    if (inside || !carries(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) hide();
  };
  const onDrop = (e: DragEvent) => {
    if (inside || !carries(e)) return;
    const taken = e.defaultPrevented;
    e.preventDefault();
    hide();
    if (taken || elsewhere(e)) return;
    const files = e.dataTransfer?.files;
    if (files && files.length) return options.save(fileInputs(files));
    // Every link dropped together is a bookmark, not just the first (AU-6).
    const links = uriListLinks(e.dataTransfer?.getData('text/uri-list') ?? '');
    if (links.length) options.save(linkInputs(links));
  };
  const onPaste = (e: ClipboardEvent) => {
    if (e.defaultPrevented || editable(e.target) || editable(doc.activeElement)) return;
    const data = e.clipboardData;
    if (!data) return;
    if (data.files && data.files.length) {
      e.preventDefault();
      return options.save(fileInputs(data.files));
    }
    const text = data.getData('text/plain');
    if (!text.trim()) return;
    e.preventDefault();
    const links = captureLinks(text);
    if (links) return options.save(linkInputs(links));
    const detail: CaptureTextDetail = { collectionId: options.collectionId, text };
    win.dispatchEvent(new CustomEvent(CAPTURE_TEXT_EVENT, { detail, cancelable: true }));
  };

  const listeners: [string, EventListener][] = [
    ['dragstart', onDragStart],
    ['dragend', onDragEnd],
    ['dragenter', onDragEnter as EventListener],
    ['dragover', onDragOver as EventListener],
    ['dragleave', onDragLeave as EventListener],
    ['drop', onDrop as EventListener],
    ['paste', onPaste as EventListener],
  ];
  for (const [name, fn] of listeners) win.addEventListener(name, fn);
  return () => {
    for (const [name, fn] of listeners) win.removeEventListener(name, fn);
    clearTimeout(hideTimer);
    overlay?.remove();
    overlay = null;
  };
}

/** The pane the overlay covers: the library's main area (07 §4.10 "full-pane"). */
const mainPane = () =>
  document.querySelector('[data-capture-pane]') ?? document.querySelector('main');

export function useCaptureDrop(collectionId: string | null): void {
  const { run, where } = useCapture(collectionId);
  const look = useCollectionLook(collectionId);
  const latest = useRef({ run, where, wash: look?.washCss ?? null });
  latest.current = { run, where, wash: look?.washCss ?? null };

  useEffect(
    () =>
      installCaptureDrop(window, {
        collectionId,
        save: (inputs) => void latest.current.run(inputs, { undoable: true }),
        label: () =>
          latest.current.where
            ? t('capture.dropTo', { name: latest.current.where })
            : t('capture.dropHome'),
        wash: () => latest.current.wash,
        pane: mainPane,
      }),
    [collectionId],
  );
}

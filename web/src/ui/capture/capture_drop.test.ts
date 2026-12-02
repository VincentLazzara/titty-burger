// @vitest-environment jsdom
// vitest:web_capture (WP-10.28, R-51, 07 §4.10), window-wide paste and drop: files dragged over the
// window show the overlay named for Home or the collection and save on drop; a drag that starts
// in the library is not a capture; a paste outside a field saves files and a lone URL and opens the
// bar with other text; a paste inside a field is the field's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureInput } from '@/data/capture';
import { CAPTURE_TEXT_EVENT } from './CaptureBar';
import { installCaptureDrop } from './useCaptureDrop';

const pdf = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' });

function fire(name: string, data: Record<string, unknown>, target: EventTarget = window) {
  const event = new Event(name, { bubbles: true, cancelable: true });
  for (const [k, v] of Object.entries(data)) Object.defineProperty(event, k, { value: v });
  target.dispatchEvent(event);
  return event;
}

const transfer = (files: File[], types = ['Files'], uri = '') => ({
  types,
  files: Object.assign([...files], { item: (i: number) => files[i] }),
  getData: (type: string) => (type === 'text/uri-list' ? uri : ''),
  dropEffect: 'none',
});
const clipboard = (files: File[], text = '') => ({
  files: Object.assign([...files], { item: (i: number) => files[i] }),
  getData: (type: string) => (type === 'text/plain' ? text : ''),
});

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  document.body.innerHTML = '';
});

function install(collectionId: string | null = null) {
  const saved: CaptureInput[][] = [];
  stop = installCaptureDrop(window, {
    collectionId,
    save: (inputs) => saved.push(inputs),
    label: () => (collectionId ? 'Drop to save to Lisbon trip' : 'Drop to save to Home'),
    wash: () => null,
  });
  return saved;
}

const overlay = () => document.querySelector<HTMLElement>('[data-capture-drop]');

describe('drop', () => {
  it('shows the overlay for files and saves them on drop', () => {
    const saved = install('trip');
    const enter = fire('dragenter', { dataTransfer: transfer([pdf]) });
    expect(enter.defaultPrevented).toBe(true);
    expect(overlay()?.textContent).toContain('Drop to save to Lisbon trip');
    const drop = fire('drop', { dataTransfer: transfer([pdf]) });
    expect(drop.defaultPrevented).toBe(true);
    expect(saved).toEqual([[{ kind: 'file', file: pdf, name: 'a.pdf' }]]);
    expect(overlay()?.dataset.on).toBe('false');
  });

  it('saves a link dragged in from another window as a bookmark', () => {
    const saved = install();
    fire('dragenter', { dataTransfer: transfer([], ['text/uri-list'], 'https://example.com/x') });
    fire('drop', { dataTransfer: transfer([], ['text/uri-list'], 'https://example.com/x\r\n') });
    expect(saved).toEqual([[{ kind: 'url', url: 'https://example.com/x' }]]);
  });

  it('saves every link dropped together, not only the first (AU-6)', () => {
    const saved = install();
    const list = '# two tabs\r\nhttps://example.com/x\r\nhttps://example.org/y\r\n';
    fire('dragenter', { dataTransfer: transfer([], ['text/uri-list'], list) });
    fire('drop', { dataTransfer: transfer([], ['text/uri-list'], list) });
    expect(saved).toEqual([
      [
        { kind: 'url', url: 'https://example.com/x' },
        { kind: 'url', url: 'https://example.org/y' },
      ],
    ]);
  });

  it('leaves drags that start in the library alone', () => {
    const saved = install();
    fire('dragstart', {});
    const enter = fire('dragenter', { dataTransfer: transfer([pdf]) });
    expect(enter.defaultPrevented).toBe(false);
    expect(overlay()).toBeNull();
    fire('drop', { dataTransfer: transfer([pdf]) });
    expect(saved).toEqual([]);
  });

  it('leaves a drop the notebook took alone: a picture in a note is not also a new item', () => {
    const saved = install();
    document.body.innerHTML =
      '<div data-notebook="overlay"><div contenteditable="true"><p></p></div></div>';
    const editor = document.querySelector('[contenteditable]')!;
    // ProseMirror cancels dragover and drop itself; the event then bubbles to the window.
    const take = (e: Event) => e.preventDefault();
    for (const name of ['dragenter', 'dragover', 'drop']) editor.addEventListener(name, take);
    fire('dragenter', { dataTransfer: transfer([pdf]) }, editor);
    fire('dragover', { dataTransfer: transfer([pdf]) }, editor);
    expect(overlay()).toBeNull();
    fire('drop', { dataTransfer: transfer([pdf]) }, editor);
    expect(saved).toEqual([]);
  });

  it('saves nothing dropped on a dialog (the item overlay, the stack sheet), and keeps the page', () => {
    const saved = install();
    document.body.innerHTML = '<div role="dialog"><p>Lamp</p></div>';
    const inDialog = document.querySelector('p')!;
    fire('dragenter', { dataTransfer: transfer([pdf]) }, inDialog);
    const over = fire('dragover', { dataTransfer: transfer([pdf]) }, inDialog);
    expect(overlay()).toBeNull();
    // Cancelled anyway, so the browser does not open the file in place of the app.
    expect(over.defaultPrevented).toBe(true);
    const drop = fire('drop', { dataTransfer: transfer([pdf]) }, inDialog);
    expect(drop.defaultPrevented).toBe(true);
    expect(saved).toEqual([]);
  });
});

describe('paste outside a field', () => {
  it('saves pasted files and a lone URL, and opens the bar with other text', () => {
    const saved = install();
    fire('paste', { clipboardData: clipboard([pdf]) });
    fire('paste', { clipboardData: clipboard([], ' https://example.com/lamp ') });
    expect(saved).toEqual([
      [{ kind: 'file', file: pdf, name: 'a.pdf' }],
      [{ kind: 'url', url: 'https://example.com/lamp' }],
    ]);
    const opened = vi.fn();
    window.addEventListener(CAPTURE_TEXT_EVENT, opened);
    fire('paste', { clipboardData: clipboard([], 'a thought') });
    expect(opened.mock.calls[0][0].detail).toEqual({ collectionId: null, text: 'a thought' });
    window.removeEventListener(CAPTURE_TEXT_EVENT, opened);
  });

  it('saves several links, or a title and its link, as bookmarks (AU-6)', () => {
    const saved = install();
    fire('paste', {
      clipboardData: clipboard([], 'https://example.com/one\nhttps://example.org/two\n'),
    });
    fire('paste', { clipboardData: clipboard([], 'Great lamp\nhttps://example.com/lamp') });
    expect(saved).toEqual([
      [
        { kind: 'url', url: 'https://example.com/one' },
        { kind: 'url', url: 'https://example.org/two' },
      ],
      [{ kind: 'url', url: 'https://example.com/lamp', title: 'Great lamp' }],
    ]);
  });

  it('is the field’s own inside a text field', () => {
    const saved = install();
    const input = document.createElement('input');
    document.body.append(input);
    const paste = fire('paste', { clipboardData: clipboard([pdf]) }, input);
    expect(paste.defaultPrevented).toBe(false);
    expect(saved).toEqual([]);
  });
});

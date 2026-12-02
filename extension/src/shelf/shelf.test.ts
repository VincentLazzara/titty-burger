// vitest:drop_shelf_frame (WP-10.61): the shelf's own page, in its frame. It takes the drop
// (preventDefault on its own dragover), reads files and data in its own document, sends one
// shelfDrop with its token, and says "Sent to Saver" only when every save succeeded; it reports
// its drag state for the content script.
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { DropResult } from '../background/drops';
import { ShelfFrame, resultKey } from './shelf';

const TOKEN = '0199d000-0000-7000-8000-0000000000aa';

function setup(reply: unknown = { ok: true, value: [{ ok: true }] }) {
  const dom = new JSDOM(
    '<!doctype html><body><div id="shelf" data-phase="shown"><span id="label"></span></div></body>',
    { url: 'moz-extension://uuid/shelf/shelf.html#' + TOKEN },
  );
  const doc = dom.window.document;
  const sent: Record<string, unknown>[] = [];
  let now = 0;
  const frame = new ShelfFrame(doc, TOKEN, {
    send: async (m) => {
      sent.push(m);
      return m.cmd === 'shelfDrop' ? reply : null;
    },
    t: (key) => key,
    now: () => now,
  });
  frame.start();
  const fire = (type: string, dataTransfer: unknown) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    Object.defineProperty(event, 'relatedTarget', { value: null });
    doc.body.dispatchEvent(event);
    return event;
  };
  const dt = (data: Record<string, string>, files: File[] = []) => ({
    types: [...Object.keys(data), ...(files.length ? ['Files'] : [])],
    files,
    dropEffect: 'none',
    getData: (type: string) => data[type] ?? '',
  });
  return {
    dom,
    doc,
    sent,
    fire,
    dt,
    frame,
    label: () => doc.getElementById('label')!.textContent,
    phase: () => doc.getElementById('shelf')!.dataset.phase,
    advance: (ms: number) => (now += ms),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the shelf frame', () => {
  it('accepts the drag and reports over, then leave', async () => {
    const s = setup();
    const over = s.fire('dragenter', s.dt({ 'text/plain': 'x' }));
    expect(over.defaultPrevented).toBe(true);
    expect(s.phase()).toBe('over');
    expect(s.label()).toBe('shelfRelease');
    s.fire('dragover', s.dt({ 'text/plain': 'x' }));
    s.fire('dragleave', null);
    await settle();
    expect(s.sent.map((m) => m.phase)).toEqual(['over', 'leave']);
    expect(s.sent.every((m) => m.cmd === 'shelfRelay' && m.token === TOKEN)).toBe(true);
    expect(s.label()).toBe('shelfPrompt');
  });

  it('a drop of files: one shelfDrop with the files and its token; all saved says Sent', async () => {
    const s = setup({ ok: true, value: [{ ok: true }, { ok: true }] });
    const files = [
      new s.dom.window.File(['%PDF'], 'a.pdf', { type: 'application/pdf' }),
      new s.dom.window.File(['x'], 'b.txt', { type: 'text/plain' }),
    ] as unknown as File[];
    const drop = s.fire('drop', s.dt({}, files));
    expect(drop.defaultPrevented).toBe(true);
    await settle();
    await settle();
    const message = s.sent.find((m) => m.cmd === 'shelfDrop')!;
    expect(message).toMatchObject({
      token: TOKEN,
      entries: [
        { kind: 'file', index: 0, name: 'a.pdf' },
        { kind: 'file', index: 1, name: 'b.txt' },
      ],
    });
    expect(message.files).toEqual(files);
    expect(s.label()).toBe('shelfSent');
    expect(s.sent.filter((m) => m.cmd === 'shelfRelay').map((m) => m.phase)).toEqual([
      'saving',
      'done',
    ]);
  });

  it('says so when some or all saves failed, or the event page refused', () => {
    const r = (value: Partial<DropResult>[]) =>
      resultKey({ ok: true, value: value as DropResult[] }).key;
    expect(r([{ ok: true }, { ok: true }])).toBe('shelfSent');
    expect(r([{ ok: true }, { ok: false }])).toBe('shelfSome');
    expect(r([{ ok: true, imagePending: true }])).toBe('shelfSome');
    expect(r([{ ok: false }, { ok: false }])).toBe('shelfFailed');
    expect(resultKey({ ok: false, error: 'shelf_off' }).key).toBe('shelfFailed');
    expect(resultKey(undefined).key).toBe('shelfFailed');
  });

  it('a drop with nothing to save sends nothing', async () => {
    const s = setup();
    await s.frame.dropData(s.dt({ 'text/plain': '  ' }) as unknown as DataTransfer);
    expect(s.sent.some((m) => m.cmd === 'shelfDrop')).toBe(false);
    expect(s.label()).toBe('shelfNothing');
  });
});

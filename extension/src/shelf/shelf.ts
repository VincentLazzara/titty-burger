// The drop shelf's own page (WP-10.61), in a frame that the shelf's content script puts in the web
// page (content/drop/shelf.ts). It is an extension page, so the drop happens in its document: the
// page around it never sees the data (files included) and cannot fake the result. It reads the
// drop, classifies it (drop/classify.ts) and sends it to the event page with the token from its
// address, which the content script gave the event page first. It reports its drag state through
// the event page, so the content script keeps it shown while the pointer is over it.
import { classifyDrop, snapshot } from '../drop/classify';
import type { DropResult } from '../background/drops';
import { localize, t } from '../ui/i18n';

export type FramePhase = 'over' | 'leave' | 'saving' | 'done';

export interface ShelfFrameDeps {
  send(message: Record<string, unknown>): Promise<unknown>;
  t(key: string, ...substitutions: (string | number)[]): string;
  now?(): number;
}

type Reply = { ok: true; value: DropResult[] } | { ok: false; error: string };

/** "over" is sent at most this often while the pointer moves over the shelf. */
const OVER_EVERY_MS = 300;

/** The line the shelf shows after the event page answered. */
export function resultKey(reply: Reply | undefined): { key: string; failed: boolean } {
  if (!reply?.ok || !reply.value.length) return { key: 'shelfFailed', failed: true };
  const saved = reply.value.filter((r) => r.ok && !r.imagePending).length;
  if (saved === reply.value.length) return { key: 'shelfSent', failed: false };
  if (saved > 0 || reply.value.some((r) => r.ok)) return { key: 'shelfSome', failed: true };
  return { key: 'shelfFailed', failed: true };
}

export class ShelfFrame {
  private lastOver = 0;
  private busy = false;
  private readonly now: () => number;

  constructor(
    private readonly doc: Document,
    private readonly token: string,
    private readonly deps: ShelfFrameDeps,
  ) {
    this.now = deps.now ?? (() => Date.now());
  }

  private get shelf(): HTMLElement {
    return this.doc.getElementById('shelf')!;
  }

  start(): void {
    this.doc.addEventListener('dragenter', (e) => this.onOver(e as DragEvent, true));
    this.doc.addEventListener('dragover', (e) => this.onOver(e as DragEvent, false));
    this.doc.addEventListener('dragleave', (e) => {
      if ((e as DragEvent).relatedTarget === null) this.phase('leave');
    });
    this.doc.addEventListener('drop', (e) => {
      const event = e as DragEvent;
      event.preventDefault();
      if (event.dataTransfer) void this.dropData(event.dataTransfer);
    });
  }

  private onOver(event: DragEvent, enter: boolean): void {
    if (this.busy) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    this.shelf.dataset.phase = 'over';
    this.say('shelfRelease');
    if (enter || this.now() - this.lastOver >= OVER_EVERY_MS) {
      this.lastOver = this.now();
      this.phase('over');
    }
  }

  private phase(phase: FramePhase): void {
    if (phase === 'leave') {
      this.shelf.dataset.phase = 'shown';
      this.say('shelfPrompt');
    }
    void this.deps.send({ cmd: 'shelfRelay', token: this.token, phase }).catch(() => undefined);
  }

  private say(key: string): void {
    this.doc.getElementById('label')!.textContent = this.deps.t(key);
  }

  /** The drop: read it now (a DataTransfer is readable only during the event), then send it. */
  async dropData(dt: DataTransfer): Promise<Reply | null> {
    if (this.busy) return null;
    const read = snapshot(dt, { fromThisPage: false });
    const entries = classifyDrop(read.snapshot);
    const shelf = this.shelf;
    delete shelf.dataset.result;
    if (!entries.length) {
      this.phase('leave');
      this.say('shelfNothing');
      return null;
    }
    this.busy = true;
    shelf.dataset.phase = 'saving';
    this.say('shelfSaving');
    this.phase('saving');
    let reply: Reply | undefined;
    try {
      reply = (await this.deps.send({
        cmd: 'shelfDrop',
        token: this.token,
        entries,
        files: read.files,
      })) as Reply | undefined;
    } catch {
      reply = undefined;
    }
    const { key, failed } = resultKey(reply);
    shelf.dataset.phase = 'done';
    shelf.dataset.result = failed ? 'failed' : 'sent';
    this.say(key);
    this.busy = false;
    this.phase('done');
    return reply ?? null;
  }
}

/**
 * A drop sent by another page of this extension with tabs.sendMessage (the e2e test, which cannot
 * end a native drag with a drop): web pages cannot send extension messages, and it must carry this
 * frame's token.
 */
export interface FrameDropMessage {
  cmd: 'shelfFrameDrop';
  token: string;
  data: Record<string, string>;
  files?: File[];
}

export function asDataTransfer(doc: Document, message: FrameDropMessage): DataTransfer {
  const w = doc.defaultView as Window & typeof globalThis;
  const dt = new w.DataTransfer();
  for (const [type, value] of Object.entries(message.data)) dt.setData(type, value);
  for (const file of message.files ?? []) dt.items.add(file);
  return dt;
}

if (typeof browser !== 'undefined' && document.getElementById('shelf')) {
  localize();
  const token = location.hash.slice(1);
  const frame = new ShelfFrame(document, token, {
    send: (message) => browser.runtime.sendMessage(message),
    t,
  });
  frame.start();
  browser.runtime.onMessage.addListener((message: unknown) => {
    const m = message as FrameDropMessage | null;
    if (m?.cmd !== 'shelfFrameDrop' || m.token !== token) return undefined;
    return frame.dropData(asDataTransfer(document, m)).then((reply) => reply !== null);
  });
}

// vitest:drop_shelf (WP-10.61): when the in-page drop shelf shows and hides, and what its content
// script sends. It shows for the whole of a trusted drag that can carry something, however long
// no dragover comes, and hides on dragend (after a grace time for the frame's drop message), a drop
// on the page, Escape, leaving the window, a mouse move after the drag and when its option goes
// off; the page's own events and private drag data do not show it. It is a strip along an edge
// with no drop target of the page under it, widening as the pointer comes near; it never cancels
// the page's drag events, keeps its frame in a closed shadow root on a host page CSS cannot move,
// and reports the trusted dragstart (and the dragged image) and its dragend to the event page.
// Refused by the event page, it goes dormant and asks again on a later trusted dragstart (at most
// once per HELLO_RETRY_MS) or when it is injected again.
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import { DropShelfController, HELLO_RETRY_MS, SHELF_HOST_ID, draggedImage } from './shelf';
import {
  DONE_MS,
  END_GRACE_MS,
  HIDDEN,
  isDropTarget,
  nextShelf,
  pickEdge,
  POINTER_QUIET_MS,
  reach,
  SAVING_MAX_MS,
  type ShelfState,
} from './shelf_state';

const TYPES = ['text/plain'];

describe('nextShelf', () => {
  const run = (events: Parameters<typeof nextShelf>[1][], from: ShelfState = HIDDEN) =>
    events.reduce(nextShelf, from);

  it('shows on a drag that carries something, not on one of private types', () => {
    expect(run([{ type: 'dragenter', at: 1, types: TYPES }]).phase).toBe('shown');
    expect(run([{ type: 'dragover', at: 1, types: ['Files'] }]).phase).toBe('shown');
    expect(run([{ type: 'dragover', at: 1, types: ['application/x-card-id'] }]).phase).toBe(
      'hidden',
    );
  });

  it('hides on dragend, a drop on the page, Escape and leaving the window', () => {
    const shown = run([{ type: 'dragover', at: 1, types: TYPES }]);
    for (const type of ['page-drop', 'escape', 'leave-window', 'option-off'] as const) {
      expect(nextShelf(shown, { type, at: 2 }).phase).toBe('hidden');
    }
    const ending = nextShelf(shown, { type: 'dragend', at: 2 });
    expect(ending.phase).toBe('ending');
    expect(nextShelf(ending, { type: 'tick', at: 2 + END_GRACE_MS }).phase).toBe('hidden');
    // The frame's drop message after the page's dragend.
    expect(nextShelf(ending, { type: 'shelf-drop', at: 3 }).phase).toBe('saving');
  });

  it('stays for the whole drag, however long no dragover comes (a drag held still)', () => {
    const shown = run([{ type: 'dragover', at: 1000, types: TYPES }]);
    expect(nextShelf(shown, { type: 'tick', at: 1000 + SAVING_MAX_MS * 2 }).phase).toBe('shown');
    const over = nextShelf(shown, { type: 'enter-shelf', at: 1100 });
    expect(nextShelf(over, { type: 'tick', at: 1000 + SAVING_MAX_MS * 2 }).phase).toBe('over');
  });

  it('a mouse move after the drag hides it (the drag ended in another window)', () => {
    const shown = run([{ type: 'dragover', at: 1000, types: TYPES }]);
    // Moves next to a drag event are not taken for the end of the drag.
    expect(nextShelf(shown, { type: 'pointer', at: 1000 + POINTER_QUIET_MS - 1 }).phase).toBe(
      'shown',
    );
    expect(nextShelf(shown, { type: 'pointer', at: 1000 + POINTER_QUIET_MS }).phase).toBe('hidden');
    // While it ends, saves or says the result, a move changes nothing.
    const ending = nextShelf(shown, { type: 'dragend', at: 1001 });
    expect(nextShelf(ending, { type: 'pointer', at: 5000 }).phase).toBe('ending');
    const saving = nextShelf(shown, { type: 'shelf-drop', at: 1001 });
    expect(nextShelf(saving, { type: 'pointer', at: 5000 }).phase).toBe('saving');
    expect(nextShelf(HIDDEN, { type: 'pointer', at: 5000 })).toBe(HIDDEN);
  });

  it('over the shelf, then a drop: saving, then done, then hidden after DONE_MS', () => {
    const over = run([
      { type: 'dragover', at: 1, types: TYPES },
      { type: 'enter-shelf', at: 2 },
    ]);
    expect(over.phase).toBe('over');
    expect(nextShelf(over, { type: 'leave-shelf', at: 3 }).phase).toBe('shown');
    const saving = nextShelf(over, { type: 'shelf-drop', at: 10 });
    expect(saving.phase).toBe('saving');
    // The drop's own dragend does not hide it while it saves.
    expect(nextShelf(saving, { type: 'dragend', at: 11 }).phase).toBe('saving');
    const done = nextShelf(saving, { type: 'settled', at: 20 });
    expect(done.phase).toBe('done');
    expect(nextShelf(done, { type: 'tick', at: 20 + DONE_MS - 1 }).phase).toBe('done');
    expect(nextShelf(done, { type: 'tick', at: 20 + DONE_MS }).phase).toBe('hidden');
  });

  it('enter-shelf and a late drop message do nothing while hidden', () => {
    expect(nextShelf(HIDDEN, { type: 'enter-shelf', at: 1 })).toBe(HIDDEN);
    expect(nextShelf(HIDDEN, { type: 'shelf-drop', at: 1 })).toBe(HIDDEN);
  });
});

describe('pickEdge and isDropTarget', () => {
  const dom = new JSDOM(
    '<body><div class="upload-zone"><span id="in"></span></div><textarea></textarea><p id="p">text</p></body>',
  );
  const doc = dom.window.document;
  const zone = doc.getElementById('in')!;
  const area = doc.querySelector('textarea')!;
  const plain = doc.getElementById('p')!;

  it('finds the page drop targets: fields, editables, drop zones', () => {
    expect(isDropTarget(zone)).toBe(true);
    expect(isDropTarget(area)).toBe(true);
    expect(isDropTarget(plain)).toBe(false);
    plain.setAttribute('contenteditable', '');
    expect(isDropTarget(plain)).toBe(true);
    plain.removeAttribute('contenteditable');
    expect(isDropTarget(null)).toBe(false);
  });

  it('takes the right edge, else the left, else the bottom', () => {
    expect(pickEdge(() => plain, 1000, 800)).toBe('right');
    expect(pickEdge((x) => (x > 500 ? zone : plain), 1000, 800)).toBe('left');
    expect(pickEdge((x, y) => (y < 700 ? zone : plain), 1000, 800)).toBe('bottom');
  });

  it('checks the strip along the whole edge, not only its middle', () => {
    // A drop zone in the top right corner, under the right strip: the left edge is taken.
    expect(pickEdge((x, y) => (x > 900 && y < 200 ? zone : plain), 1000, 800)).toBe('left');
    // One near the bottom of both sides: the bottom strip is free in the middle and at the ends.
    expect(pickEdge((x, y) => ((x < 100 || x > 900) && y > 600 ? zone : plain), 1000, 800)).toBe(
      'bottom',
    );
  });

  it('reach: 0 far from the strip, rising to 1 at it, in tenths', () => {
    expect(reach('right', 100, 400, 1000, 800)).toBe(0);
    expect(reach('right', 1000 - 96 - 240, 400, 1000, 800)).toBe(0);
    expect(reach('right', 1000 - 96 - 120, 400, 1000, 800)).toBe(0.5);
    expect(reach('right', 950, 400, 1000, 800)).toBe(1);
    expect(reach('left', 40, 400, 1000, 800)).toBe(1);
    expect(reach('bottom', 500, 800 - 96 - 24, 1000, 800)).toBe(0.9);
    expect(reach('right', Number.NaN, 0, 1000, 800)).toBe(0);
  });
});

describe('DropShelfController in a page', () => {
  let dom: JSDOM | null = null;
  afterEach(() => dom?.window.close());

  const TOKEN = '0199d000-0000-7000-8000-0000000000aa';
  const ITEM = '0199d000-0000-7000-8000-0000000000bb';

  async function setup(options: { on?: boolean; refuse?: boolean } = {}) {
    dom = new JSDOM(
      '<!doctype html><body><img id="pic" src="https://cdn.example/a.jpg" srcset="https://cdn.example/a-2x.jpg 2x"><p id="t">hello</p></body>',
      { url: 'https://shop.example/item/1', pretendToBeVisual: true },
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    let now = 1000;
    const trusted = { value: true };
    const sent: Record<string, unknown>[] = [];
    const ids = [TOKEN, ITEM];
    const refuse = { value: options.refuse === true };
    let fromExtension: (m: unknown) => void = () => undefined;
    let optionChanged: (on: boolean) => void = () => undefined;
    const shelf = new DropShelfController(win.document, win, {
      send: async (message) => {
        sent.push(message);
        return message.cmd === 'shelfHello' && refuse.value
          ? { ok: false, error: 'no_access' }
          : { ok: true, value: null };
      },
      newId: () => ids.shift() ?? 'x',
      frameUrl: 'moz-extension://uuid/shelf/shelf.html',
      label: 'Saver drop target',
      optionOn: async () => options.on ?? true,
      onOption: (l) => (optionChanged = l),
      onMessage: (l) => (fromExtension = l),
      now: () => now,
      trusted: () => trusted.value,
    });
    const later = (ms: number) => {
      now += ms;
    };
    await shelf.start();
    const fire = (
      target: EventTarget,
      type: string,
      types: string[] = ['text/plain'],
      extra: Record<string, unknown> = {},
    ) => {
      const event = new win.Event(type, { bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types, dropEffect: 'none' } });
      for (const [k, v] of Object.entries(extra)) Object.defineProperty(event, k, { value: v });
      target.dispatchEvent(event);
      return event;
    };
    const host = () => win.document.getElementById(SHELF_HOST_ID);
    return {
      win,
      shelf,
      sent,
      fire,
      trusted,
      host,
      p: win.document.getElementById('t')!,
      img: win.document.getElementById('pic')!,
      frame: (message: unknown) => fromExtension(message),
      option: (on: boolean) => optionChanged(on),
      refuse,
      later,
      tick: (ms: number) => {
        now += ms;
        shelf.dispatch({ type: 'tick', at: now });
      },
    };
  }

  it('shows on a trusted dragover without cancelling it; the frame carries the page token', async () => {
    const s = await setup();
    const over = s.fire(s.p, 'dragover');
    expect(over.defaultPrevented).toBe(false);
    expect(s.shelf.phase).toBe('shown');
    const host = s.host()!;
    expect(host.dataset.phase).toBe('shown');
    expect(host.dataset.edge).toBe('right');
    // Page styles cannot hide, move or scale the host.
    expect(host.style.getPropertyPriority('transform')).toBe('important');
    expect(host.style.getPropertyValue('position')).toBe('fixed');
    // Its shadow root is closed: the page sees no frame and no data.
    expect(host.shadowRoot).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent).toContainEqual({ cmd: 'shelfHello', token: TOKEN });
  });

  it('dragend: hides after the grace time, unless the frame reports its drop', async () => {
    const s = await setup();
    s.fire(s.p, 'dragover');
    s.fire(s.p, 'dragend');
    expect(s.shelf.phase).toBe('ending');
    s.tick(END_GRACE_MS);
    expect(s.shelf.phase).toBe('hidden');
    expect(s.host()!.dataset.phase).toBe('hidden');

    s.fire(s.p, 'dragover');
    s.frame({ event: 'saverShelf', phase: 'over' });
    expect(s.shelf.phase).toBe('over');
    s.fire(s.p, 'dragend');
    s.frame({ event: 'saverShelf', phase: 'saving' });
    expect(s.shelf.phase).toBe('saving');
    s.frame({ event: 'saverShelf', phase: 'done' });
    expect(s.shelf.phase).toBe('done');
    s.tick(DONE_MS);
    expect(s.shelf.phase).toBe('hidden');
  });

  it('hides on Escape and on a mouse move after the drag, not when dragover stops; a drop on the page is the page’s', async () => {
    const s = await setup();
    s.fire(s.p, 'dragover');
    s.fire(s.win.document, 'keydown', [], { key: 'Escape' });
    expect(s.shelf.phase).toBe('hidden');
    s.fire(s.p, 'dragover');
    s.tick(10_000);
    expect(s.shelf.phase).toBe('shown');
    // A move the page dispatches itself changes nothing; the user's own does.
    s.trusted.value = false;
    s.fire(s.p, 'mousemove');
    expect(s.shelf.phase).toBe('shown');
    s.trusted.value = true;
    s.fire(s.p, 'mousemove');
    expect(s.shelf.phase).toBe('hidden');
    s.fire(s.p, 'dragover');
    const drop = s.fire(s.p, 'drop');
    expect(drop.defaultPrevented).toBe(false);
    expect(s.shelf.phase).toBe('hidden');
  });

  it('a strip that widens as the pointer comes near, and over it', async () => {
    const s = await setup();
    s.fire(s.p, 'dragover', TYPES, { clientX: 100, clientY: 300 });
    const host = s.host()!;
    expect(host.dataset.edge).toBe('right');
    expect(host.dataset.reach).toBe('0');
    // JSDOM's window is 1024 px wide.
    s.fire(s.p, 'dragover', TYPES, { clientX: s.win.innerWidth - 96 - 120, clientY: 300 });
    expect(host.dataset.reach).toBe('0.5');
    s.frame({ event: 'saverShelf', phase: 'over' });
    expect(host.dataset.reach).toBe('1');
    s.frame({ event: 'saverShelf', phase: 'leave' });
    expect(host.dataset.reach).toBe('0.5');
    s.fire(s.p, 'keydown', [], { key: 'Escape' });
    expect(host.dataset.reach).toBe('0');
  });

  it('ignores drag, drop and dragend events the page dispatches itself', async () => {
    const s = await setup();
    s.trusted.value = false;
    s.fire(s.p, 'dragover');
    expect(s.shelf.phase).toBe('hidden');
    s.trusted.value = true;
    s.fire(s.p, 'dragover');
    s.trusted.value = false;
    s.fire(s.p, 'drop');
    s.fire(s.p, 'dragend');
    s.fire(s.img, 'dragstart');
    expect(s.shelf.phase).toBe('shown');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.filter((m) => m.cmd === 'shelfDragStart')).toEqual([]);
  });

  it('a trusted dragstart on an image reports it, keeping the element under its item id', async () => {
    const s = await setup();
    s.fire(s.img, 'dragstart');
    await new Promise((r) => setTimeout(r, 0));
    expect(draggedImage(s.img)).toBe(s.img);
    expect(s.sent).toContainEqual({
      cmd: 'shelfDragStart',
      image: {
        itemId: ITEM,
        url: 'https://cdn.example/a.jpg',
        inspection: {
          srcsets: ['https://cdn.example/a-2x.jpg 2x'],
          baseUrl: 'https://shop.example/item/1',
          currentSrc: null,
          src: 'https://cdn.example/a.jpg',
        },
      },
    });
    const scope = globalThis as unknown as { saverTargets: Map<string, Element> };
    expect(scope.saverTargets.get(ITEM)).toBe(s.img);
    // A drag of text reports no image.
    s.fire(s.p, 'dragstart');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.at(-1)).toEqual({ cmd: 'shelfDragStart', image: null });
  });

  it('the option off: hides at once and stays hidden, and reports no drags', async () => {
    const s = await setup();
    s.fire(s.p, 'dragover');
    s.option(false);
    expect(s.shelf.phase).toBe('hidden');
    s.fire(s.p, 'dragover');
    s.fire(s.img, 'dragstart');
    expect(s.shelf.phase).toBe('hidden');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.filter((m) => m.cmd === 'shelfDragStart')).toEqual([]);
    const off = await setup({ on: false });
    off.fire(off.p, 'dragover');
    expect(off.shelf.phase).toBe('hidden');
  });

  it('reports the dragend of a reported dragstart, once', async () => {
    const s = await setup();
    s.fire(s.p, 'dragend');
    s.fire(s.p, 'dragstart');
    s.fire(s.p, 'dragend');
    s.fire(s.p, 'dragend');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.map((m) => m.cmd)).toEqual(['shelfDragStart', 'shelfDragEnd']);
  });

  it('refused (access removed): dormant, asks again on a later dragstart at most every 10 s', async () => {
    const s = await setup({ refuse: true });
    const hellos = () => s.sent.filter((m) => m.cmd === 'shelfHello').length;
    s.fire(s.p, 'dragover');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.shelf.phase).toBe('hidden');
    expect(s.shelf.isDormant).toBe(true);
    expect(s.host()).toBeNull();
    s.fire(s.p, 'dragover');
    expect(s.shelf.phase).toBe('hidden');
    // A dragstart soon after: no new hello, and no drag reported.
    s.fire(s.p, 'dragstart');
    await new Promise((r) => setTimeout(r, 0));
    expect(hellos()).toBe(1);
    expect(s.sent.filter((m) => m.cmd === 'shelfDragStart')).toEqual([]);
    // A page's own dragstart never asks.
    s.later(HELLO_RETRY_MS);
    s.trusted.value = false;
    s.fire(s.p, 'dragstart');
    s.trusted.value = true;
    await new Promise((r) => setTimeout(r, 0));
    expect(hellos()).toBe(1);
    // Still refused after 10 s: one more hello, still dormant.
    s.fire(s.p, 'dragstart');
    await new Promise((r) => setTimeout(r, 0));
    expect(hellos()).toBe(2);
    expect(s.shelf.isDormant).toBe(true);
    // The access is back: the next ask is taken, the drag is reported and the shelf shows.
    s.refuse.value = false;
    s.later(HELLO_RETRY_MS);
    s.fire(s.p, 'dragstart');
    await new Promise((r) => setTimeout(r, 0));
    expect(hellos()).toBe(3);
    expect(s.shelf.isDormant).toBe(false);
    expect(s.sent.at(-1)).toEqual({ cmd: 'shelfDragStart', image: null });
    s.fire(s.p, 'dragover');
    expect(s.shelf.phase).toBe('shown');
    const frame = () =>
      // The host's root is closed; the frame's address is read through the controller's mount.
      (s.shelf as unknown as { frame: HTMLIFrameElement | null }).frame;
    expect(frame()!.src).toBe(`moz-extension://uuid/shelf/shelf.html#${TOKEN}`);
  });

  it('injected again: a dormant shelf asks at once on the next drag', async () => {
    const s = await setup({ refuse: true });
    s.fire(s.p, 'dragover');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.shelf.isDormant).toBe(true);
    s.refuse.value = false;
    // main.ts: a second run in the page revives the first controller.
    s.shelf.revive();
    expect(s.shelf.isDormant).toBe(false);
    s.fire(s.p, 'dragover');
    expect(s.shelf.phase).toBe('shown');
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.filter((m) => m.cmd === 'shelfHello')).toHaveLength(2);
    expect(s.shelf.isDormant).toBe(false);
    expect(s.shelf.phase).toBe('shown');
  });
});

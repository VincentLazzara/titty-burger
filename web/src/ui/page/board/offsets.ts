// Where the board's canvas is on screen, kept right for Excalidraw (integration check,
// 2026-11-29, on the user's Organization board: after the page scrolled, a click on a note
// selected nothing, and a click 54 px below it, the distance scrolled, selected it). Excalidraw
// keeps the canvas's screen offset and turns a pointer into a scene point with it. It reads the
// offset again when its own box resizes, and on scrolls of the one container it finds when it
// mounts: the nearest ancestor that can scroll at that moment, else the document. A page whose
// board mounts before the page is taller than the window (a tab holding only the board, or text
// still loading) gets the document, which never scrolls here: the library scrolls in its main
// pane. So any scroll of an ancestor of the board, found now and not at mount, asks Excalidraw
// to read the offset again, once a frame.
//
// Round 2 (2026-11-29): the board also moves, with no scroll at all, when what is above it grows
// or shrinks (a line typed into a text above it, a picture loading, a row of cards wrapping). No
// event says so, so a press, a wheel, the pointer coming onto the board and every move over it
// each check first, and when the canvas is not where Excalidraw holds it, it reads the offset
// again at once (flushSync), before Excalidraw takes the event: a press lands where it was made,
// and the hover (the move cursor, a handle's cursor) is right too when the pointer was already
// resting on the board as it moved (review of round 2). Reading the canvas's box on a move is
// cheap: the page is nearly always laid out by then. Excalidraw's refresh always re-renders the
// whole board, so it is asked only when the offset moved. (A refresh on
// every pointer-enter was tried in round 1 and blamed for web_board_tools' drag-select in a column
// failing; that failure was Excalidraw dropping a drag's last pointer move, not the refresh.)
import { flushSync } from 'react-dom';

/** What keepOffsets needs of Excalidraw's API. */
export interface OffsetsApi {
  /** Excalidraw reads the canvas's offset again (and re-renders). */
  refresh(): void;
  getAppState(): { offsetLeft: number; offsetTop: number };
}

/**
 * Keeps Excalidraw's canvas offset right for the board under `host`: after a scroll of the
 * document or of any element holding the board (once a frame), and before a press, a wheel, the
 * pointer coming onto it or a move over it, whenever the canvas has moved on screen. Returns the
 * clean-up.
 */
export function keepOffsets(host: HTMLElement, api: OffsetsApi): () => void {
  /** The canvas's box, as Excalidraw measures it (its container), else the host's. */
  const canvas = () => host.querySelector<HTMLElement>('.excalidraw') ?? host;
  const moved = () => {
    const r = canvas().getBoundingClientRect();
    const s = api.getAppState();
    return r.left !== s.offsetLeft || r.top !== s.offsetTop;
  };
  let frame = 0;
  const soon = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (moved()) api.refresh();
    });
  };
  /** Before Excalidraw handles this event: its state has the new offset when it reads it. */
  const now = () => {
    if (moved()) flushSync(() => api.refresh());
  };
  // Scroll events do not bubble; a capturing listener on the document hears every scroller.
  const onScroll = (e: Event) => {
    const target = e.target;
    if (target === document || (target instanceof Node && target.contains(host))) soon();
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  // Capturing, on the host: before the canvas (and Excalidraw's handlers) get the event.
  host.addEventListener('pointerdown', now, true);
  host.addEventListener('wheel', now, { capture: true, passive: true });
  host.addEventListener('pointermove', now, { capture: true, passive: true });
  host.addEventListener('pointerenter', now);
  return () => {
    document.removeEventListener('scroll', onScroll, { capture: true });
    host.removeEventListener('pointerdown', now, true);
    host.removeEventListener('wheel', now, { capture: true });
    host.removeEventListener('pointermove', now, { capture: true });
    host.removeEventListener('pointerenter', now);
    if (frame) cancelAnimationFrame(frame);
  };
}

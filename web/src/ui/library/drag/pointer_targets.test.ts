// @vitest-environment jsdom
// vitest:pointer_targets (R-28; review of the page drag fix, 2026-11-29): a pointer drag drops on
// the collection target the topmost element under the pointer is in, past the dragged card and
// dnd-kit's box around it, the nearest target first (a chip in a folder is the chip's). Whatever
// covers a target (a dialog's scrim, a menu, a toast) takes the drop from it, and a target behind
// a modal (aria-hidden) or inert takes none. The session lights one target at a time.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DRAG_LAYER_CLASS,
  DROP_KEY,
  dropTargetAt,
  PointerDropSession,
  registerDropTarget,
  type PointerDropTarget,
} from './pointerTargets';

const off: (() => void)[] = [];
afterEach(() => {
  for (const f of off.splice(0)) f();
  document.body.innerHTML = '';
});

function target(collectionId: string): PointerDropTarget {
  return { collectionId, hover: vi.fn(), drop: vi.fn() };
}

/** An element carrying `key`, registered as collection `id`'s target, with a child inside. */
function host(key: string, id: string, parent: Element = document.body) {
  const el = document.createElement('li');
  el.setAttribute(DROP_KEY, key);
  const inner = document.createElement('span');
  el.append(inner);
  parent.append(el);
  const t = target(id);
  off.push(registerDropTarget(key, t));
  return { el, inner, t };
}

/** What `elementsFromPoint` returns at the point: topmost first. */
const stack = (...els: Element[]) => {
  document.elementsFromPoint = (() => els) as typeof document.elementsFromPoint;
};

describe('the target under a pointer drag', () => {
  it('is the one the topmost element is in, past the dragged card and its box', () => {
    const row = host('k1', 'sink');
    const box = document.createElement('div');
    box.className = DRAG_LAYER_CLASS;
    const card = document.createElement('div');
    card.setAttribute('data-lifted', '');
    const face = document.createElement('img');
    card.append(face);
    box.append(card);
    document.body.append(box);
    stack(face, card, box, row.inner, row.el, document.body);
    expect(dropTargetAt(10, 10)).toBe(row.t);
    // dnd-kit's box alone (around a small token) is no cover either.
    stack(box, row.inner, row.el);
    expect(dropTargetAt(10, 10)).toBe(row.t);
  });

  it('is none when something covers the target: a scrim, a menu, a toast', () => {
    const row = host('k1', 'sink');
    const scrim = document.createElement('div');
    document.body.append(scrim);
    stack(scrim, row.inner, row.el, document.body);
    expect(dropTargetAt(10, 10)).toBeNull();
  });

  it('is none behind a modal (aria-hidden) or inert, but a hidden part inside a row is fine', () => {
    const behind = document.createElement('div');
    behind.setAttribute('aria-hidden', 'true');
    document.body.append(behind);
    const a = host('k1', 'sink', behind);
    stack(a.inner, a.el);
    expect(dropTargetAt(10, 10)).toBeNull();
    const asleep = document.createElement('div');
    asleep.setAttribute('inert', '');
    document.body.append(asleep);
    const b = host('k2', 'bath', asleep);
    stack(b.inner, b.el);
    expect(dropTargetAt(10, 10)).toBeNull();
    // A folded row's preview tiles are aria-hidden inside the row: the row still takes it.
    const c = host('k3', 'apt');
    c.inner.setAttribute('aria-hidden', 'true');
    stack(c.inner, c.el);
    expect(dropTargetAt(10, 10)).toBe(c.t);
  });

  it('a drag out of a modal sees past what that modal hid, never past inert or the app’s own', () => {
    // Radix's hideOthers marks what a modal hides with data-aria-hidden (the stack sheet's drag
    // out, round 2): that drag looks behind its own sheet, which has stepped aside.
    const app = document.createElement('div');
    app.setAttribute('aria-hidden', 'true');
    app.setAttribute('data-aria-hidden', 'true');
    document.body.append(app);
    const row = host('k1', 'sink', app);
    stack(row.inner, row.el);
    expect(dropTargetAt(10, 10)).toBeNull();
    expect(dropTargetAt(10, 10, { throughModal: true })).toBe(row.t);
    // aria-hidden the app set itself (a modal it drew), and inert, still hide.
    const own = document.createElement('div');
    own.setAttribute('aria-hidden', 'true');
    app.append(own);
    const b = host('k2', 'bath', own);
    stack(b.inner, b.el);
    expect(dropTargetAt(10, 10, { throughModal: true })).toBeNull();
    const asleep = document.createElement('div');
    asleep.setAttribute('inert', '');
    app.append(asleep);
    const c = host('k3', 'apt', asleep);
    stack(c.inner, c.el);
    expect(dropTargetAt(10, 10, { throughModal: true })).toBeNull();
  });

  it('is the nearest target: a chip inside a folder is the chip’s', () => {
    const folder = host('f', 'bath');
    const chip = host('c', 'sink', folder.el);
    stack(chip.inner, chip.el, folder.el);
    expect(dropTargetAt(10, 10)).toBe(chip.t);
  });

  it('is none for an unregistered key, and none once its target is gone', () => {
    const el = document.createElement('div');
    el.setAttribute(DROP_KEY, 'nobody');
    document.body.append(el);
    stack(el);
    expect(dropTargetAt(10, 10)).toBeNull();
    const row = host('k1', 'sink');
    stack(row.el);
    expect(dropTargetAt(10, 10)).toBe(row.t);
    off.splice(0).forEach((f) => f());
    expect(dropTargetAt(10, 10)).toBeNull();
  });
});

describe('a pointer drop session', () => {
  it('lights one target at a time and lets the last go at the end', () => {
    const a = target('sink');
    const b = target('bath');
    const session = new PointerDropSession();
    session.hover(a, 'add');
    session.hover(a, 'add');
    expect(a.hover).toHaveBeenCalledTimes(1);
    session.hover(b, 'move');
    expect(a.hover).toHaveBeenLastCalledWith(null);
    expect(b.hover).toHaveBeenLastCalledWith('move');
    expect(session.end()).toEqual({ target: b, mode: 'move' });
    expect(b.hover).toHaveBeenLastCalledWith(null);
    expect(session.target).toBeNull();
  });
});

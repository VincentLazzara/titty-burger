// @vitest-environment jsdom
// vitest:rail_flyout_drop (round 2, 2026-11-29: "the rail flyout's child rows take drops through
// the same hook, but no test drives them"): every row of a rail tile's flyout (the parent, a child,
// a grandchild) is a collection target both ways in. A library card's native drop adds the items
// and closes the menu; a page card's or a stack member's pointer drag finds the row through the
// pointer-drag registry (pointerTargets.ts), lights it ("Add to Sink") and drops there, and the
// menu closes after that drop too (before, only the native drop closed it: the menu stayed open
// under the resting pointer). The native drop can't be finished with a real gesture in headless
// Firefox, so it is covered here; e2e:web_rail_drop does the pointer drags with real gestures.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { treeLibrary } from '@/test/tree';
import { fakeApp, looksOf, Shell } from '@/ui/home/test_shell';
import { parseRoute } from '@/ui/route';
import { ITEMS_MIME, setActiveDrag } from './drag/payload';
import { dropTargetAt, PointerDropSession } from './drag/pointerTargets';
import { Rail } from './Sidebar';

vi.mock('@/ui/auctions/useEndingSoon', () => ({
  useEndingSoon: () => ({ count: 0, level: 'calm' }),
}));
vi.mock('@/ui/library/SyncStatus', () => ({ SyncStatus: () => null }));
vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
// The target's accent is the look's business (vitest:drag_to_collection).
vi.mock('@/ui/look/identity', async (orig) => ({
  ...(await orig<typeof import('@/ui/look/identity')>()),
  useCollectionLook: (id: string | null) => (id ? { id, accent: '#2f6db8' } : null),
}));

const spec = {
  collections: [
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
    ['Sink', 'Bathroom'],
    ['Bedroom', 'Apartment'],
    ['Office', null],
  ] as [string, string | null][],
  items: [
    ['basket', ['Apartment']],
    ['towel', ['Bathroom']],
  ] as [string, string[]][],
};

class Transfer {
  data = new Map<string, string>();
  dropEffect = 'none';
  get types() {
    return [...this.data.keys()];
  }
  setData(k: string, v: string) {
    this.data.set(k, v);
  }
  getData(k: string) {
    return this.data.get(k) ?? '';
  }
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  setActiveDrag(null);
});

function mount() {
  const lib = treeLibrary(spec);
  const organize = { setMembership: vi.fn(async () => undefined) };
  const notify = vi.fn();
  render(
    <Shell app={fakeApp(lib.index, { organize, notify } as never)} looks={looksOf(lib.index)}>
      <Rail route={parseRoute('#/')} onExpand={() => {}} onSearch={() => {}} />
    </Shell>,
  );
  // Open Apartment's flyout (a click on its count).
  fireEvent.click(screen.getByRole('link', { name: 'Apartment' }).querySelector('.sb-rail-kids')!);
  const row = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[data-rail-flyout] [role="menuitem"]')].find(
      (el) => el.querySelector('.sb-fly-name')?.textContent === name,
    )!;
  return { lib, organize, notify, row };
}
const menu = () => document.querySelector('[data-rail-flyout]');

describe('a rail flyout’s rows as drop targets', () => {
  it('a library card’s native drop on a grandchild row adds it there and closes the menu', async () => {
    const { lib, organize, notify, row } = mount();
    const sink = row('Sink');
    const towel = lib.refs.id('towel');
    const dt = new Transfer();
    dt.setData(ITEMS_MIME, JSON.stringify({ ids: [towel] }));
    setActiveDrag({ ids: [towel] });
    fireEvent.dragEnter(sink, { dataTransfer: dt });
    fireEvent.dragOver(sink, { dataTransfer: dt });
    expect(sink.getAttribute('data-drop-label')).toBe('Add to Sink');
    await act(async () => {
      fireEvent.drop(sink, { dataTransfer: dt });
    });
    expect(organize.setMembership).toHaveBeenCalledWith(true, [towel], lib.refs.id('Sink'));
    expect(notify.mock.calls.at(-1)![0]).toBe('Added 1 item to Sink');
    expect(menu()).toBeNull();
  });

  it('a pointer drag finds each row in the registry, lights it, drops there, and the menu closes', async () => {
    const { lib, organize, notify, row } = mount();
    const basket = lib.refs.id('basket');
    // The topmost element under the pointer is the row's name, inside the row.
    for (const name of ['Apartment', 'Bedroom', 'Sink']) {
      const el = row(name);
      document.elementsFromPoint = (() => [
        el.querySelector('.sb-fly-name')!,
        el,
        document.body,
      ]) as typeof document.elementsFromPoint;
      expect(dropTargetAt(10, 10)?.collectionId).toBe(lib.refs.id(name));
    }
    const session = new PointerDropSession();
    const target = dropTargetAt(10, 10)!;
    act(() => session.hover(target, 'add'));
    expect(row('Sink').getAttribute('data-drop-label')).toBe('Add to Sink');
    await act(async () => {
      session.end()!.target.drop([basket]);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(organize.setMembership).toHaveBeenCalledWith(true, [basket], lib.refs.id('Sink'));
    expect(notify.mock.calls.at(-1)![0]).toBe('Added 1 item to Sink');
    expect(menu()).toBeNull();
  });
});

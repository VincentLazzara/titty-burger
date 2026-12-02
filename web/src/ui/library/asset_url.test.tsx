// @vitest-environment jsdom
// vitest:asset_url (WP-10.19, phase-7 QA #2): when an item's picture changes (a new cut-out, a
// padding or shadow change), the card and the overlay keep showing the picture they have until
// the new one is ready, then swap: no empty plate in between. Another item's picture is never kept
// in its place.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { useAssetUrl } from './media';

function asset(sha: string, item: string | null = 'item-1'): Row {
  return {
    id: `asset-${sha}`,
    item_id: item,
    sha256: sha.repeat(64).slice(0, 64),
    bucket: 'derived',
    storage_path: `u/${sha}`,
    mime: 'image/webp',
    state: 'uploaded',
  } as unknown as Row;
}

function Img({ a }: { a: Row | null }) {
  const { url, failed } = useAssetUrl(a);
  return <span data-testid="img">{failed ? 'failed' : (url ?? 'none')}</span>;
}

/** A display cache whose loads finish when the test says. */
function cache() {
  const waiting = new Map<string, (url: string) => void>();
  const fail = new Map<string, (e: Error) => void>();
  return {
    waiting,
    fail,
    url: (a: { sha256: string }) =>
      new Promise<string>((resolve, reject) => {
        waiting.set(a.sha256, resolve);
        fail.set(a.sha256, reject);
      }),
  };
}

function mount(c: ReturnType<typeof cache>, a: Row | null) {
  const app = { cache: c } as unknown as AppState;
  const view = render(
    <AppContext.Provider value={app}>
      <Img a={a} />
    </AppContext.Provider>,
  );
  return (next: Row | null) =>
    view.rerender(
      <AppContext.Provider value={app}>
        <Img a={next} />
      </AppContext.Provider>,
    );
}

const shown = () => screen.getByTestId('img').textContent;

afterEach(() => cleanup());

describe('an asset picture that changes', () => {
  it("keeps the item's picture until its new one is ready, then swaps", async () => {
    const c = cache();
    const first = asset('a');
    const swap = mount(c, first);
    await act(async () => c.waiting.get(first.sha256 as string)!('blob:a'));
    expect(shown()).toBe('blob:a');
    const next = asset('b');
    swap(next);
    expect(shown()).toBe('blob:a');
    await act(async () => c.waiting.get(next.sha256 as string)!('blob:b'));
    expect(shown()).toBe('blob:b');
  });

  it("never shows another item's picture in the meantime", async () => {
    const c = cache();
    const first = asset('a', 'item-1');
    const swap = mount(c, first);
    await act(async () => c.waiting.get(first.sha256 as string)!('blob:a'));
    swap(asset('c', 'item-2'));
    expect(shown()).toBe('none');
  });

  it('never keeps a picture that belongs to no item (a page backdrop) for another one', async () => {
    const c = cache();
    const first = asset('a', null);
    const swap = mount(c, first);
    await act(async () => c.waiting.get(first.sha256 as string)!('blob:a'));
    swap(asset('d', null));
    expect(shown()).toBe('none');
  });

  it('says the new picture failed rather than keep the old one', async () => {
    const c = cache();
    const first = asset('a');
    const swap = mount(c, first);
    await act(async () => c.waiting.get(first.sha256 as string)!('blob:a'));
    const next = asset('b');
    swap(next);
    await act(async () => c.fail.get(next.sha256 as string)!(new Error('gone')));
    expect(shown()).toBe('failed');
  });

  it('shows nothing once there is no picture', async () => {
    const c = cache();
    const first = asset('a');
    const swap = mount(c, first);
    await act(async () => c.waiting.get(first.sha256 as string)!('blob:a'));
    swap(null);
    expect(shown()).toBe('none');
  });
});

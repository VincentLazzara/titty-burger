// @vitest-environment jsdom
// vitest:page_styles (WP-10.27, R-48; the WP-10.14 phase-7 lesson): every collection's page style
// from one live read of the page blocks of kind `page`, kept by row identity: a write to a text
// block, to another table or to nothing gives back the same map (nothing draws again), and a write
// to one page's style replaces only that collection's style object. The library index is not read.
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { normalizePageStyle } from '@/core/page/style';
import { offlineAccount, seed } from '../test/account';
import { pageStylesFrom, usePageStyles } from './page_styles';

const row = (id: string, fields: Record<string, unknown>): Row => ({
  id,
  created_at: '2026-11-08T10:00:00Z',
  updated_at: '2026-11-08T10:00:00Z',
  deleted_at: null,
  field_versions: {},
  ...fields,
});

describe('pageStylesFrom', () => {
  const [a, b] = [uuid7(), uuid7()];
  const pageA = row(uuid7(), { collection_id: a, kind: 'page', block_props: { preset: 'dusk' } });
  const pageB = row(uuid7(), { collection_id: b, kind: 'page', block_props: { texture: 'grain' } });
  const text = row(uuid7(), { collection_id: a, kind: 'text', block_props: { doc: 'hi' } });
  const gone = {
    ...row(uuid7(), { collection_id: b, kind: 'page', block_props: { preset: 'ink' } }),
    deleted_at: '2026-11-08T11:00:00Z',
  };

  it('reads the style of each live page block, by collection', () => {
    const { styles } = pageStylesFrom([pageA, text, pageB], null);
    expect([...styles.keys()].sort()).toEqual([a, b].sort());
    expect(styles.get(a)).toEqual(normalizePageStyle({ preset: 'dusk' }));
    expect(styles.get(b)!.texture).toBe('grain');
    expect(pageStylesFrom([gone], null).styles.size).toBe(0);
  });

  it('gives back the same map when no page block changed', () => {
    const first = pageStylesFrom([pageA, text, pageB], null);
    const again = pageStylesFrom(
      [structuredClone(pageA), { ...text, block_props: { doc: 'typed' } }, pageB],
      first,
    );
    expect(again.styles).toBe(first.styles);
  });

  it('replaces only the style that changed', () => {
    const first = pageStylesFrom([pageA, pageB], null);
    const next = pageStylesFrom([pageA, { ...pageB, block_props: { texture: 'dots' } }], first);
    expect(next.styles).not.toBe(first.styles);
    expect(next.styles.get(a)).toBe(first.styles.get(a));
    expect(next.styles.get(b)!.texture).toBe('dots');
  });
});

describe('usePageStyles', () => {
  it('follows page style writes and ignores the rest, sharing one read', async () => {
    const { account } = await offlineAccount(uuid7());
    const [home, attic, lamp] = [uuid7(), uuid7(), uuid7()];
    const [page, text] = [uuid7(), uuid7()];
    await seed(account, [
      { entity: 'items', row: row(lamp, { type: 'image', title: 'Lamp' }) },
      { entity: 'collections', row: row(home, { name: 'Home' }) },
      { entity: 'collections', row: row(attic, { name: 'Attic' }) },
      {
        entity: 'page_blocks',
        row: row(page, { collection_id: home, kind: 'page', block_props: { preset: 'sunrise' } }),
      },
      { entity: 'page_blocks', row: row(text, { collection_id: home, kind: 'text' }) },
    ]);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return usePageStyles(account);
    });
    const second = renderHook(() => usePageStyles(account));
    await waitFor(() => expect(result.current.get(home)?.preset).toBe('sunrise'));
    const first = result.current;
    expect(second.result.current).toBe(first);
    const settled = renders;

    // A keystroke in a text block and a library write: the same map, no render.
    await act(async () => {
      await account.write('page_blocks', text, { block_props: { doc: 'typed' } });
      await account.write('items', lamp, { title: 'Brass lamp' });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(result.current).toBe(first);
    expect(renders).toBe(settled);

    // The page's style: only Home's style object is new.
    await act(async () => {
      await account.write('page_blocks', page, {
        block_props: { backdrop: { kind: 'gradient', value: 'sunrise', live: true } },
      });
    });
    await waitFor(() => expect(result.current.get(home)?.backdrop.live).toBe(true));
    expect(result.current).not.toBe(first);
    second.unmount();
  });
});

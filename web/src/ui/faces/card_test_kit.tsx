// Test helpers for the card face suites (card_faces, note_snippet, placard_flip): one card in
// the app's contexts, with the library rows it reads.
import type { Row } from '@saver/extension/sync/merge';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Card, cardHeight } from '@/ui/library/Card';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import type { CaptionStyle, FaceId, Fit } from './ids';

export function stubBrowser() {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

export function media({ fine = true, reduced = false } = {}) {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('prefers-reduced-motion') ? reduced : q.includes('pointer: fine') && fine,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
}

export const item = (fields: Partial<Row>): Row =>
  ({
    id: 'item-1',
    type: 'image',
    title: null,
    body_md: null,
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    created_at: '2026-11-03T09:00:00Z',
    ...fields,
  }) as Row;

export const asset = (role: string, fields: Partial<Row> = {}): Row =>
  ({
    id: `a-${role}`,
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/jpeg',
    sha256: `sha-${role}`,
    width: 800,
    height: 600,
    ...fields,
  }) as Row;

export interface DrawOptions {
  width?: number;
  height?: number;
  face?: FaceId;
  caption?: CaptionStyle;
  names?: boolean;
  fit?: Fit;
  assets?: Row[];
  products?: Row[];
  auctions?: Row[];
}

export function draw(row: Row, o: DrawOptions = {}) {
  const width = o.width ?? 260;
  const assets = o.assets ?? [];
  const opts = { face: o.face, caption: o.caption, names: o.names, fit: o.fit };
  const height = o.height ?? cardHeight(row, assets, width, opts);
  const handlers = { onPointer: vi.fn(), onOpen: vi.fn(), onActivate: vi.fn() };
  const organize = { restoreFromTrash: vi.fn(() => Promise.resolve()), setFavorite: vi.fn() };
  const app = {
    library: {
      assets: new Map([[row.id, assets]]),
      products: new Map((o.products ?? []).map((p) => [p.item_id as string, p])),
      auctions: new Map((o.auctions ?? []).map((a) => [a.item_id as string, a])),
      index: { collections: [], memberships: new Map() },
    },
    cache: { url: () => new Promise(() => {}) },
    organize,
    notify: vi.fn(),
    prefs: { collections: {} },
  } as unknown as AppState;
  const ui = { openItem: vi.fn(), confirm: vi.fn() } as unknown as UiState;
  const view = render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui}>
        <TipProvider>
          <Card item={row} width={width} height={height} selected={false} {...handlers} {...opts} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  const host = view.container.querySelector<HTMLElement>(`[data-item="${row.id}"]`)!;
  const frame = host.querySelector<HTMLElement>('.card-frame')!;
  return { ...view, host, frame, height, width, handlers, organize };
}

export const px = (v: string | undefined) => parseFloat(v || '0') || 0;

/**
 * The height a stack of blocks takes, from their inline sizes: a block with a height is that
 * tall; any other adds its padding and its children's heights and margins. Absolute blocks
 * (overlays) take no room.
 */
export function stacked(el: HTMLElement): number {
  if (el.style.height) return px(el.style.height);
  let sum = px(el.style.paddingTop) + px(el.style.paddingBottom);
  const pad = el.style.padding;
  if (pad && !el.style.paddingTop) {
    const parts = pad.split(' ').map(px);
    sum = parts[0] + (parts.length > 2 ? parts[2] : parts[0]);
  }
  for (const child of el.children) {
    const c = child as HTMLElement;
    if (/\babsolute\b/.test(c.getAttribute('class') ?? '')) continue;
    sum += stacked(c) + px(c.style.marginTop) + px(c.style.marginBottom);
  }
  return sum;
}

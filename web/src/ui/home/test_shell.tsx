// Test code only: a small library and the providers the shell's components read (the app, the
// search, the collection looks and tooltips), for the sidebar and search tests.
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { ReactNode } from 'react';
import { LibraryIndex } from '@/core/scope';
import { StackIndex } from '@/core/stacks';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { collectionLook, type CollectionLook } from '@/ui/look/identity';
import { SearchContext, useSearchState, type SearchApi } from '@/ui/search/context';
import type { Scope } from '@/core/scope';
import { LooksContext } from './useShellLook';

export const cal = { timeZone: 'UTC', firstWeekday: 1 };

export function shellLibrary(collectionCount = 3) {
  const names = [
    'Lisbon trip',
    'Home',
    'Kitchen',
    'Garden',
    'Studio',
    'Books',
    'Ceramics',
    'Lamps',
    'Rugs',
    'Tiles',
  ];
  const collections = names.slice(0, collectionCount).map((name, i) => ({
    id: uuid7(),
    name,
    parent_id: null,
    sort_key: String.fromCharCode(97 + i),
    deleted_at: null,
  }));
  let n = 0;
  const item = (type: string, extra: Record<string, unknown> = {}) => ({
    id: uuid7(),
    type,
    title: `${type} ${++n}`,
    created_at: new Date(Date.UTC(2026, 10, 1, n)).toISOString(),
    deleted_at: null,
    ...extra,
  });
  const items = [item('image'), item('image'), item('note'), item('product'), item('bookmark')];
  const tags = [
    {
      id: uuid7(),
      item_id: items[0].id,
      tag: 'Brass',
      tag_norm: 'brass',
      added_at: '1',
      deleted_at: null,
    },
  ];
  const memberships = collections.length
    ? [{ id: uuid7(), item_id: items[0].id, collection_id: collections[0].id, deleted_at: null }]
    : [];
  const index = new LibraryIndex({
    items: items as Row[],
    collections: collections as Row[],
    item_collections: memberships as Row[],
    item_tags: tags as Row[],
    reading_content: [],
  });
  return { index, collections, items };
}

export function fakeApp(index: LibraryIndex, overrides: Partial<AppState> = {}): AppState {
  return {
    library: {
      ready: true,
      index,
      assets: new Map(),
      rules: [],
      products: new Map(),
      auctions: new Map(),
      devices: new Map(),
      stacks: new StackIndex([], []),
    },
    calendar: cal,
    prefs: DEFAULT_PREFS,
    setPrefs: () => {},
    notify: () => {},
    local: { searches: { put: async () => undefined } },
    organize: {},
    ...overrides,
  } as unknown as AppState;
}

export function looksOf(index: LibraryIndex): Map<string, CollectionLook> {
  return new Map(
    index.collections.map((c) => [
      c.id,
      collectionLook({ id: c.id, name: c.name as string, style: null }, 'light'),
    ]),
  );
}

function SearchHost({
  origin,
  onExit,
  onFocus,
  expose,
  children,
}: {
  origin: Scope;
  onExit?(): void;
  onFocus?(): void;
  expose?(api: SearchApi): void;
  children: ReactNode;
}) {
  const api = useSearchState({ origin, onExit: onExit ?? (() => {}), onFocus });
  expose?.(api);
  return <SearchContext.Provider value={api}>{children}</SearchContext.Provider>;
}

export function Shell({
  app,
  looks = null,
  origin = { kind: 'inbox' },
  onExit,
  onFocus,
  expose,
  children,
}: {
  app: AppState;
  looks?: Map<string, CollectionLook> | null;
  origin?: Scope;
  onExit?(): void;
  onFocus?(): void;
  expose?(api: SearchApi): void;
  children: ReactNode;
}) {
  return (
    <AppContext.Provider value={app}>
      <LooksContext.Provider value={looks}>
        <TipProvider delayDuration={0}>
          <SearchHost origin={origin} onExit={onExit} onFocus={onFocus} expose={expose}>
            {children}
          </SearchHost>
        </TipProvider>
      </LooksContext.Provider>
    </AppContext.Provider>
  );
}

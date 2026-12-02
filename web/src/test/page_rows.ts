// Tests of collection pages give the page's rows through the app context they build
// (`library.pageBlocks` and `library.places`, by collection), where the app reads them from the
// account database (data/library.ts usePageRows). A test mocks '@/data/library' with this
// `usePageRows`, so a rerender with new rows shows them, as the live query would.
import type { Row } from '@saver/extension/sync/merge';
import type { CollectionPageRows } from '@/data/library';
import { useApp } from '@/ui/app/context';

const NONE: Row[] = [];

export function usePageRowsFromApp(
  _account: unknown,
  id: string | null,
  belowKey = '',
): CollectionPageRows {
  const library = useApp().library as unknown as {
    pageBlocks?: Map<string, Row[]>;
    places?: Map<string, Row[]>;
  };
  const below = belowKey ? belowKey.split(',') : [];
  return {
    blocks: (id && library.pageBlocks?.get(id)) || NONE,
    places: (id && library.places?.get(id)) || NONE,
    below: {
      blocks: below.flatMap((b) => library.pageBlocks?.get(b) ?? NONE),
      places: below.flatMap((b) => library.places?.get(b) ?? NONE),
    },
  };
}

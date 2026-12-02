// @vitest-environment jsdom
// vitest:collection_block (WP-10.33, ADR-0018 §4): a child collection's card on its parent's
// page draws the Home card and opens the child; a missing, deleted or moved-out collection draws
// nothing, and the stored block shows again when the collection comes back.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import type { Block, Page } from '@/core/page/model';
import type { PageEditor } from '@/core/page/editor';
import { treeLibrary, type TreeSpec } from '@/test/tree';
import { fakeApp, looksOf, Shell } from '@/ui/home/test_shell';
import { PageContext, type PageContextValue } from '../context';
import { CollectionBlock } from './CollectionBlock';

vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
const NO_STYLES = new Map();
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => NO_STYLES }));
afterEach(cleanup);

const base: TreeSpec = {
  collections: [
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
    ['Office', null],
  ],
  items: [['towel', ['Bathroom']]],
};

function draw(spec: TreeSpec, target = 'Bathroom') {
  const lib = treeLibrary(spec);
  const block = {
    id: 'b1',
    kind: 'collection',
    parent: null,
    key: 'V',
    props: { collection_id: lib.refs.id(target), size: 'm' },
    row: {} as Row,
    children: [],
  } as Block;
  const ctx = { collectionId: lib.refs.id('Apartment') } as unknown as PageContextValue;
  render(
    <Shell app={fakeApp(lib.index)} looks={looksOf(lib.index)}>
      <PageContext.Provider value={ctx}>
        <CollectionBlock
          block={block}
          page={{} as Page}
          editor={{} as PageEditor}
          index={0}
          parent={null}
        />
      </PageContext.Provider>
    </Shell>,
  );
  return lib;
}

describe('CollectionBlock', () => {
  it('draws the child card, which opens its page', () => {
    const lib = draw(base);
    const card = screen.getByRole('link', { name: /^Bathroom, 1 item/ });
    expect(card.getAttribute('href')).toBe(`#/c/${lib.refs.id('Bathroom')}`);
  });

  it('draws nothing for a collection that moved out, was deleted or is not below the page', () => {
    draw({
      ...base,
      collections: [
        ['Apartment', null],
        ['Bathroom', 'Office'],
        ['Office', null],
      ],
    });
    expect(document.querySelector('[data-block-kind="collection"]')).toBeNull();
    cleanup();
    draw(
      {
        ...base,
        collections: [
          ['Apartment', null],
          ['Office', null],
        ],
      },
      'Bathroom',
    );
    expect(document.querySelector('[data-block-kind="collection"]')).toBeNull();
    cleanup();
    draw(base, 'Office');
    expect(document.querySelector('[data-block-kind="collection"]')).toBeNull();
  });

  it('shows again when the collection comes back under the page', () => {
    draw(base);
    expect(document.querySelector('[data-block-kind="collection"]')).not.toBeNull();
  });
});

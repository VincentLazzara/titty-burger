// Which component draws each kind of block on a collection page (WP-10.15, ADR-0013 §3). Every
// block component takes the same props; it reads the rest of the page (containers, the tab, the
// inspector, `run`) from usePage(). Tabs draw in the tab bar and nodes on their board, so neither
// has a block component. A row whose layout is `notebook` is a notebook (core/page/notebook.ts).
import type { ComponentType } from 'react';
import type { PageEditor } from '@/core/page/editor';
import type { Block, BlockKind, Page } from '@/core/page/model';
import { isNotebook } from '@/core/page/notebook';
import { BoardBlock } from './BoardBlock';
import { CollectionBlock } from './CollectionBlock';
import { DividerBlock } from './DividerBlock';
import { LinkBlock } from './LinkBlock';
import { NotebookBlock } from './NotebookBlock';
import { RowBlock } from './RowBlock';
import { TextBlock } from './TextBlock';

export interface BlockProps {
  block: Block;
  page: Page;
  editor: PageEditor;
  /** Its index among the blocks of its container (the page body or a tab). */
  index: number;
  /** Its container: null for the page body, else a tab id. */
  parent: string | null;
}

export type BlockComponent = ComponentType<BlockProps>;

export const BLOCK_COMPONENTS: Partial<Record<BlockKind, BlockComponent>> = {
  row: RowBlock,
  text: TextBlock,
  divider: DividerBlock,
  link: LinkBlock,
  board: BoardBlock,
  collection: CollectionBlock,
};

export function blockComponent(
  kind: BlockKind,
  props: Record<string, unknown> = {},
): BlockComponent | null {
  if (isNotebook({ kind, props })) return NotebookBlock;
  return BLOCK_COMPONENTS[kind] ?? null;
}

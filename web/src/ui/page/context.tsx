// What every part of a collection page reads (WP-10.15, ADR-0013 §3): the collection, its page
// model and editor, the tab on show, the block that has focus, the inspector's state, and the
// text editors of the text blocks, so the Format panel and the floating toolbar can act on the
// one in use. Edits go through `run`, one after another (an edit started while another is saving
// would join it, review of WP-10.14), and a failure shows in the toast line.
import type { Row } from '@saver/extension/sync/merge';
import type { Editor as TiptapEditor } from '@tiptap/react';
import { createContext, useContext } from 'react';
import type { PageEditor } from '@/core/page/editor';
import type { Block, Page } from '@/core/page/model';
import type { PageStyle } from '@/core/page/style';
import type { TabLayout } from '@/core/page/tabs';
import type { Container } from './controller';

export const INSPECTOR_TABS = ['insert', 'format', 'style', 'info'] as const;
export type InspectorTab = (typeof INSPECTOR_TABS)[number];

export interface InspectorState {
  open: boolean;
  tab: InspectorTab;
  setOpen(open: boolean): void;
  setTab(tab: InspectorTab): void;
  /** Opens the inspector on `tab`. */
  show(tab: InspectorTab): void;
}

/** A text block's editor (Tiptap, one per block). */
export type TextEditorHandle = TiptapEditor;

/** Where a new block goes: a container (null: the page body) and an index among its blocks. */
export interface BlockPlace {
  parent: string | null;
  /** A fallback: the editor goes by the neighbour below when there is one (P8, 2026-11-29). */
  index: number;
  /** The shown block it goes right after, or right before (editor.ts Position). */
  after?: string;
  before?: string;
}

/**
 * The place at `index` of the blocks shown, by its neighbours' ids: the shown list can differ
 * from the stored one (blocks on every tab, the Cards tab), so an index alone lands elsewhere
 * (the 2026-11-29 index-handoff sweep).
 */
export function placeAt(
  shown: readonly { id: string }[],
  parent: string | null,
  index: number,
): BlockPlace {
  if (shown[index]) return { parent, index, before: shown[index].id };
  if (index > 0 && shown[index - 1]) return { parent, index, after: shown[index - 1].id };
  return { parent, index };
}

export interface PageContextValue {
  collectionId: string;
  /** The collection's row; null when it is gone. */
  collection: Row | null;
  page: Page;
  /** The style the page shows: its own, or before the first edit the browser's old one. */
  style: PageStyle;
  editor: PageEditor;
  /** The top-level blocks of the tab on show, in order (not the ones on every tab). */
  blocks: Block[];
  /**
   * The rows of the blocks on every tab and of the tab on show, then "Everything else" where the
   * cards show, with their items in page order.
   */
  containers: Container[];
  /** The tab bar, where the cards show, and the blocks on every tab (core/page/tabs.ts). */
  tabs: TabLayout;
  /** The tab on show shows the cards ("Everything else" and the read-down sections). */
  cardsHere: boolean;
  /** The tab on show: null for the page body (and a page without tabs), else a tab id or CARDS_TAB. */
  activeTabId: string | null;
  setActiveTabId(id: string | null): void;
  focusedBlockId: string | null;
  setFocusedBlockId(id: string | null): void;
  inspector: InspectorState;
  /** A text block calls it with its editor when it mounts and with null when it goes. */
  registerTextEditor(blockId: string, editor: TextEditorHandle | null): void;
  /** The text editor of the focused text block, when it has one. */
  activeTextEditor: { blockId: string; editor: TextEditorHandle } | null;
  /** Runs an edit after the ones before it; resolves to its result, or undefined on failure. */
  run<T>(fn: (editor: PageEditor) => Promise<T>): Promise<T | undefined>;
  /**
   * Inserts the block of an insert preset (inspector/inserts.ts) at `at`, by default after the
   * focused block or at the end of the tab; `props` adds to the preset's. Returns the new id.
   */
  insert(
    presetId: string,
    at?: BlockPlace,
    props?: Record<string, unknown>,
  ): Promise<string | undefined>;
  /** Resolves true once the page (rebuilt from the live rows) passes `test`, false on timeout. */
  whenPage(test: (page: Page) => boolean, timeoutMs?: number): Promise<boolean>;
  /** A block just made: it takes focus when it shows (a row its title, text its caret). */
  fresh: string | null;
  markFresh(blockId: string): void;
  clearFresh(): void;
}

export const PageContext = createContext<PageContextValue | null>(null);

export function usePage(): PageContextValue {
  const page = useContext(PageContext);
  if (!page) throw new Error('usePage outside a collection page');
  return page;
}

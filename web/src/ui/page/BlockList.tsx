// The blocks of a collection page's tab, in the user's order (WP-10.15, ADR-0013 §3; Craft: a drag
// handle and a "•••" menu beside every block). Each block shows its handle and menu under the
// pointer or focus: drag the handle (or press Space on it and use the arrows) to move it, and the
// others slide aside (a whiteboard moves as a compact chip); drop it on a tab to move it there. The menu inserts above or below, turns
// it into another style or layout, duplicates, moves it to a tab, or deletes it. Between blocks a
// thin "+" opens the insert menu; a preset dragged from the Insert panel shows where it lands. On a
// page with tabs the menu also shows a block on every tab ("Show on every tab", the user,
// 2026-11-29: "choose ones to have frozen"); FrozenBlocks draws those above every tab's blocks.
// Several blocks select together (editor/BlockSelection.tsx, the user, 2026-11-29: "drag select
// text, edit all of them together"): a drag across blocks, Shift-click, Shift-arrows, ⌘A twice.
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Ellipsis,
  GripVertical,
  PanelTop,
  Presentation,
  Plus,
  Repeat2,
  Rows3,
  Trash2,
  ArrowDownToLine,
  ArrowUpToLine,
} from 'lucide-react';
import { useState } from 'react';
import type { Block } from '@/core/page/model';
import { ROW_LAYOUTS } from '@/core/page/layouts';
import { SEPARATORS } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { canFreeze, moveBlockToTab } from '@/core/page/tabs';
import { isNotebook } from '@/core/page/notebook';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@/ui/kit/menu';
import { Button } from '@/ui/kit/button';
import { Tip } from '@/ui/kit/popover';
import { blockComponent } from './blocks/registry';
import { placeAt, usePage } from './context';
import { dndId, useDragState } from './dnd/state';
import {
  BlockSelectionContext,
  useBlockSelection,
  useBlockSelectionRoot,
} from './editor/BlockSelection';
import { EmptyLine } from './editor/EmptyLine';
import { InsertMenuItems } from './InsertMenu';
import { MoveIntoNotebookItems } from './MoveIntoNotebook';
import { LAYOUT_ICONS, SEPARATOR_ICONS, TEXT_STYLES, textIcon } from './inspector/inserts';
import { tabTitle } from './TabsBar';

export function BlockList() {
  const { blocks } = usePage();
  const drag = useDragState();
  const end = useDroppable({ id: dndId.blocksEnd, data: { type: 'blocksend' } });
  const selection = useBlockSelectionRoot();
  return (
    <BlockSelectionContext.Provider value={selection.api}>
      <div
        className="page-blocks"
        data-dragging={drag.active?.type === 'block' ? '' : undefined}
        {...selection.rootProps}
      >
        {selection.field}
        <SortableContext items={blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
          {blocks.map((b, i) => (
            <div key={b.id}>
              <InsertGap index={i} />
              <BlockShell block={b} index={i} />
            </div>
          ))}
        </SortableContext>
        {blocks.length > 0 && <InsertGap index={blocks.length} />}
        {blocks.length === 0 && <TabEmpty />}
        {blocks.length === 0 && <EmptyLine />}
        <div ref={end.setNodeRef} className={cn(blocks.length ? 'h-2' : 'h-10')} />
      </div>
    </BlockSelectionContext.Provider>
  );
}

/**
 * A tab with nothing on it (audit #35): it says so and offers a row or the Insert panel. The page
 * body of a page without tabs keeps only the empty line.
 */
function TabEmpty() {
  const ctx = usePage();
  // The cards' own tab is not empty: its cards show under this.
  if (!ctx.tabs.tabbed || ctx.activeTabId === ctx.tabs.cardsTab) return null;
  return (
    <div className="page-tab-empty" data-tab-empty="">
      <p className="page-tab-empty-title">{t('page.tabEmpty.title')}</p>
      <p className="page-tab-empty-lead">{t('page.tabEmpty.lead')}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => void ctx.insert('row-row', { parent: ctx.activeTabId, index: 0 })}
        >
          <Rows3 />
          {t('page.tabEmpty.addRow')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full"
          onClick={() => ctx.inspector.show('insert')}
        >
          <Plus />
          {t('page.tabEmpty.insert')}
        </Button>
      </div>
    </div>
  );
}

/** The thin line between blocks: hover shows "+", a dragged preset lights it where it lands. */
function InsertGap({ index }: { index: number }) {
  const ctx = usePage();
  const drag = useDragState();
  const [open, setOpen] = useState(false);
  const lit = drag.active?.type === 'insert' && drag.line === index;
  return (
    <div className="page-gap" data-lit={lit ? '' : undefined} data-open={open ? '' : undefined}>
      <span className="page-gap-line" aria-hidden />
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger asChild>
          <button type="button" className="page-gap-plus" aria-label={t('page.insert.here')}>
            <Plus className="size-3.5" strokeWidth={2.4} aria-hidden />
          </button>
        </MenuTrigger>
        <MenuContent align="center" className="min-w-[220px]">
          <InsertMenuItems
            onPick={(preset, props) =>
              void ctx.insert(preset, placeAt(ctx.blocks, ctx.activeTabId, index), props)
            }
          />
        </MenuContent>
      </Menu>
    </div>
  );
}

/** `frozen`: drawn on every tab (FrozenBlocks), without a handle: it moves in its own tab. */
export function BlockShell({
  block,
  index,
  frozen = false,
}: {
  block: Block;
  index: number;
  frozen?: boolean;
}) {
  const ctx = usePage();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id, data: { type: 'block', blockId: block.id } });
  const [menu, setMenu] = useState(false);
  const selected = useBlockSelection()?.has(block.id) ?? false;
  const Component = blockComponent(block.kind, block.props);
  if (!Component) return null;
  const focused = ctx.focusedBlockId === block.id;
  // A whiteboard is as tall as a screen: it moves as a short chip with its name (the board stays
  // mounted under it, hidden, so nothing reloads), and the blocks around it make room for that.
  const compact = isDragging && block.kind === 'board';
  return (
    <div
      ref={setNodeRef}
      data-block={block.id}
      data-kind={block.kind}
      data-dragging={isDragging ? '' : undefined}
      data-compact={compact ? '' : undefined}
      data-focused={focused ? '' : undefined}
      data-selected={selected ? '' : undefined}
      // A whiteboard, notebook, row or link owns its pointer: the block selection leaves presses
      // there alone (editor/BlockSelection.tsx OWN_POINTER); text and dividers take part.
      data-own-pointer={block.kind === 'text' || block.kind === 'divider' ? undefined : ''}
      data-menu={menu ? '' : undefined}
      data-frozen={frozen ? '' : undefined}
      className="page-block group/block"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onPointerDownCapture={() => !focused && ctx.setFocusedBlockId(block.id)}
      onFocusCapture={() => !focused && ctx.setFocusedBlockId(block.id)}
    >
      <div className="page-block-gutter" hidden={frozen}>
        <Tip label={t('page.block.drag')} side="left">
          <button
            ref={setActivatorNodeRef}
            type="button"
            data-drag-handle=""
            aria-label={t('page.block.drag')}
            className="page-handle"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-4" aria-hidden />
          </button>
        </Tip>
      </div>
      <div className="page-block-menu">
        <BlockMenu block={block} index={index} open={menu} onOpenChange={setMenu} />
      </div>
      {compact && (
        <div className="page-block-chip" aria-hidden>
          <Presentation className="size-4" aria-hidden />
          <span className="truncate">
            {(typeof block.props.title === 'string' && block.props.title.trim()) ||
              t('page.board.untitled')}
          </span>
        </div>
      )}
      <Component
        block={block}
        page={ctx.page}
        editor={ctx.editor}
        index={index}
        parent={block.parent}
      />
    </div>
  );
}

function BlockMenu({
  block,
  index,
  open,
  onOpenChange,
}: {
  block: Block;
  index: number;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const ctx = usePage();
  const { run, page, blocks, activeTabId } = ctx;
  const ids = blocks.map((b) => b.id);
  // By the neighbours' ids, not the index in the list shown (the 2026-11-29 index-handoff sweep).
  const place = (at: number) => placeAt(blocks, activeTabId, at);
  const notebook = isNotebook(block);
  const update = (patch: Record<string, unknown>) =>
    void run((ed) => ed.updateBlock(block.id, patch));
  // On every tab (one the page draws there, not just flagged), it has no place among this tab's
  // blocks: it moves in its own tab, unfrozen. Only a tab's or the body's own blocks freeze.
  const frozen = ctx.tabs.frozen.some((b) => b.id === block.id);
  const freezable = ctx.tabs.tabbed && canFreeze(ctx.page, block);
  const tabs = frozen
    ? []
    : [
        ...(activeTabId !== null ? [{ id: null as string | null, name: t('page.tabs.main') }] : []),
        ...ctx.tabs.order
          .filter((tab) => tab.id !== null && tab.id !== activeTabId)
          .map((tab) => ({ id: tab.id, name: tabTitle(tab.block, ctx.tabs) })),
      ];
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <button type="button" className="page-block-more" aria-label={t('page.block.menu')}>
          <Ellipsis className="size-4" aria-hidden />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-[210px]">
        {freezable && (
          <>
            <MenuCheckboxItem
              checked={frozen}
              onCheckedChange={(on) => update({ frozen: on ? true : null })}
            >
              {t('page.block.everyTab')}
            </MenuCheckboxItem>
            <MenuSeparator />
          </>
        )}
        {!frozen && (
          <>
            <MenuSub>
              <MenuSubTrigger>
                <ArrowUpToLine />
                {t('page.block.insertAbove')}
              </MenuSubTrigger>
              <MenuSubContent>
                <InsertMenuItems onPick={(p, props) => void ctx.insert(p, place(index), props)} />
              </MenuSubContent>
            </MenuSub>
            <MenuSub>
              <MenuSubTrigger>
                <ArrowDownToLine />
                {t('page.block.insertBelow')}
              </MenuSubTrigger>
              <MenuSubContent>
                <InsertMenuItems
                  onPick={(p, props) => void ctx.insert(p, place(index + 1), props)}
                />
              </MenuSubContent>
            </MenuSub>
          </>
        )}
        {((block.kind === 'row' && !notebook) ||
          block.kind === 'text' ||
          block.kind === 'divider') && (
          <MenuSub>
            <MenuSubTrigger>
              <Repeat2 />
              {t('page.block.turnInto')}
            </MenuSubTrigger>
            <MenuSubContent>
              {block.kind === 'row' &&
                ROW_LAYOUTS.map((l) => {
                  const Icon = LAYOUT_ICONS[l];
                  return (
                    <MenuItem key={l} onSelect={() => update({ layout: l })}>
                      <Icon />
                      {t(`page.layout.${l}`)}
                    </MenuItem>
                  );
                })}
              {block.kind === 'text' &&
                TEXT_STYLES.map((s) => {
                  const Icon = textIcon(s);
                  return (
                    <MenuItem
                      key={s}
                      onSelect={() =>
                        update({
                          style: s === 'body' ? null : s,
                          checked: s === 'todo' ? (block.props.checked ?? false) : null,
                        })
                      }
                    >
                      <Icon />
                      {t(`page.text.${s}`)}
                    </MenuItem>
                  );
                })}
              {block.kind === 'divider' &&
                SEPARATORS.map((s) => {
                  const Icon = SEPARATOR_ICONS[s];
                  return (
                    <MenuItem key={s} onSelect={() => update({ style: s })}>
                      <Icon />
                      {t(`page.separator.${s}`)}
                    </MenuItem>
                  );
                })}
            </MenuSubContent>
          </MenuSub>
        )}
        {block.kind === 'text' && <MoveIntoNotebookItems block={block} />}
        {/* A notebook's copy would hold none of its pages. */}
        {!notebook && (
          <MenuItem onSelect={() => void run((ed) => ed.duplicateBlock(block.id))}>
            <Copy />
            {t('page.block.duplicate')}
          </MenuItem>
        )}
        {tabs.length > 0 && (
          <MenuSub>
            <MenuSubTrigger>
              <PanelTop />
              {t('page.block.moveToTab')}
            </MenuSubTrigger>
            <MenuSubContent>
              {tabs.map((tab) => (
                // The derived Cards tab gets its block first (core/page/tabs.ts).
                <MenuItem
                  key={tab.id ?? 'body'}
                  onSelect={() =>
                    void run((ed) =>
                      ed.transaction((tx) => moveBlockToTab(tx, page, ctx.tabs, block.id, tab.id)),
                    )
                  }
                >
                  {tab.name}
                </MenuItem>
              ))}
            </MenuSubContent>
          </MenuSub>
        )}
        {!frozen && (
          <>
            <MenuItem
              disabled={index === 0}
              onSelect={() => void run((ed) => ed.moveBlock(block.id, place(index - 1), ids))}
            >
              <ArrowUp />
              {t('page.block.moveUp')}
            </MenuItem>
            <MenuItem
              disabled={index === ids.length - 1}
              onSelect={() =>
                void run((ed) =>
                  ed.moveBlock(
                    block.id,
                    { parent: activeTabId, index: index + 1, after: ids[index + 1] },
                    ids,
                  ),
                )
              }
            >
              <ArrowDown />
              {t('page.block.moveDown')}
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        <MenuItem danger onSelect={() => void run((ed) => ed.deleteBlock(block.id))}>
          <Trash2 />
          {t('page.block.delete')}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

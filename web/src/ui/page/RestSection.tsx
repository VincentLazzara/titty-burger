// Under the rows of a collection page (WP-10.15, ADR-0013 §3; the user, 2026-11-07: "all unrowed
// ones go beneath the rows, rows are pinned to top"): "Everything else", the items in no row,
// in its own layout (masonry by default, as the library shows them). Its title is the page's to
// rename. With every item in a row it is one quiet line that opens into a drop zone while cards
// are dragged; a collection nobody arranged shows no title, only its card size. Whether the
// collection has items, and rows, is the whole page's: a tab without rows is not "empty". On a page
// with tabs it shows where the cards are (core/page/tabs.ts: their own tab by default), with the
// menu that moves them (CardsPlace.tsx).
import { useMemo, useRef, useState } from 'react';
import { layoutHasSize } from '@/core/page/layouts';
import { collapseStacks, type StackIndex } from '@/core/stacks';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { CardsPlaceMenu } from './CardsPlace';
import { REST, type Container } from './controller';
import { usePage } from './context';
import { useDragState } from './dnd/state';
import { InlineText } from './InlineText';
import { restLook } from './items/geometry';
import { ItemField, type StackEntry } from './items/ItemField';
import { LayoutPicker, LookButton, SizeSlider } from './items/LookControls';
import { useToolbarFit } from './items/toolbar_fit';
import { REST_LAYOUTS } from './PageHeader';

/** "Everything else" with each shown stack as one entry, and those stacks by top member. */
export function collapseRest(
  rest: Container,
  index: StackIndex | undefined,
): { container: Container; stacks?: ReadonlyMap<string, StackEntry> } {
  if (!index) return { container: rest };
  const entries = collapseStacks(rest.items, index, { active: true });
  if (entries.every((e) => e.kind === 'item')) return { container: rest };
  const stacks = new Map<string, StackEntry>();
  const items = entries.map((e) => {
    if (e.kind === 'item') return e.item;
    stacks.set(e.members[0].id, e);
    return e.members[0];
  });
  return { container: { ...rest, items }, stacks };
}

export function RestSection() {
  const ctx = usePage();
  const { page, style, run, containers, whenPage } = ctx;
  const drag = useDragState();
  const { library } = useApp();
  const rest = containers.find((c) => c.id === REST) ?? { id: REST, block: null, items: [] };
  // A stack collapses here only, never in a row (R-25): its top member stands for it.
  const stacked = useMemo(() => collapseRest(rest, library.stacks), [rest, library.stacks]);
  // The whole collection's, not the tab's: every member, and the rows of every tab.
  const members = page.rowOf.size;
  const arranged = page.rows.size > 0;
  const allInRows = members > 0 && rest.items.length === 0;
  const title = style.restTitle ?? t('page.rest.title');
  const layout = style.restLayout;
  // The size slider shows its value while it moves and writes once, when it is let go: one undo
  // step per drag (the page style has no merging of quick edits as a row's props have).
  const [sizeDraft, setSizeDraft] = useState<number | null>(null);
  // A long name folds the toolbar as a row's does (no blank band under the title).
  const header = useRef<HTMLElement>(null);
  useToolbarFit(header);
  const size = sizeDraft ?? style.restSize;
  const commitSize = (v: number) =>
    void run(async (ed) => {
      await ed.setStyle({ rest_size: v });
      return true;
    })
      // A failed write (run gives undefined) shows the stored size again at once.
      .then((ok) => ok && whenPage((p) => p.style.restSize === v, 1500))
      .finally(() => setSizeDraft((d) => (d === v ? null : d)));
  const setLayout = (v: string) => void run((ed) => ed.setStyle({ rest_layout: v }));
  const dragging = drag.active?.type === 'item';
  const tabbed = ctx.tabs.tabbed;
  // An empty tab says so itself (BlockList): no "Everything is in a row." under it, except as the
  // drop zone while cards are dragged (audit #35). The cards' own tab has only them to show.
  const own = tabbed && ctx.activeTabId === ctx.tabs.cardsTab;
  if (tabbed && !own && ctx.blocks.length === 0 && allInRows && !dragging) return null;
  return (
    <section
      className={cn('page-rest', !arranged && 'page-rest-alone')}
      data-layout={layout}
      aria-label={title}
    >
      {arranged && rest.items.length > 0 && (
        <header ref={header} className="page-row-header group/rest">
          <div className="page-row-heading page-row-title-line flex items-baseline gap-2.5">
            {/* The name itself, not a placeholder that a dark page hides (feedback 2026-11-17:
                "23 is just floating number"); keeping the default name stores nothing. */}
            <InlineText
              value={title}
              placeholder={t('page.rest.title')}
              aria-label={t('page.rest.rename')}
              maxLength={120}
              onCommit={(v) =>
                void run((ed) =>
                  ed.setStyle({ rest_title: v && v !== t('page.rest.title') ? v : null }),
                )
              }
              className="page-row-title"
              wrapClassName="min-w-0"
            />
            <span className="page-count tabular-nums">{rest.items.length}</span>
          </div>
          <div
            className="page-row-tools page-row-tools-full"
            role="toolbar"
            aria-label={t('page.rest.toolbar')}
          >
            <LayoutPicker
              layouts={REST_LAYOUTS}
              value={layout}
              onLayout={setLayout}
              label={t('page.rest.layout')}
            />
            {layoutHasSize(layout) && (
              <div className="flex w-20 items-center">
                <SizeSlider
                  value={size}
                  label={t('page.row.size')}
                  onValueChange={setSizeDraft}
                  onValueCommit={commitSize}
                />
              </div>
            )}
            <CardsPlaceMenu />
          </div>
          <LookButton
            layout={layout}
            label={t('page.rest.toolbar')}
            layoutLabel={t('page.rest.layout')}
            layouts={REST_LAYOUTS}
            onLayout={setLayout}
            size={size}
            onSize={setSizeDraft}
            onSizeCommit={commitSize}
            extra={tabbed ? <CardsPlaceMenu /> : undefined}
          />
        </header>
      )}
      {!arranged && rest.items.length > 0 && (layoutHasSize(layout) || tabbed) && (
        // The page head switches the layout; the card size is here, named on screen. A link list
        // has no size (one line of text per item), so it shows none (design review 2026-11-13).
        <div className="page-rest-tools">
          {layoutHasSize(layout) && (
            <>
              <span className="page-rest-size-label" aria-hidden>
                {t('view.density')}
              </span>
              <SizeSlider
                value={size}
                label={t('view.density')}
                onValueChange={setSizeDraft}
                onValueCommit={commitSize}
                className="w-24"
              />
            </>
          )}
          <CardsPlaceMenu />
        </div>
      )}
      <ItemField
        container={stacked.container}
        stacks={stacked.stacks}
        look={restLook(layout, size)}
        label={title}
        quiet={allInRows}
        empty={
          allInRows ? (
            <span className="page-empty-hint">
              <span className="page-empty-line">{t('page.rest.empty')}</span>
              {dragging && (
                <span className="text-[12px] text-muted">{t('page.rest.emptyHint')}</span>
              )}
            </span>
          ) : (
            <span className="page-empty-hint">
              <span className="text-[13.5px] font-medium text-ink/75">{t('empty.collection')}</span>
            </span>
          )
        }
      />
    </section>
  );
}

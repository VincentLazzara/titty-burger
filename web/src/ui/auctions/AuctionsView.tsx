// Auctions (F1, R-34 to R-36, 07 §4.8): the saved lots by priority, one order that never changes
// (WP-10.37, feedback B1): tiers S, A, B and C with their max total, then the open lots not ranked,
// "Ending soon" (within 24 h) before "Later", then "Ended" (folded, dimmed), then the tracked
// catalogs (groups.ts). The view has the library's layouts (the Display bar, key `auctions`):
// Grid, Masonry and Justified show each lot as its countdown card (a big picture, the bid, the time
// left and the urgency colors); List is the table (LotRow), where lots move within a tier (the
// shown order goes to PlanEditor.setTier). A right-click on a lot opens the library's item menu
// with the lot's quick actions (LotMenu.tsx). The values are the last ones a device read: the web
// reads no auction site, and says so.
import type { Row } from '@saver/extension/sync/merge';
import { ChevronRight, RefreshCwOff } from 'lucide-react';
import { LayoutGroup, MotionConfig } from 'motion/react';
import {
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import type { Tier } from '@/core/plan';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { clampSize, useDisplay } from '@/ui/display/settings';
import { usePreviewSize } from '@/ui/display/preview';
import { itemEntries } from '@/ui/layout/entries';
import { PlacedGrid, type Mover } from '@/ui/library/Masonry';
import { ItemContextMenu } from '@/ui/library/organize/ItemContextMenu';
import { act } from '@/ui/library/organize/errors';
import { useUi } from '@/ui/library/ui-state';
import { formatPrice } from '@/ui/library/format';
import { TIER_COLOR, usePlanEditor } from '@/ui/content/TierPicker';
import { useEntityRows } from './data';
import { endOfDay } from './format';
import { auctionGroups } from './groups';
import { LotMenuItems } from './LotMenu';
import { LotRow, type AuctionsMode } from './LotRow';
import { savedLots, type Lot } from './lots';
import { AuctionCard, CatalogEntry, trackedOrder } from './TrackedAuctions';
import { useLevelsNow } from './useTick';
import '@/styles/auctions.css';

/** Auctions' Display settings (route.ts viewKey). */
export const AUCTIONS_VIEW = 'auctions';
/** The lot under the pointer: a row of the table or a card. */
const LOT = '[data-lot], [data-item]';

const live = (r: Row) => r.deleted_at == null;

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let up = el?.parentElement ?? null; up; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (overflowY === 'auto' || overflowY === 'scroll') return up;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

export function AuctionsView({ scroller }: { scroller?: RefObject<HTMLElement | null> }) {
  const { library } = useApp();
  const { display } = useDisplay(AUCTIONS_VIEW);
  const entries = useEntityRows('plan_entries');
  const auctions = useEntityRows('auctions');
  const catalogLots = useEntityRows('auction_lots').filter(live);
  const read = savedLots(library.index.items, library, Date.now());
  // Sections and colors change with the levels; the countdowns tick on their own.
  const now = useLevelsNow(read.map((l) => l.endsAt));
  const lots = savedLots(library.index.items, library, now);
  const open = lots.filter((l) => !l.over);
  const today = open.filter((l) => l.endsAt !== null && l.endsAt < endOfDay(now)).length;
  const catalog = new Map(catalogLots.map((l) => [l.id, l]));
  const groups = auctionGroups(lots, entries, new Set(catalog.keys()), now);
  const tiers = new Map(
    entries
      .filter((e) => live(e) && e.item_id != null && e.tier != null)
      .map((e) => [e.item_id as string, e.tier as Tier]),
  );
  const tracked = trackedOrder(auctions);
  const table = display.layout === 'list';

  // The lot a right-click (or a long press) is on: the menu acts on it alone.
  const [target, setTarget] = useState<string | null>(null);
  const aim = (e: React.SyntheticEvent) => {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>(LOT) : null;
    const id = el?.dataset.lot ?? el?.dataset.item ?? null;
    setTarget(id && library.index.byId.has(id) ? id : null);
  };
  const targetItem = target ? library.index.byId.get(target) : undefined;

  const root = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!scroller) own.current = scrollParent(root.current);
  }, [scroller]);
  const grid: Grid = { scroller: scroller ?? own, size: display.size, gap: display.gap };

  // The table's column heads go over its first section.
  const first = table
    ? groups.tiers.length
      ? `tier-${groups.tiers[0][0]}`
      : groups.soon.length
        ? 'soon'
        : groups.later.length
          ? 'later'
          : 'ended'
    : null;
  const lotList = (id: string, list: Lot[], dim?: boolean) =>
    table ? (
      <LotList head={first === id ? 'priority' : undefined} dim={dim}>
        {list.map((l) => (
          <LotRow
            key={l.item.id}
            item={l.item}
            view={l.over ? 'all' : 'priority'}
            tier={tiers.get(l.item.id) ?? null}
            entry={entries.find((e) => live(e) && e.item_id === l.item.id) ?? null}
          />
        ))}
      </LotList>
    ) : (
      <LotCards items={list.map((l) => l.item)} grid={grid} mode={display} dim={dim} />
    );

  return (
    <MotionConfig reducedMotion="user">
      <ItemContextMenu
        selectedIds={targetItem ? [targetItem.id] : []}
        trash={false}
        only={LOT}
        extra={
          targetItem ? (
            <LotMenuItems item={targetItem} tier={tiers.get(targetItem.id) ?? null} />
          ) : undefined
        }
      >
        <div
          ref={root}
          data-auctions-layout={display.layout}
          className={cn('mx-auto w-full pb-16', table ? 'max-w-[1120px]' : 'max-w-[1720px]')}
          onPointerDownCapture={aim}
          onContextMenuCapture={aim}
        >
          <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <h1 className="font-display text-[30px] leading-[1.15] font-normal tracking-[-0.012em]">
                {t('auctions.title')}
              </h1>
              <p className="mt-1 text-[13px] text-muted tabular-nums">
                {today > 0
                  ? t('auctions.summary', {
                      open: t('auctions.openCount', { count: open.length }),
                      today: t('auctions.endToday', { count: today }),
                    })
                  : t('auctions.openCount', { count: open.length })}
              </p>
            </div>
          </header>
          <p className="mt-3 flex items-center gap-1.5 text-[12px] text-muted">
            <RefreshCwOff className="size-3.5 shrink-0" aria-hidden />
            {t('listing.refreshElsewhere')}
          </p>
          <LayoutGroup>
            <div className="mt-7 space-y-9">
              {!lots.length && !tracked.length && <EmptyCard text={t('auctions.noLots')} />}
              {lots.length > 0 && !groups.ranked && (
                <p data-plan-hint="" className="text-[13px] text-muted">
                  {t('plan.none')}
                </p>
              )}
              {groups.tiers.map(([tier, list]) => (
                <TierSection
                  key={tier}
                  tier={tier}
                  list={list}
                  lots={lots}
                  catalog={catalog}
                  table={table}
                  head={first === `tier-${tier}`}
                  grid={grid}
                  mode={display}
                />
              ))}
              {groups.soon.length > 0 && (
                <LotSection id="soon" title={t('auctions.section.soon')} count={groups.soon.length}>
                  {lotList('soon', groups.soon)}
                </LotSection>
              )}
              {groups.later.length > 0 && (
                <LotSection
                  id="later"
                  title={t('auctions.section.later')}
                  count={groups.later.length}
                >
                  {lotList('later', groups.later)}
                </LotSection>
              )}
              {groups.ended.length > 0 && (
                <Ended count={groups.ended.length}>
                  {() => lotList('ended', groups.ended, true)}
                </Ended>
              )}
              {tracked.length > 0 && (
                <section className="space-y-3">
                  <SectionHeading title={t('auctions.tracked')} count={tracked.length} />
                  {tracked.map((a) => (
                    <AuctionCard
                      key={a.id}
                      auction={a}
                      lots={catalogLots.filter((l) => l.auction_id === a.id)}
                    />
                  ))}
                </section>
              )}
            </div>
          </LayoutGroup>
        </div>
      </ItemContextMenu>
    </MotionConfig>
  );
}

interface Grid {
  scroller: RefObject<HTMLElement | null>;
  size: number;
  gap: number;
}

/** A section's lots as countdown cards in the view's layout. */
function LotCards({
  items,
  grid,
  mode,
  dim,
}: {
  items: Row[];
  grid: Grid;
  mode: { layout: string; names: boolean };
  dim?: boolean;
}) {
  const ui = useUi();
  const nav = useRef<Mover | null>(null) as MutableRefObject<Mover | null>;
  const live = usePreviewSize(AUCTIONS_VIEW);
  const layout = mode.layout === 'justified' || mode.layout === 'grid' ? mode.layout : 'masonry';
  return (
    <div data-lot-cards={layout} data-dim={dim || undefined} className="lot-cards">
      <PlacedGrid
        entries={itemEntries(items)}
        mode={layout}
        size={clampSize(live ?? grid.size)}
        gap={grid.gap}
        names={mode.names}
        selection={NONE}
        onPointer={noop}
        onOpen={(item) => ui.openItem(item.id)}
        onActivate={(e, item) => {
          if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
          ui.openItem(item.id);
        }}
        scroller={grid.scroller}
        nav={nav}
      />
    </div>
  );
}

const NONE: ReadonlySet<string> = new Set();
const noop = () => {};

function TierSection({
  tier,
  list,
  lots,
  catalog,
  table,
  head,
  grid,
  mode,
}: {
  tier: Tier;
  list: Row[];
  lots: Lot[];
  catalog: Map<string, Row>;
  table: boolean;
  head: boolean;
  grid: Grid;
  mode: { layout: string; names: boolean };
}) {
  const { notify } = useApp();
  const plan = usePlanEditor();
  const byItem = new Map(lots.map((l) => [l.item.id, l]));
  const shown = list.map((e) => e.id);
  const total = maxTotal(list);
  const saved = list.filter((e) => e.target_kind === 'item');
  const others = list.filter((e) => e.target_kind !== 'item');
  return (
    <LotSection
      id={`tier-${tier}`}
      title={t('plan.tier', { tier })}
      count={list.length}
      lead={
        <span
          aria-hidden
          className={cn(
            'grid size-[22px] place-items-center rounded-[7px] text-[12px] font-bold',
            TIER_COLOR[tier],
          )}
        >
          {tier}
        </span>
      }
      aside={total ? t('plan.maxTotal', { amount: total }) : undefined}
    >
      {table ? (
        <LotList head={head ? 'priority' : undefined}>
          {list.map((e, i) => {
            if (e.target_kind !== 'item')
              return <CatalogEntry key={e.id} entry={e} lot={catalog.get(e.lot_id as string)} />;
            const lot = byItem.get(e.item_id as string)!;
            const move = (to: number) => () =>
              void act(notify, () => plan.setTier(lot.item.id, tier, { index: to, order: shown }));
            return (
              <LotRow
                key={e.id}
                item={lot.item}
                view={lot.over ? 'all' : 'priority'}
                tier={tier}
                entry={e}
                moves={{
                  up: i > 0 ? move(i - 1) : undefined,
                  down: i < list.length - 1 ? move(i + 1) : undefined,
                }}
              />
            );
          })}
        </LotList>
      ) : (
        <>
          {saved.length > 0 && (
            <LotCards
              items={saved.map((e) => byItem.get(e.item_id as string)!.item)}
              grid={grid}
              mode={mode}
            />
          )}
          {others.length > 0 && (
            <ul className="auctions-list mt-3">
              {others.map((e) => (
                <CatalogEntry key={e.id} entry={e} lot={catalog.get(e.lot_id as string)} />
              ))}
            </ul>
          )}
        </>
      )}
    </LotSection>
  );
}

function Ended({ count, children }: { count: number; children: () => ReactNode }) {
  const [showEnded, setShowEnded] = useState(false);
  return (
    <section data-section="ended">
      <h2 className="mb-2.5">
        <button
          type="button"
          aria-expanded={showEnded}
          onClick={() => setShowEnded(!showEnded)}
          // At least 24 px high on a phone (AU-10, e2e:web_touch_targets).
          className="pressable -ml-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[13px] font-semibold text-muted max-md:min-h-6 transition-colors duration-(--auc-dur-fast) outline-none hover:bg-ink/[0.05] hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97] motion-reduce:active:scale-100"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 transition-transform duration-(--auc-dur) motion-reduce:transition-none',
              showEnded && 'rotate-90',
            )}
          />
          {t('auctions.section.ended')}
          <span className="font-normal tabular-nums">{count}</span>
        </button>
      </h2>
      {showEnded && children()}
    </section>
  );
}

/** The sum of a tier's max bids, in the currency most of them use; null without any. */
function maxTotal(list: Row[]): string | null {
  const bids = list.filter((e) => e.max_bid != null && Number.isFinite(Number(e.max_bid)));
  if (!bids.length) return null;
  const counts = new Map<string, number>();
  for (const e of bids) {
    const c = (e.currency as string | null) ?? 'USD';
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const currency = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const sum = bids
    .filter((e) => ((e.currency as string | null) ?? 'USD') === currency)
    .reduce((s, e) => s + Number(e.max_bid), 0);
  return formatPrice(sum, currency, { whole: true });
}

function SectionHeading({
  title,
  count,
  lead,
  aside,
}: {
  title: string;
  count: number;
  lead?: ReactNode;
  aside?: string;
}) {
  return (
    <div className="mb-2.5 flex items-center gap-2.5">
      {lead}
      <h2 className="text-[13px] font-semibold">{title}</h2>
      <span className="text-[12px] text-muted tabular-nums">{count}</span>
      {aside && <span className="ml-auto text-[12px] text-muted tabular-nums">{aside}</span>}
    </div>
  );
}

function LotSection({
  id,
  title,
  count,
  lead,
  aside,
  children,
}: {
  id: string;
  title: string;
  count: number;
  lead?: ReactNode;
  aside?: string;
  children: ReactNode;
}) {
  return (
    <section data-section={id}>
      <SectionHeading title={title} count={count} lead={lead} aside={aside} />
      {children}
    </section>
  );
}

function LotList({
  head,
  dim,
  children,
}: {
  head?: AuctionsMode;
  dim?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {head && (
        <div aria-hidden className="lots-head" data-view={head}>
          <span>{t('auctions.col.lot')}</span>
          <span />
          <span>{t('auctions.col.bid')}</span>
          {head === 'priority' && <span>{t('auctions.col.max')}</span>}
          <span data-col="ends">{t('auctions.col.ends')}</span>
          <span>{t('auctions.col.priority')}</span>
        </div>
      )}
      <ul className="auctions-list" data-dim={dim || undefined}>
        {children}
      </ul>
    </>
  );
}

function EmptyCard({
  text,
  action,
}: {
  text: string;
  action?: { label: string; run: () => void };
}) {
  return (
    <div className="mx-auto flex max-w-[520px] flex-col items-center gap-3 rounded-[18px] bg-surface px-8 py-10 text-center shadow-(--card-shadow)">
      <p className="text-[14px] text-muted">{text}</p>
      {action && (
        <button
          type="button"
          onClick={action.run}
          className="pressable rounded-full bg-ink/[0.06] px-3.5 py-1.5 text-[13px] font-medium transition-colors duration-(--auc-dur-fast) outline-none hover:bg-ink/[0.1] focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.97] motion-reduce:active:scale-100"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

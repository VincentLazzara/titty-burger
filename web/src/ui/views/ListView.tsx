// The list layout (LIB-05 "a simple list option"; WP-10.23, 07 §4.4): one row per item,
// virtualized, Compact (36 px) or Comfortable (56 px with a 40 px thumbnail). Columns: the
// thumbnail, the title (and, comfortable, its site or Brand · Category and tags), the collection,
// the date (relative within a week, the full date in a tip), then the price or a lot's countdown
// at the right edge. The row's quick actions lie over its right edge under the pointer, so the
// price never moves (audit #17, #18). Date groups are 28 px headers; the one in view sticks to the
// top (R-14). A product's thumbnail follows its card: the cut-out contained on the plate unless it
// uses its original (WP-10.19).
import type { Row } from '@saver/extension/sync/merge';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  FileText,
  Heart,
  Image as ImageIcon,
  Link2,
  Pin,
  Quote,
  ShoppingBag,
  StickyNote,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createdMs } from '@/core/scope';
import { cn } from '@/lib/cn';
import { inkFor } from '@/lib/hue';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Countdown } from '@/ui/auctions/Countdown';
import { Tip } from '@/ui/kit/popover';
import { cardKind, catalogMeta, CatalogPrice, catalogPrice, SyncBadge } from '@/ui/library/Card';
import { CardHoverBar } from '@/ui/library/CardHoverBar';
import { useCardDragProps } from '@/ui/library/drag';
import { excerpt, formatDateTime, host, relative } from '@/ui/library/format';
import { STAMP } from '@/ui/library/layout';
import { listingValues } from '@/ui/library/listing';
import type { ViewProps } from '@/ui/library/Masonry';
import { AssetImage, cardAsset, isListing } from '@/ui/library/media';
import type { Stamp } from '@/ui/layout/stamps';
import { usePins } from '@/ui/library/organize/pins';
import '@/styles/layout.css';
import { personTitle } from '../../core/text';

/** A row's thumbnail: the card's picture (a product's cut-out, unless it uses its original). */
export function listThumb(item: Row, assets: Row[] | undefined, product?: Row): Row | null {
  return cardAsset(item, assets, product);
}

export type ListDensity = 'compact' | 'comfortable';
export const LIST_ROW: Record<ListDensity, number> = { compact: 36, comfortable: 56 };
const WEEK = 7 * 86_400_000;

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const shortDateYear = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** "2 hours ago", "yesterday" within a week; then "Aug 25", with the year when not this one. */
export function listDate(ms: number, now = Date.now()): string {
  if (now - ms < WEEK) return relative(Math.min(ms, now), now);
  return new Date(ms).getFullYear() === new Date(now).getFullYear()
    ? shortDate.format(ms)
    : shortDateYear.format(ms);
}

type Line = { kind: 'header'; stamp: Stamp } | { kind: 'item'; index: number };

export function ListView({
  items,
  selection,
  onPointer,
  onOpen,
  onActivate,
  scroller,
  nav,
  density = 'comfortable',
  stamps = [],
  dateOf = createdMs,
}: ViewProps & {
  density?: ListDensity;
  stamps?: readonly Stamp[];
  /** The date a row shows (the sort's: saved or updated). */
  dateOf?: (item: Row) => number;
}) {
  const { library } = useApp();
  const row = LIST_ROW[density];
  const lines: Line[] = useMemo(() => {
    const at = new Map(stamps.map((s) => [s.before, s]));
    const out: Line[] = [];
    items.forEach((_, index) => {
      const stamp = at.get(index);
      if (stamp) out.push({ kind: 'header', stamp });
      out.push({ kind: 'item', index });
    });
    return out;
  }, [items, stamps]);
  const [margin, setMargin] = useState(0);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  // Where the list starts in the scroll area, so the virtual rows line up with the scroll.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !list) return;
    const measure = () =>
      setMargin(list.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (list.parentElement) ro.observe(list.parentElement);
    return () => ro.disconnect();
  }, [scroller, list]);
  const virtual = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (lines[i].kind === 'header' ? STAMP.list : row),
    overscan: 12,
    scrollMargin: margin,
  });
  useEffect(() => virtual.measure(), [virtual, row, lines]);
  nav.current = (from, dir) =>
    Math.min(Math.max(from + (dir === 'up' || dir === 'left' ? -1 : 1), 0), items.length - 1);
  // The group the top of the view is in, for the header that sticks.
  const offset = (virtual.scrollOffset ?? 0) - margin;
  let current: Stamp | null = null;
  if (offset > 0)
    for (const v of virtual.getVirtualItems()) {
      const line = lines[v.index];
      if (v.start - margin > offset) break;
      if (line.kind === 'header') current = line.stamp;
    }
  if (offset > 0 && !current && stamps.length) {
    // The header scrolled out of the rendered window: the last one before the view.
    let y = 0;
    for (const line of lines) {
      if (y > offset) break;
      if (line.kind === 'header') current = line.stamp;
      y += line.kind === 'header' ? STAMP.list : row;
    }
  }
  return (
    <div
      ref={setList}
      data-view="list"
      data-density={density}
      role="listbox"
      aria-multiselectable
      className="list-view relative rounded-2xl bg-surface shadow-(--card-shadow)"
      style={{ height: virtual.getTotalSize() }}
    >
      {current && (
        <div aria-hidden className="list-sticky">
          <div className="list-group">{current.label}</div>
        </div>
      )}
      {virtual.getVirtualItems().map((v) => {
        const line = lines[v.index];
        const top = v.start - margin;
        if (line.kind === 'header')
          return (
            <div
              key={`h-${line.stamp.key}-${line.stamp.before}`}
              role="presentation"
              className="list-group absolute inset-x-0"
              style={{ transform: `translateY(${top}px)`, height: STAMP.list }}
            >
              {line.stamp.label}
            </div>
          );
        const item = items[line.index];
        return (
          <ListRow
            key={item.id}
            item={item}
            assets={library.assets.get(item.id)}
            product={library.products.get(item.id)}
            tags={library.index.labels(item.id).map((l) => l.display)}
            collection={collectionOf(library.index, item.id)}
            selected={selection.has(item.id)}
            selection={selection}
            density={density}
            date={dateOf(item)}
            style={{ transform: `translateY(${top}px)`, height: row }}
            onPointer={onPointer}
            onOpen={onOpen}
            onActivate={onActivate}
          />
        );
      })}
    </div>
  );
}

type Index = ReturnType<typeof useApp>['library']['index'];

/** The first collection an item is in, by the sidebar's order. */
function collectionOf(index: Index, itemId: string): string | null {
  const member = index.memberships.get(itemId);
  if (!member?.size) return null;
  const c = index.collections.find((x) => member.has(x.id));
  return c ? (c.name as string) : null;
}

export function ListRow({
  item,
  assets,
  product,
  tags,
  collection = null,
  selected,
  selection = NONE,
  density = 'comfortable',
  date,
  style,
  onPointer,
  onOpen,
  onActivate,
}: {
  item: Row;
  assets: Row[] | undefined;
  product: Row | undefined;
  tags: string[];
  collection?: string | null;
  selected: boolean;
  /** The selection a drag from this row carries when the row is in it (C13). */
  selection?: ReadonlySet<string>;
  density?: ListDensity;
  /** The date the row shows; the saved date when not given. */
  date?: number;
  style: React.CSSProperties;
  onPointer: ViewProps['onPointer'];
  onOpen: ViewProps['onOpen'];
  onActivate: ViewProps['onActivate'];
}) {
  const { library } = useApp();
  const pins = usePins();
  const asset = listThumb(item, assets, product);
  const listing = isListing(item);
  const auction = listing ? library.auctions.get(item.id) : undefined;
  const values = listing ? listingValues(item, product, auction) : null;
  const meta = listing
    ? [catalogMeta(item, product, auction)]
    : [host(item) ?? t(`type.${item.type as string}`)];
  const ms = date ?? createdMs(item);
  const comfortable = density === 'comfortable';
  const lot = item.type === 'auction' && values?.endsAt != null;
  const drag = useCardDragProps(item, selection);
  return (
    <div
      {...drag}
      role="option"
      aria-selected={selected}
      data-item={item.id}
      tabIndex={-1}
      onMouseDown={(e) => onPointer(e, item)}
      onClick={(e) => onActivate?.(e, item)}
      onDoubleClick={() => onOpen(item)}
      className={cn(
        'card-host list-row group absolute inset-x-0 top-0 grid cursor-pointer items-center outline-none select-none focus-visible:ring-2 focus-visible:ring-accent/55 focus-visible:ring-inset',
        selected && 'is-selected',
      )}
      style={style}
    >
      <div className="list-thumb grid shrink-0 place-items-center overflow-hidden text-muted">
        {asset ? (
          <AssetImage
            asset={asset}
            alt=""
            fit={listing ? 'contain' : 'cover'}
            tint={listing ? 'var(--surface)' : undefined}
            className="size-full"
            imgClassName={listing && asset.role !== 'polished' ? 'p-[8%]' : undefined}
          />
        ) : (
          <KindIcon item={item} />
        )}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[13px] font-medium">
          {pins && item.pin_key != null && (
            <Pin className="size-3 shrink-0 text-mark" aria-label={t('card.pinned')} />
          )}
          {Boolean(item.favorite) && (
            <Heart
              className="size-3 shrink-0 fill-danger text-danger"
              aria-label={t('card.favorite')}
            />
          )}
          <span className="truncate">
            {personTitle(item.title) ||
              excerpt(item.body_md, 80) ||
              t(`type.${item.type as string}`)}
          </span>
          <SyncBadge itemId={item.id} className="shrink-0" />
        </div>
        {comfortable && (
          <div className="truncate text-[12px] text-muted">
            {[...meta, ...tags.map((x) => `#${x}`)].join('  ')}
          </div>
        )}
      </div>
      <div className="list-collection hidden min-w-0 md:block">
        {collection && (
          <span className="list-tag">
            <span className="list-tag-dot" style={{ background: inkFor(collection) }} aria-hidden />
            <span className="truncate">{collection}</span>
          </span>
        )}
      </div>
      <Tip label={formatDateTime(ms)}>
        <span className="list-date hidden text-[12px] text-muted tabular-nums md:block">
          {listDate(ms)}
        </span>
      </Tip>
      <div className="list-end flex items-center justify-end gap-2">
        {listing && (
          <CatalogPrice price={catalogPrice(values)} className="text-[13px] font-medium" />
        )}
        {lot && <Countdown endsAt={values!.endsAt} asOf={values!.asOf} />}
      </div>
      <div className="list-actions">
        <CardHoverBar item={item} compact />
      </div>
    </div>
  );
}

const NONE: ReadonlySet<string> = new Set();

const KIND_ICONS = {
  paper: StickyNote,
  link: Link2,
  file: FileText,
  image: ImageIcon,
  listing: ShoppingBag,
};

function KindIcon({ item }: { item: Row }) {
  const Icon = item.type === 'text' ? Quote : KIND_ICONS[cardKind(item)];
  return <Icon className="size-4" strokeWidth={1.75} aria-hidden />;
}

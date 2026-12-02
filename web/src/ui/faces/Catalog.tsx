// Catalog faces (WP-10.19, 07 §4.5): products and auction lots on one plate, the cut-out
// (transparent) or the original contained, then Brand · Category (a lot: its house and its time
// left) and the name with the price, all inside the card. The value has a dot when it may be out
// of date and is dimmed when nobody has checked it (SHOP-04). The countdown face (Home's lot
// face) sets the house as a muted dot and name and the time left as an urgency chip (R-36).
import type { Row } from '@saver/extension/sync/merge';
import { LoaderCircle } from 'lucide-react';
import type { CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { formatPrice, host, siteName } from '@/ui/library/format';
import { HouseBadge } from '@/ui/library/HouseBadge';
import { houseOf } from '@/ui/library/house';
import { listingValues, STALE_AFTER_MS, type ListingValues } from '@/ui/library/listing';
import { AssetImage, catalogAsset, useCutoutRunning } from '@/ui/library/media';
import { CATALOG, typeLabel } from './layout';
import { HouseDot, LotChip } from './LotChip';

/** "3d 4h left", "5h 12m left", "7m left", "Ended"; null without an end time. */
export function timeLeft(
  endsAt: number | null,
  status: string | null,
  now = Date.now(),
): string | null {
  if (status === 'closed' || status === 'ended') return t('card.ended');
  if (endsAt == null) return null;
  const left = endsAt - now;
  if (left <= 0) return t('card.ended');
  const m = Math.floor(left / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return t('card.left.days', { d, h });
  if (h > 0) return t('card.left.hours', { h, m: m % 60 });
  return t('card.left.minutes', { m: Math.max(1, m) });
}

/** A catalog price as the cards show it: whole prices without cents, and how fresh it is. */
export interface CatalogPriceValue {
  text: string;
  /** `stale` may be out of date (a dot); `unchecked` nobody has checked (dimmed). */
  state: 'fresh' | 'stale' | 'unchecked';
}

export function catalogPrice(v: ListingValues | null, now = Date.now()): CatalogPriceValue | null {
  const text = v?.amount != null ? formatPrice(v.amount, v.currency, { whole: true }) : null;
  if (!text) return null;
  if (v?.asOf == null) return { text, state: 'unchecked' };
  return { text, state: now - v.asOf > STALE_AFTER_MS ? 'stale' : 'fresh' };
}

/** A product's or lot's price, or its current bid, with a dot when it may be out of date. */
export function CatalogPrice({
  price,
  className,
}: {
  price: CatalogPriceValue | null;
  className?: string;
}) {
  if (!price) return null;
  return (
    <span
      data-price={price.state}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 tabular-nums',
        price.state === 'unchecked' ? 'text-muted opacity-70' : 'text-ink',
        className,
      )}
    >
      {price.state === 'stale' && <span className="size-1.5 rounded-full bg-danger" aria-hidden />}
      {price.text}
    </span>
  );
}

/** What a catalog card says above its name: Brand · Category (the shop, else the site). */
export function catalogMeta(item: Row, product: Row | undefined, auction?: Row): string {
  const category = typeof product?.category === 'string' ? product.category.trim() : '';
  const house = item.type === 'auction' ? houseOf(item, auction) : null;
  const brand =
    house?.name ||
    (typeof product?.shop === 'string' && product.shop.trim()) ||
    siteName(item) ||
    host(item) ||
    typeLabel(item.type);
  return category ? t('catalog.meta', { brand, category }) : brand;
}

/**
 * A catalog card's caption: Brand · Category (a lot: its house badge, and its time left), then
 * the name with the price or current bid. `lines: 1` is the name and price alone (a small tile).
 * `nameLines: 2` lets a long name wrap onto a second line (a narrow card), the price beside its
 * first line. `countdown`: the lot's house as a dot and name, and its time left as a chip.
 */
export function CatalogCaption({
  item,
  lines = 2,
  nameLines = 1,
  name: named,
  countdown = false,
  className,
  style,
}: {
  item: Row;
  lines?: 1 | 2;
  nameLines?: 1 | 2;
  /** The name to show, for an item that is not a listing (a card beside catalog tiles). */
  name?: string;
  countdown?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const { library } = useApp();
  const product = library.products.get(item.id);
  const auction = library.auctions.get(item.id);
  const v = listingValues(item, product, auction);
  const lot = item.type === 'auction';
  const house = lot ? houseOf(item, auction) : null;
  const category = typeof product?.category === 'string' ? product.category.trim() : '';
  const meta = catalogMeta(item, product, auction);
  const left = lot && v && !countdown ? timeLeft(v.endsAt, v.status) : null;
  const name =
    named ??
    (item.title as string | null) ??
    (item.source_title as string | null) ??
    t('card.untitled');
  return (
    <div data-catalog-caption="" className={cn('min-w-0', className)} style={style}>
      {lines === 2 && (
        <div
          className="flex min-w-0 items-center gap-2 text-[13px] leading-[18px] text-muted"
          style={{ height: CATALOG.meta }}
        >
          {countdown && lot ? (
            <>
              <HouseDot item={item} className="min-w-0 flex-1" />
              {!house && <span className="min-w-0 flex-1 truncate">{meta}</span>}
              <LotChip item={item} className="ml-auto" />
            </>
          ) : house ? (
            <span className="flex min-w-0 items-center gap-1">
              <HouseBadge
                house={house}
                className="mt-0 min-w-0 px-1 py-0 text-[11px] leading-[16px]"
              />
              {category && <span className="truncate">{`· ${category}`}</span>}
            </span>
          ) : (
            <span className="min-w-0 truncate" title={meta}>
              {meta}
            </span>
          )}
          {left && (
            <span data-time-left="" className="ml-auto shrink-0 tabular-nums">
              {left}
            </span>
          )}
        </div>
      )}
      <div
        className={cn('flex min-w-0 gap-2', nameLines === 2 ? 'items-start' : 'items-baseline')}
        style={{ marginTop: lines === 2 ? CATALOG.gap : 0, height: nameLines * CATALOG.name }}
      >
        <span
          className={cn(
            'min-w-0 flex-1 text-[14px] leading-5 font-medium tracking-[-0.005em] text-ink',
            nameLines === 2 ? 'line-clamp-2 break-words' : 'truncate',
          )}
          title={name}
        >
          {name}
        </span>
        <CatalogPrice price={catalogPrice(v)} className="text-[14px] leading-5" />
      </div>
    </div>
  );
}

/**
 * A product's picture on its plate (`.catalog-plate`, the curated look on Saver tokens): its
 * newest cut-out filling the plate (its margin is in the cut-out), else its original photo
 * contained with the same margin, so the grid looks one before cut-outs exist. The picture lifts
 * under the pointer (`.catalog-lift`). Also for the film strip and collection page tiles.
 */
export function Plate({ item, compact = false }: { item: Row; compact?: boolean }) {
  const { library } = useApp();
  const { asset, polished } = catalogAsset(
    item,
    library.assets.get(item.id),
    library.products.get(item.id),
  );
  const running = useCutoutRunning(item.id);
  return (
    <div
      data-cutout={asset ? (polished ? 'polished' : 'original') : 'none'}
      className="catalog-face absolute inset-0"
    >
      <div className="catalog-lift absolute inset-0">
        <AssetImage
          asset={asset}
          fit="contain"
          tint="transparent"
          alt={(item.title as string | null) ?? ''}
          className="size-full"
          imgClassName={cn(!polished && (compact ? 'p-[6%]' : 'p-[11%]'))}
        />
      </div>
      {running && (
        // This tab is cutting the item out now (phase-7 QA #1): a quiet spinner in the middle of
        // the plate, clear of the corner controls (marks, select, sync state, hover bar).
        <span
          data-cutout-running
          role="status"
          aria-label={t('cutout.state.running')}
          className={cn(
            // An opaque disc: no backdrop blur over the picture (V1c).
            'pointer-events-none absolute inset-0 m-auto grid place-items-center rounded-full bg-surface text-ink/70 shadow-sm',
            compact ? 'size-6' : 'size-8',
          )}
        >
          <LoaderCircle
            aria-hidden
            className={cn('animate-spin', compact ? 'size-3.5' : 'size-4')}
          />
        </span>
      )}
    </div>
  );
}

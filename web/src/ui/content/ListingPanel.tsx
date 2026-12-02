// Product and auction values with how fresh they are (SHOP-04, SHOP-06, TEST-07, TEST-08). The
// web reads no listing site, so there is no refresh here; the panel says where refresh runs. The
// price history is what this account's devices saw, and says it is not a complete history. An
// auction lot shows its house, its countdown in the urgency colors and takes a priority tier here;
// an ended lot says "final bid" and offers no tiers (audit #47). A product with no price, no price
// seen and no time its values are as of shows no panel (listingShown).
import type { Row } from '@saver/extension/sync/merge';
import { RefreshCwOff } from 'lucide-react';
import { compareInstants } from '@/core/instant';
import { timeOf } from '@/core/scope';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { formatDate, formatDateTime, formatPrice, relative } from '@/ui/library/format';
import type { Tier } from '@/core/plan';
import { HouseBadge } from '@/ui/library/HouseBadge';
import { houseOf } from '@/ui/library/house';
import { listingValues, STALE_AFTER_MS } from '@/ui/library/listing';
import { Countdown } from '@/ui/auctions/Countdown';
import { TierPicker, usePlanEntry } from './TierPicker';

/**
 * The panel has something to say: a lot always (its countdown, house and priority), a product
 * only when it has a price or a price seen, or a time its values are as of. A product saved
 * without any (a generic page) shows no panel, rather than "No value yet · Never checked".
 */
export function listingShown(
  item: Row,
  product: Row | undefined,
  auction: Row | undefined,
  history: Row[] | undefined,
): boolean {
  if (item.type === 'auction') return true;
  if (item.type !== 'product') return false;
  const v = listingValues(item, product, auction);
  return (
    (v != null && (v.amount != null || v.asOf != null)) ||
    (history ?? []).some((o) => o.deleted_at == null)
  );
}

export function ListingPanel({ item, rows }: { item: Row; rows: Record<string, Row[]> | null }) {
  const { library } = useApp();
  const product = library.products.get(item.id);
  const auction = library.auctions.get(item.id);
  const v = listingValues(item, product, auction);
  const house = houseOf(item, auction);
  const entry = usePlanEntry(item.id);
  const now = Date.now();
  const stale = v?.asOf != null && now - v.asOf > STALE_AFTER_MS;
  const ended =
    item.type === 'auction' && (v?.status === 'closed' || (v?.endsAt != null && v.endsAt <= now));
  const history = (rows?.price_observations ?? [])
    .filter((o) => o.deleted_at == null)
    .sort((a, b) => compareInstants(b.observed_at, a.observed_at));
  if (!listingShown(item, product, auction, history)) return null;

  return (
    <section className="rounded-xl bg-ink/[0.03] px-4 py-3.5">
      <h3 className="text-[11.5px] font-medium text-muted">
        {item.type === 'auction' ? t('listing.auction') : t('listing.product')}
      </h3>
      {v ? (
        <>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-display text-[26px] tracking-[-0.01em] tabular-nums">
              {v.amount != null
                ? formatPrice(v.amount, v.currency, { whole: true })
                : t('listing.noValue')}
            </span>
            {v.kind && (
              <span className="text-[12px] text-muted">
                {ended && v.kind === 'bid' ? t('listing.kind.final') : t(`listing.kind.${v.kind}`)}
              </span>
            )}
          </div>
          <p className={cn('mt-0.5 text-[12.5px]', stale ? 'text-danger' : 'text-muted')}>
            {v.asOf != null
              ? stale
                ? t('listing.staleAsOf', { when: relative(v.asOf, now) })
                : t('listing.asOf', { when: relative(v.asOf, now) })
              : t('listing.neverChecked')}
          </p>
          {v.endsAt != null && (
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
              {!ended && <Countdown endsAt={v.endsAt} asOf={v.asOf} />}
              <span className={ended ? undefined : 'text-muted'}>
                {ended
                  ? t('listing.ended', { when: formatDateTime(v.endsAt) })
                  : t('listing.ends', { when: formatDateTime(v.endsAt) })}
              </span>
            </p>
          )}
          {v.checkError && (
            <p className="mt-1 text-[12.5px] text-danger">
              {t('listing.checkFailed', { reason: v.checkError })}
            </p>
          )}
        </>
      ) : (
        <p className="mt-1 text-[13px] text-muted">{t('listing.noDetails')}</p>
      )}
      {auction && (
        <dl className="mt-2 grid grid-cols-[88px_1fr] gap-x-2 gap-y-1 text-[12.5px]">
          {house && (
            <>
              <dt className="text-muted">{t('listing.house')}</dt>
              <dd>
                <HouseBadge house={house} className="mt-0" />
              </dd>
            </>
          )}
          {auction.lot_number != null && (
            <>
              <dt className="text-muted">{t('listing.lot')}</dt>
              <dd>{auction.lot_number as string}</dd>
            </>
          )}
          {auction.pickup_location != null && (
            <>
              <dt className="text-muted">{t('listing.pickup')}</dt>
              <dd>{auction.pickup_location as string}</dd>
            </>
          )}
        </dl>
      )}
      {item.type === 'auction' && !ended && (
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
          <span className="text-[12.5px] font-medium">{t('plan.priority')}</span>
          <TierPicker
            itemId={item.id}
            tier={(entry?.deleted_at == null && (entry?.tier as Tier | null)) || null}
            size="md"
          />
        </div>
      )}
      {product?.shop != null && (
        <p className="mt-2 text-[12.5px] text-muted">
          {t('listing.shop', { shop: product.shop as string })}
        </p>
      )}
      <p className="mt-3 flex items-start gap-1.5 text-[12px] text-muted">
        <RefreshCwOff className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {t('listing.refreshElsewhere')}
      </p>
      <div className="mt-3 border-t border-line pt-2">
        <h4 className="text-[12px] font-medium text-muted">{t('listing.history')}</h4>
        {history.length ? (
          <ul className="mt-1 space-y-0.5 text-[12.5px]">
            {history.slice(0, 12).map((o) => (
              <li key={o.id} className="flex justify-between gap-2">
                <span className="text-muted">{formatDate(timeOf(o.observed_at) ?? 0)}</span>
                <span className="tabular-nums">
                  {formatPrice(o.amount, o.currency, { whole: true })}
                </span>
                <span className="w-20 truncate text-right text-muted">
                  {t(`listing.source.${o.kind as string}`)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12.5px] text-muted">{t('listing.noHistory')}</p>
        )}
        <p className="mt-1.5 text-[11.5px] text-muted">{t('listing.historyNote')}</p>
      </div>
    </section>
  );
}

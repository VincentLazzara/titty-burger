// Tracked auction catalogs (SHOP-10): each one folds open to its lots. Values are the last ones a
// device read; how old they are is said, in red when older than six hours.
import type { Row } from '@saver/extension/sync/merge';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { compareInstants } from '@/core/instant';
import { timeOf } from '@/core/scope';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { formatDateTime, formatPrice, relative } from '@/ui/library/format';
import { Countdown } from './Countdown';

const ORDER: Record<string, number> = { open: 0, closed: 1, archived: 2 };

export function trackedOrder(auctions: Row[]): Row[] {
  return auctions
    .filter((a) => a.deleted_at == null && !a.hidden)
    .sort(
      (a, b) =>
        (ORDER[a.state as string] ?? 3) - (ORDER[b.state as string] ?? 3) ||
        compareInstants(a.observed_ends_at, b.observed_ends_at),
    );
}

export function AuctionCard({ auction: a, lots }: { auction: Row; lots: Row[] }) {
  const [open, setOpen] = useState(false);
  const now = Date.now();
  const ends = timeOf(a.observed_ends_at);
  const pulled = timeOf(a.last_pulled_at);
  const ordered = [...lots].sort((x, y) =>
    String(x.lot_number).localeCompare(String(y.lot_number), undefined, { numeric: true }),
  );
  return (
    <section className="overflow-hidden rounded-[14px] bg-surface shadow-(--card-shadow)">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="pressable flex w-full items-start gap-3 p-4 text-left transition-colors duration-(--auc-dur-fast) outline-none hover:bg-ink/[0.03] focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-inset active:bg-ink/[0.06]"
      >
        <ChevronRight
          className={cn(
            'mt-1 size-4 shrink-0 text-muted transition-transform duration-(--auc-dur) motion-reduce:transition-none',
            open && 'rotate-90',
          )}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] text-muted">{(a.house as string) ?? t('auctions.house')}</div>
          <h3 className="truncate text-[15px] font-semibold">
            {(a.title as string) ?? (a.url as string)}
          </h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted">
            {ends !== null &&
              (ends > now ? (
                <Countdown endsAt={ends} asOf={pulled} />
              ) : (
                <span>{t('listing.ended', { when: formatDateTime(ends) })}</span>
              ))}
            <span>{t('auctions.lots', { count: Number(a.lot_count ?? lots.length) })}</span>
            {a.pickup_location != null && (
              <span>{t('auctions.pickup', { place: a.pickup_location as string })}</span>
            )}
            <span className={pulled !== null && now - pulled > 6 * 3600_000 ? 'text-danger' : ''}>
              {pulled !== null
                ? t('auctions.read', { when: relative(pulled, now) })
                : t('listing.neverChecked')}
            </span>
          </div>
          {a.last_pull_error != null && (
            <p className="mt-1 text-[12.5px] text-danger">
              {t('listing.checkFailed', { reason: a.last_pull_error as string })}
            </p>
          )}
        </div>
        <span className="rounded-full bg-ink/[0.05] px-2.5 py-0.5 text-[11.5px] text-muted">
          {t(`auctions.state.${a.state as string}`)}
        </span>
      </button>
      {open && (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full text-[12.5px]">
            <thead className="text-left font-mono text-[9.5px] tracking-[0.08em] text-muted uppercase">
              <tr>
                <th className="px-4 py-2 font-medium">{t('auctions.lot')}</th>
                <th className="px-2 py-2 font-medium">{t('auctions.lotTitle')}</th>
                <th className="px-2 py-2 text-right font-medium">{t('auctions.bid')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('auctions.status')}</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((l) => {
                const o = (l.user_overrides as Record<string, unknown> | null) ?? {};
                const bid = o.current_bid ?? l.observed_current_bid ?? l.observed_starting_bid;
                return (
                  <tr key={l.id} className="border-t border-line/60 hover:bg-ink/[0.025]">
                    <td className="px-4 py-1.5 tabular-nums">{l.lot_number as string}</td>
                    <td className="max-w-[420px] px-2 py-1.5">
                      {l.url ? (
                        <a
                          href={String(l.url)}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="inline-flex max-w-full items-center gap-1 hover:underline"
                        >
                          <span className="truncate">{(l.title as string) ?? ''}</span>
                          <ExternalLink className="size-3 shrink-0 text-muted" aria-hidden />
                        </a>
                      ) : (
                        <span className="truncate">{(l.title as string) ?? ''}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {bid != null ? formatPrice(bid, l.currency, { whole: true }) : ''}
                    </td>
                    <td className="px-4 py-1.5 text-right text-muted">
                      {l.observed_status
                        ? t(`auctions.lotStatus.${l.observed_status as string}`)
                        : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A plan entry for a lot of a tracked catalog: ranked on the Mac, shown here. */
export function CatalogEntry({ entry, lot }: { entry: Row; lot: Row | undefined }) {
  return (
    <li
      data-catalog-entry={entry.id}
      className="flex items-center gap-3 px-4 py-3 text-[13px] [&+li]:border-t [&+li]:border-line/80"
    >
      <div className="min-w-0 flex-1">
        {lot?.url ? (
          <a
            href={String(lot.url)}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex max-w-full items-center gap-1 font-medium hover:underline"
          >
            <span className="truncate">{(lot.title as string) ?? t('plan.gone')}</span>
            <ExternalLink className="size-3 shrink-0 text-muted" aria-hidden />
          </a>
        ) : (
          <span className="truncate font-medium">{(lot?.title as string) ?? t('plan.gone')}</span>
        )}
        <div className="mt-0.5 text-[12px] text-muted">{t('plan.catalogLot')}</div>
      </div>
      {entry.max_bid != null && (
        <span className="text-[12.5px] text-muted tabular-nums">
          {t('plan.maxOf', {
            amount: formatPrice(entry.max_bid, entry.currency, { whole: true }) ?? '',
          })}
        </span>
      )}
    </li>
  );
}

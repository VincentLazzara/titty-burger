// Research reports (SHOP-11, TEST-28) and reminders (SHOP-05), read-only on the web. A report is
// labeled as an opinion with its reasons and sources (TEST-22); the web never requests one.
import type { Row } from '@saver/extension/sync/merge';
import { BellRing, MessageSquareQuote } from 'lucide-react';
import { compareCreated } from '@/core/instant';
import { timeOf } from '@/core/scope';
import { t } from '@/messages/t';
import { formatDateTime, formatPrice, relative } from '@/ui/library/format';

export function ResearchPanel({ reports }: { reports: Row[] }) {
  const live = reports.filter((r) => r.deleted_at == null).sort((a, b) => compareCreated(b, a));
  if (!live.length) return null;
  return (
    <section>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-muted">
        <MessageSquareQuote className="size-3.5" aria-hidden />
        {t('research.title')}
      </h3>
      <div className="space-y-2">
        {live.map((r) => (
          <ReportCard key={r.id} report={r} />
        ))}
      </div>
    </section>
  );
}

function ReportCard({ report: r }: { report: Row }) {
  const scores = Array.isArray(r.scores)
    ? (r.scores as { name?: string; score?: number; reason?: string }[])
    : [];
  const sources = Array.isArray(r.sources) ? (r.sources as { title?: string; url?: string }[]) : [];
  const when = timeOf(r.created_at);
  return (
    <article className="rounded-lg border border-dashed border-line bg-surface p-3">
      <p className="text-[11.5px] font-medium text-muted">{t('research.opinion')}</p>
      {r.status !== 'done' ? (
        <p className="mt-1 text-[13px] text-muted">{t(`research.status.${r.status as string}`)}</p>
      ) : (
        <>
          {r.label != null && <p className="mt-1 text-[14px] font-semibold">{r.label as string}</p>}
          {r.summary != null && (
            <p className="mt-1 text-[13px] leading-relaxed">{r.summary as string}</p>
          )}
          {(r.est_value_low != null || r.suggested_max_bid != null) && (
            <dl className="mt-2 grid grid-cols-[120px_1fr] gap-y-0.5 text-[12.5px]">
              {r.est_value_low != null && (
                <>
                  <dt className="text-muted">{t('research.estimate')}</dt>
                  <dd className="tabular-nums">
                    {formatPrice(r.est_value_low, r.currency, { whole: true })}
                    {r.est_value_high != null
                      ? ` – ${formatPrice(r.est_value_high, r.currency, { whole: true })}`
                      : ''}
                  </dd>
                </>
              )}
              {r.suggested_max_bid != null && (
                <>
                  <dt className="text-muted">{t('research.maxBid')}</dt>
                  <dd className="tabular-nums">
                    {formatPrice(r.suggested_max_bid, r.currency, { whole: true })}
                  </dd>
                </>
              )}
            </dl>
          )}
          {scores.length > 0 && (
            <ul className="mt-2 space-y-1 text-[12.5px]">
              {scores.map((s, i) => (
                <li key={i}>
                  <span className="font-medium">{s.name}</span>
                  {s.score != null && (
                    <span className="ml-1 text-muted tabular-nums">{s.score}</span>
                  )}
                  {s.reason && <span className="block text-muted">{s.reason}</span>}
                </li>
              ))}
            </ul>
          )}
          {sources.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[12px]">
              {sources.map((s, i) =>
                s.url ? (
                  <li key={i}>
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-accent hover:underline"
                    >
                      {s.title || s.url}
                    </a>
                  </li>
                ) : null,
              )}
            </ul>
          )}
        </>
      )}
      {when !== null && (
        <p className="mt-2 text-[11.5px] text-muted">
          {t('research.made', { when: relative(when) })}
        </p>
      )}
    </article>
  );
}

export function RemindersPanel({ reminders }: { reminders: Row[] }) {
  const live = reminders.filter((r) => r.deleted_at == null);
  if (!live.length) return null;
  return (
    <section>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-muted">
        <BellRing className="size-3.5" aria-hidden />
        {t('reminders.title')}
      </h3>
      <ul className="space-y-1 text-[13px]">
        {live.map((r) => {
          const fire = timeOf(r.fire_at) ?? timeOf(r.fire_at_requested);
          return (
            <li key={r.id}>
              {fire !== null
                ? t('reminders.at', { when: formatDateTime(fire) })
                : t('reminders.unscheduled')}
              {r.kind === 'relative' && r.lead_seconds != null && (
                <span className="ml-1 text-muted">
                  {t('reminders.before', { minutes: Math.round(Number(r.lead_seconds) / 60) })}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[11.5px] text-muted">{t('reminders.editElsewhere')}</p>
    </section>
  );
}

// The inspector's Info tab (WP-10.15, ADR-0013 §3; Craft's Info): what the collection holds by
// type, its rows, blocks and tabs, and when it was made and last changed.
import { timeOf } from '@/core/scope';
import { t } from '@/messages/t';
import { formatDateTime } from '@/ui/library/format';
import { usePage } from '../context';

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-[13px]">
      <span className="text-muted">{label}</span>
      <span className="font-medium text-ink tabular-nums">{value}</span>
    </div>
  );
}

export function InfoPanel() {
  const { page, collection } = usePage();
  const members = [...page.rowOf.keys()];
  const byType = new Map<string, number>();
  const types = new Map<string, string>();
  for (const c of [...page.rows.values(), page.rest]) {
    for (const item of c) types.set(item.id, String(item.type));
  }
  for (const id of members) {
    const type = types.get(id) ?? 'other';
    byType.set(type, (byType.get(type) ?? 0) + 1);
  }
  const blocks = [...page.byId.values()];
  const count = (kind: string) => blocks.filter((b) => b.kind === kind).length;
  const created = timeOf(collection?.created_at);
  const updated = Math.max(
    timeOf(collection?.updated_at) ?? 0,
    ...blocks.map((b) => timeOf(b.row.updated_at) ?? 0),
    timeOf(page.page?.updated_at) ?? 0,
  );
  return (
    <div className="space-y-6 px-4 pt-1 pb-6">
      <section>
        <h3 className="page-inspector-heading">{t('page.info.items')}</h3>
        <Stat label={t('page.info.total')} value={members.length} />
        {[...byType.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([type, n]) => (
            <Stat key={type} label={t(`type.${type}`)} value={n} />
          ))}
      </section>
      <section>
        <h3 className="page-inspector-heading">{t('page.info.page')}</h3>
        <Stat label={t('page.info.rows')} value={count('row')} />
        <Stat label={t('page.info.inRows')} value={members.length - page.rest.length} />
        <Stat
          label={t('page.info.blocks')}
          value={blocks.filter((b) => b.kind !== 'node').length}
        />
        <Stat label={t('page.info.tabs')} value={page.tabs.length} />
        <Stat label={t('page.info.boards')} value={count('board')} />
      </section>
      <section>
        <h3 className="page-inspector-heading">{t('page.info.dates')}</h3>
        {created !== null && (
          <Stat label={t('page.info.created')} value={formatDateTime(created)} />
        )}
        {updated > 0 && <Stat label={t('page.info.updated')} value={formatDateTime(updated)} />}
      </section>
    </div>
  );
}

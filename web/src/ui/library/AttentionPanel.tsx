// Needs attention (WP-2.9 on the Mac): changes the server held back, restores that came too late,
// and files that could not be saved. Retry sends the held changes again; Discard returns the rows
// to the server's version.
import type { OutboxRecord, NoticeRecord } from '@saver/extension/sync/db';
import { assetNeedsAttention, type Account } from '@saver/extension/sync/engine';
import { useLive } from '@/data/live';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { useUi } from './ui-state';

export interface Entry {
  key: string;
  kind: string;
  itemId: string | null;
  /** The table a paused change or a notice is about, when it is not an item's. */
  entity?: string;
}

/** What an entry is about: its item's title, the user's settings, or "Not an item". */
export function entryName(entry: Entry, titleOf: (id: string) => string | null): string {
  if (entry.itemId) return titleOf(entry.itemId) ?? t('card.untitled');
  if (entry.entity === 'user_settings') return t('attention.settings');
  return t('attention.noItem');
}

/**
 * The entries, in the kinds Account.attention() counts (the library's badge): paused ops, dropped
 * restores, and failed assets other than a website's preview or icon, which is looked up again
 * (assetNeedsAttention, phase 8).
 */
export async function attentionEntries(account: Account): Promise<Entry[]> {
  const paused: OutboxRecord[] = await account.store.outbox({ paused: true });
  const notices: NoticeRecord[] = await account.store.notices();
  const failed = (await account.store.rows('assets')).filter(assetNeedsAttention);
  return [
    ...paused.map((op) => ({
      key: op.clientChangeId,
      kind: op.paused!,
      itemId:
        (op.change.fields?.item_id as string | undefined) ?? (op.entity === 'items' ? op.id : null),
      entity: op.entity,
    })),
    ...notices.map((n) => ({
      key: `n${n.pos}`,
      kind: n.kind,
      itemId: n.entity === 'items' ? n.rowId : null,
      entity: n.entity ?? undefined,
    })),
    ...failed.map((a) => ({ key: a.id, kind: 'asset_failed', itemId: a.item_id as string })),
  ];
}

export function AttentionPanel({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const { account, library, sync, notify } = useApp();
  const ui = useUi();
  const entries = useLive(() => attentionEntries(account), [account], [] as Entry[]);
  const title = (e: Entry) =>
    entryName(e, (id) => (library.index.byId.get(id)?.title as string | undefined) ?? null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent side="right" title={t('attention.title')} description={t('attention.body')}>
        {entries.length === 0 ? (
          <p className="mt-6 text-[13px] text-muted">{t('attention.none')}</p>
        ) : (
          <>
            <ul className="mt-3 divide-y divide-line">
              {entries.map((e) => (
                <li key={e.key} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{title(e)}</div>
                    <div className="text-[12px] text-muted">{t(`attention.kind.${e.kind}`)}</div>
                  </div>
                  {e.itemId && library.index.byId.has(e.itemId) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => (onOpenChange(false), ui.openItem(e.itemId!))}
                    >
                      {t('attention.show')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex gap-2">
              <Button
                variant="primary"
                onClick={async () => {
                  await account.retry();
                  await sync.sync();
                  notify(t('attention.retried'));
                }}
              >
                {t('attention.retry')}
              </Button>
              <Button
                onClick={async () => {
                  const ok = await ui.confirm({
                    title: t('attention.discardTitle'),
                    body: t('attention.discardBody'),
                    action: t('attention.discard'),
                    danger: true,
                  });
                  if (!ok) return;
                  await account.discard();
                  notify(t('attention.discarded'));
                }}
              >
                {t('attention.discard')}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

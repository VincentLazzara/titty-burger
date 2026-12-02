// Sign Out (WP-10.3): this may be a shared or work computer, so it removes the library from this
// browser. Changes that have not synced would be lost; the dialog says how many first.
import { useEffect, useState } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Dialog, DialogContent } from '@/ui/kit/dialog';

export function SignOutDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const { session, sync, signOut, online } = useApp();
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setUnsynced(null);
    void session.unsynced().then(setUnsynced);
  }, [open, session]);

  const tryAgain = async () => {
    setBusy(true);
    await sync.sync();
    setUnsynced(await session.unsynced());
    setBusy(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('signout.title')} description={t('signout.body')}>
        {unsynced !== null && unsynced > 0 && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-danger/30 bg-danger/8 p-3 text-[13px]"
          >
            <p className="font-medium text-danger">{t('signout.unsynced', { count: unsynced })}</p>
            <p className="mt-1 text-muted">
              {online ? t('signout.unsyncedOnline') : t('signout.unsyncedOffline')}
            </p>
            {online && (
              <Button size="sm" className="mt-2" disabled={busy} onClick={() => void tryAgain()}>
                {t('signout.syncFirst')}
              </Button>
            )}
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
          <Button
            variant={unsynced ? 'danger' : 'primary'}
            disabled={unsynced === null || busy}
            onClick={() => {
              onOpenChange(false);
              signOut();
            }}
          >
            {unsynced ? t('signout.anyway') : t('signout.confirm')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

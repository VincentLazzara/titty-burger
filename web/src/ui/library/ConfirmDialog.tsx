// Asks before an action that cannot be undone ("Delete now", deleting a collection or a tag).
import { t } from '@/messages/t';
import { Button } from '@/ui/kit/button';
import { Dialog, DialogContent } from '@/ui/kit/dialog';

export interface ConfirmRequest {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
  resolve(ok: boolean): void;
}

export function ConfirmDialog({
  request,
  onDone,
}: {
  request: ConfirmRequest | null;
  onDone(): void;
}) {
  const answer = (ok: boolean) => {
    request?.resolve(ok);
    onDone();
  };
  return (
    <Dialog open={request !== null} onOpenChange={(o) => !o && answer(false)}>
      {request && (
        <DialogContent title={request.title} description={request.body}>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => answer(false)}>{t('cancel')}</Button>
            <Button
              variant={request.danger ? 'danger' : 'primary'}
              onClick={() => answer(true)}
              autoFocus
            >
              {request.action}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

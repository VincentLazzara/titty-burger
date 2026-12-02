// A name for a new or renamed collection or tag.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { t } from '@/messages/t';
import { Button } from '@/ui/kit/button';
import { Input } from '@/ui/kit/controls';
import { Dialog, DialogContent } from '@/ui/kit/dialog';

export function NameDialog({
  open,
  onOpenChange,
  title,
  description,
  initial = '',
  action,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description?: string;
  initial?: string;
  action: string;
  onSubmit(name: string): Promise<boolean | void>;
  children?: ReactNode;
}) {
  const [name, setName] = useState(initial);
  useEffect(() => {
    if (open) setName(initial);
  }, [open, initial]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if ((await onSubmit(name)) !== false) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description={description}>
        <form onSubmit={submit} className="mt-2 space-y-3">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={title}
          />
          {children}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={!name.trim()}>
              {action}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

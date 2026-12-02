// The overlay's actions for an item in Trash: Restore and Delete now, in the details column's Trash
// box. A live item's actions (favorite, pin, archive, Trash...) are the overlay's dock (ItemDock).
// IconAction is the overlay header's round icon button (Close).
import type { Row } from '@saver/extension/sync/merge';
import { RotateCcw, XCircle } from 'lucide-react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { cn } from '@/lib/cn';
import { Button } from '@/ui/kit/button';
import { Tip } from '@/ui/kit/popover';
import { useUi } from '../ui-state';
import { act } from './errors';

export function ItemActions({ item }: { item: Row }) {
  const { organize, notify } = useApp();
  const ui = useUi();
  const ids = [item.id];
  if (item.deleted_at == null) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button
        size="sm"
        className="rounded-full"
        onClick={() =>
          void act(
            notify,
            () => organize.restoreFromTrash(ids),
            t('organize.restored', { count: 1 }),
          )
        }
      >
        <RotateCcw />
        {t('organize.restore')}
      </Button>
      <Button
        size="sm"
        variant="danger"
        className="rounded-full"
        onClick={async () => {
          if (
            await ui.confirm({
              title: t('organize.purgeTitle', { count: 1 }),
              body: t('organize.purgeBody'),
              action: t('organize.purge'),
              danger: true,
            })
          ) {
            await act(notify, () => organize.purge(ids), t('organize.purged', { count: 1 }));
          }
        }}
      >
        <XCircle />
        {t('organize.purge')}
      </Button>
    </div>
  );
}

export function IconAction({
  label,
  pressed,
  onClick,
  children,
  className,
}: {
  label: string;
  pressed?: boolean;
  onClick(): void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        className={cn(
          'pressable grid size-8 place-items-center rounded-full text-ink/70 transition-colors hover:bg-ink/6 hover:text-ink max-md:size-10 [&_svg]:size-[17px]',
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

// "Make Bench project" (WP-10.69), from the open item's More menu (ItemDock.tsx): one press makes a
// project in Bench from this item (core/bench.ts), in place, with a "Move to Trash after" box that
// this browser remembers (prefs.benchTrashAfter). Bench never trashes on this path; Saver moves the
// item itself through its outbox (Organizer.moveToTrash), and only after Bench answered with the
// whole project: an answer with `partial: true` (some pictures not copied) keeps the item, says how
// many are missing and offers Try again. The answer shows "Open in Bench". A trashed item leaves the overlay's action row, and
// this dialog with it, so the link then rides on the toast instead.
import type { Row } from '@saver/extension/sync/merge';
import { ArrowUpRight } from 'lucide-react';
import { useId, useState } from 'react';
import { makeBenchProject, type BenchError } from '@/core/bench';
import { browserBench } from '@/data/bench';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button, buttonVariants } from '@/ui/kit/button';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { organizeMessage } from './errors';

type State =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'error'; error: BenchError }
  | {
      kind: 'done';
      url: string;
      created: boolean;
      trashError?: string;
      /** Pictures Bench could not copy (a partial import); the item was not trashed. */
      skipped?: number;
    };

const openTab = (url: string) => void window.open(url, '_blank', 'noopener,noreferrer');

export function BenchDialog({
  item,
  open,
  onOpenChange,
}: {
  item: Row;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title={t('bench.title')} description={t('bench.body')} data-bench-dialog="">
          <BenchBody item={item} close={() => onOpenChange(false)} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function BenchBody({ item, close }: { item: Row; close(): void }) {
  const { account, organize, prefs, setPrefs, notify } = useApp();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const boxId = useId();
  const trashAfter = prefs.benchTrashAfter;

  const make = async () => {
    setState({ kind: 'busy' });
    const res = await makeBenchProject(browserBench(account), item.id);
    if (!res.ok) {
      setState({ kind: 'error', error: res.error });
      return;
    }
    if (res.partial) {
      setState({ kind: 'done', url: res.url, created: res.created, skipped: res.skipped });
      return;
    }
    if (trashAfter) {
      try {
        await organize.moveToTrash([item.id]);
      } catch (e) {
        setState({
          kind: 'done',
          url: res.url,
          created: res.created,
          trashError: organizeMessage(e),
        });
        return;
      }
      notify(t('bench.doneTrashed'), {
        key: `bench:${item.id}`,
        durationMs: 12_000,
        action: { label: t('bench.open'), run: () => openTab(res.url) },
      });
      close();
      return;
    }
    setState({ kind: 'done', url: res.url, created: res.created });
  };

  if (state.kind === 'done') {
    return (
      <div className="mt-2 flex flex-col gap-3" data-bench-result="">
        <p role="status" className="text-[13px]">
          {state.created ? t('bench.created') : t('bench.existing')}
        </p>
        {!!state.skipped && (
          <p role="alert" className="text-[13px] text-danger" data-bench-partial="">
            {t('bench.partial', { count: state.skipped })}
            {trashAfter && ` ${t('bench.partialKept')}`}
          </p>
        )}
        {state.trashError && (
          <p role="alert" className="text-[13px] text-danger">
            {t('bench.trashFailed', { reason: state.trashError })}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={close}>{t('bench.done')}</Button>
          {!!state.skipped && (
            <Button onClick={() => void make()} data-bench-make="">
              {t('bench.retry')}
            </Button>
          )}
          <a
            href={state.url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'primary' })}
            data-bench-open=""
            onClick={close}
          >
            {t('bench.open')}
            <ArrowUpRight aria-hidden strokeWidth={2} />
          </a>
        </div>
      </div>
    );
  }

  const busy = state.kind === 'busy';
  return (
    <div className="mt-2 flex flex-col gap-3">
      <label htmlFor={boxId} className="flex items-start gap-2.5 text-[13px]">
        <input
          id={boxId}
          type="checkbox"
          className="mt-0.5 size-4 accent-ink"
          checked={trashAfter}
          disabled={busy}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            setPrefs((p) => ({ ...p, benchTrashAfter: on }));
          }}
          data-bench-trash-after=""
        />
        <span>
          <span className="block font-medium">{t('bench.trashAfter')}</span>
          <span className="block text-muted">{t('bench.trashAfterHint')}</span>
        </span>
      </label>
      {state.kind === 'error' && (
        <p role="alert" className="text-[13px] text-danger" data-bench-error={state.error}>
          {t(`bench.error.${state.error}`)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={close} disabled={busy}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          autoFocus
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={() => void make()}
          data-bench-make=""
        >
          {busy
            ? t('bench.working')
            : state.kind === 'error'
              ? t('bench.retry')
              : t('bench.submit')}
        </Button>
      </div>
    </div>
  );
}

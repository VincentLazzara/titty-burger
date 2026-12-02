// A note edited on two devices apart (TEST-18, LIB-09): both versions show, and the user keeps one
// or combines them; nothing is dropped silently. The combined text is the note's Markdown source.
import type { Row } from '@saver/extension/sync/merge';
import { head, leaves } from '@saver/extension/sync/merge';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { act } from '@/ui/library/organize/errors';

/** True when the note has versions from two devices to choose between. */
export function inConflict(item: Row, revisions: Row[]): boolean {
  return Boolean(item.conflict) && leaves(revisions).length > 1;
}

export function NoteConflict({
  item,
  revisions,
  className,
}: {
  item: Row;
  revisions: Row[];
  className?: string;
}) {
  const { account, library, notify } = useApp();
  const [combining, setCombining] = useState<string | null>(null);
  const readOnly = item.deleted_at != null;
  const current = leaves(revisions);
  const top = head(current);
  if (!top) return null;
  const ordered = [top, ...current.filter((r) => r.id !== top.id)];
  return (
    <div role="alert" data-note-conflict="" className={cn('nb-conflict', className)}>
      <p className="text-[13px] font-medium">{t('note.conflict', { count: ordered.length })}</p>
      <p className="mt-0.5 text-[12px] text-muted">{t('note.conflictBody')}</p>
      {combining === null ? (
        <>
          <ul className="mt-2.5 space-y-2">
            {ordered.map((rev) => {
              const device = library.devices.get(rev.device_id as string);
              return (
                <li key={rev.id} className="nb-conflict-version">
                  <div className="mb-1 text-[11.5px] text-muted">
                    {device ? (device.name as string) : t('note.unknownDevice')}
                  </div>
                  <p className="nb-conflict-body">{(rev.body_md as string) || t('note.empty')}</p>
                  {!readOnly && (
                    <Button
                      size="sm"
                      className="mt-2"
                      onClick={() =>
                        void act(
                          notify,
                          () => account.resolveConflict(item.id, { keep: rev.id }),
                          t('note.kept'),
                        )
                      }
                    >
                      {t('note.keep')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {!readOnly && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-2"
              onClick={() => setCombining(ordered.map((r) => r.body_md as string).join('\n\n'))}
            >
              {t('note.combine')}
            </Button>
          )}
        </>
      ) : (
        <div className="mt-2.5">
          <textarea
            value={combining}
            onChange={(e) => setCombining(e.target.value)}
            aria-label={t('note.combined')}
            className="nb-conflict-combine"
          />
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void act(
                  notify,
                  () => account.resolveConflict(item.id, { combine: combining }),
                  t('note.combinedSaved'),
                ).then((ok) => ok && setCombining(null))
              }
            >
              {t('note.saveCombined')}
            </Button>
            <Button size="sm" onClick={() => setCombining(null)}>
              {t('cancel')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

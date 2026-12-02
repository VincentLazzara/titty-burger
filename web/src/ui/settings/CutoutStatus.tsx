// The cut-out queue's quiet progress line (WP-10.18, WP-10.63): "Cutting out 3 of 80" while it
// works, and why it waits or pauses (today's cut-outs used up, the service not available). Nothing
// while it is idle or off.
// SignedIn shows it in a small corner pill; the sync line can show it too (`inline`). The pill
// stays out of the way of dialogs (phase-6 QA #6: it sat over the item overlay's Details): it
// hides while one is open (the overlay, a sheet, a popover: anything with role dialog) and sits
// below the dialog layers (z-20; their scrim is z-40).
import { LoaderCircle } from 'lucide-react';
import { useCallback, useSyncExternalStore } from 'react';
import type { CutoutStatus } from '@/core/cutouts/queue';
import { useCutoutStatus } from '@/data/cutouts';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';

/** The line for a status, or null when there is nothing to say. */
export function cutoutLine(s: CutoutStatus): string | null {
  switch (s.phase) {
    case 'running': {
      // The item in hand is one more than those done; between two jobs (no item) it is the last
      // one done (QA #3: never "14 of 15" after the 14th of 14).
      const current = Math.max(1, s.itemId ? s.done + 1 : s.done);
      return t('cutouts.status.running', { current, total: Math.max(s.total, current) });
    }
    case 'loading':
      return t('cutouts.status.starting');
    case 'paused':
      if (!(s.total > s.done)) return null;
      if (s.reason === 'limit') return t('cutouts.status.limit');
      if (s.reason === 'service') return t('cutouts.status.service');
      return t('cutouts.status.paused');
    case 'waiting':
      return s.total > s.done && s.reason ? t(`cutouts.status.waiting.${s.reason}`) : null;
    case 'stopped':
      return t('cutouts.status.stopped');
    default:
      return null;
  }
}

const DIALOG = '[role="dialog"], [role="alertdialog"]';
const dialogOpen = () => typeof document !== 'undefined' && !!document.querySelector(DIALOG);

/** Whether a dialog is open; watched only while `watch` (the pill has something to say). */
function useDialogOpen(watch: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!watch || typeof MutationObserver === 'undefined') return () => undefined;
      const observer = new MutationObserver(onChange);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['role'],
      });
      return () => observer.disconnect();
    },
    [watch],
  );
  return useSyncExternalStore(subscribe, dialogOpen, () => false);
}

export function CutoutStatusLine({ inline = false }: { inline?: boolean }) {
  const status = useCutoutStatus();
  const line = cutoutLine(status);
  const covered = useDialogOpen(!inline && !!line);
  if (!line || (!inline && covered)) return null;
  const busy = status.phase === 'running' || status.phase === 'loading';
  return (
    <div
      role="status"
      aria-live="polite"
      data-cutout-phase={status.phase}
      className={cn(
        'flex items-center gap-1.5 text-[11.5px] text-muted',
        !inline &&
          'pointer-events-none fixed bottom-4 right-4 z-20 rounded-full border border-line bg-surface/95 px-3 py-1.5 shadow-[0_1px_4px_rgb(0_0_0/0.08)] backdrop-blur-sm',
      )}
    >
      {busy && (
        <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
      )}
      <span>{line}</span>
    </div>
  );
}

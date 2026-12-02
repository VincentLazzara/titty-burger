// Outcomes of actions, at the bottom of the window: "Moved to Trash", or what failed and why. A
// toast may carry one action ("Undo", "Open", C5); it runs once, and the toast closes with it.
// WP-10.79, as the user's reference ("A succinct message that is displayed temporarily"): one line
// with a small tone icon, cut at 440 px, never its action. Copy rule: verb first, 8 words at most
// (vitest:copy_length).
import { CircleAlert, Info } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useRef } from 'react';
import { cn } from '@/lib/cn';
import { pressable } from '@/ui/kit/pressable';
import { easeOut } from '@/ui/kit/motion';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: ToastAction;
  /** How long it stays; notify picks a default by tone. */
  durationMs?: number;
  /** A toast with the same key replaces this one (C6). */
  key?: string;
}

/** The tone icon: 14 px, before the message, read past by a screen reader. */
const ICON = {
  size: 14,
  strokeWidth: 2.25,
  'aria-hidden': true,
  className: 'shrink-0 opacity-85',
} as const;

/** The list after `toast` arrives: it replaces a toast with its key, and at most `max` show. */
export function pushToast<T extends Toast>(list: T[], toast: T, max = 3): T[] {
  const kept = list.filter((x) => !toast.key || x.key !== toast.key);
  return [...kept, toast].slice(-max);
}

export function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  /** Called after a toast's action ran, for lists that do not close it themselves. */
  onDismiss?: (id: number) => void;
}) {
  const ran = useRef(new Set<number>());
  // Above dialogs and sheets (z-50: an Undo toast over an open item stays pressable), below what
  // a person opens (menus, popovers, the Display panel, the slash menu, pickers: z-60), so a toast
  // never takes a press meant for an open menu's item (round 2 review, e2e:web_harness).
  return (
    <div
      aria-live="polite"
      className="toast-stack pointer-events-none fixed inset-x-0 bottom-6 z-[55] flex flex-col items-center gap-2 px-4"
    >
      <AnimatePresence>
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            layout="position"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={easeOut}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'pointer-events-auto flex max-w-[min(440px,100%)] items-center gap-2 rounded-full py-1.5 pl-3 text-[12.5px] leading-5 font-medium whitespace-nowrap shadow-(--panel-shadow)',
              toast.action ? 'pr-1.5' : 'pr-3.5',
              toast.tone === 'error' ? 'bg-danger text-white' : 'bg-ink text-surface',
            )}
          >
            {toast.tone === 'error' ? (
              <CircleAlert {...ICON} data-toast-icon="error" />
            ) : (
              <Info {...ICON} data-toast-icon="info" />
            )}
            <span data-toast-message="" className="min-w-0 truncate">
              {toast.message}
            </span>
            {toast.action && (
              <button
                type="button"
                data-toast-action
                className={cn(
                  pressable,
                  'ml-0.5 h-6 shrink-0 rounded-full bg-surface/15 px-2.5 text-[12px] font-semibold text-inherit hover:bg-surface/25 active:bg-surface/30 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current',
                )}
                onClick={() => {
                  if (ran.current.has(toast.id)) return;
                  ran.current.add(toast.id);
                  toast.action?.run();
                  onDismiss?.(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

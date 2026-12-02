import { Dialog as D } from 'radix-ui';
import { X } from 'lucide-react';
import { useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({
  className,
  children,
  title,
  description,
  side,
  footer,
  ...props
}: ComponentPropsWithoutRef<typeof D.Content> & {
  title: ReactNode;
  description?: ReactNode;
  /** A sheet from the right instead of a centered dialog. */
  side?: 'right';
  /**
   * Actions pinned under the body, outside its scroll: always in view, and nothing of the body
   * shows below them (the design review: a sticky row inside the padded body left a gap).
   */
  footer?: ReactNode;
}) {
  // Once the body scrolls, a hairline and a soft shadow part the header from it (audit #52).
  const [scrolled, setScrolled] = useState(false);
  return (
    <D.Portal>
      <D.Overlay className="fade-in fixed inset-0 z-40 bg-(--scrim) backdrop-blur-[6px]" />
      <D.Content
        className={cn(
          'fixed z-50 flex flex-col bg-surface text-ink shadow-(--panel-shadow) outline-none',
          side === 'right'
            ? 'sheet-in inset-y-0 right-0 w-full max-w-[420px] border-l border-line'
            : 'dialog-in left-1/2 top-1/2 max-h-[85vh] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line/70',
          className,
        )}
        {...props}
      >
        <div
          data-scrolled={scrolled ? '' : undefined}
          className="relative z-10 flex items-start justify-between gap-4 px-6 pt-5 pb-3 shadow-[0_1px_0_transparent] transition-shadow duration-(--dur) ease-(--ease-out) data-[scrolled]:shadow-[0_1px_0_var(--line),0_10px_18px_-14px_rgb(0_0_0/0.35)]"
        >
          <div>
            <D.Title className="font-display text-[22px] leading-tight tracking-[-0.01em]">
              {title}
            </D.Title>
            {description ? (
              <D.Description className="mt-1 text-[13px] text-muted">{description}</D.Description>
            ) : (
              <D.Description className="sr-only">{title}</D.Description>
            )}
          </div>
          <D.Close
            className="-mr-1.5 grid size-8 place-items-center rounded-full text-muted transition-[color,background-color,transform] duration-(--dur-fast) ease-(--ease-out) hover:bg-ink/6 hover:text-ink active:scale-[0.97] active:bg-ink/8 motion-reduce:active:scale-100"
            aria-label={t('close')}
          >
            <X className="size-4" />
          </D.Close>
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-6"
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
        >
          {children}
        </div>
        {footer && (
          <div
            className="relative z-10 shrink-0 border-t border-line/70 px-6 pt-3 pb-4"
            data-dialog-footer=""
          >
            {footer}
          </div>
        )}
      </D.Content>
    </D.Portal>
  );
}

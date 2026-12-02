// Two icons in one grid cell that cross-fade (C3): Copy → Check, Favorite → Favorited. The cell
// keeps the size of the larger, so the button never shifts; the change is announced politely.
// Under reduced motion the icons swap with a fade only (the global rule shortens it to nothing).
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const face =
  'col-start-1 row-start-1 grid place-items-center transition-[opacity,scale,filter] duration-(--dur) ease-(--ease-out) motion-reduce:scale-100 motion-reduce:blur-none';

export function IconSwap({
  swapped,
  from,
  to,
  announce,
  className,
}: {
  swapped: boolean;
  from: ReactNode;
  to: ReactNode;
  /** Read out when the icon swaps to `to` ("Link copied"). */
  announce?: string;
  className?: string;
}) {
  return (
    <span className={cn('inline-grid place-items-center', className)} data-swapped={swapped}>
      <span
        aria-hidden
        data-face="from"
        className={cn(face, swapped ? 'scale-[0.6] opacity-0 blur-[2px]' : 'scale-100 opacity-100')}
      >
        {from}
      </span>
      <span
        aria-hidden
        data-face="to"
        className={cn(face, swapped ? 'scale-100 opacity-100' : 'scale-[0.6] opacity-0 blur-[2px]')}
      >
        {to}
      </span>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {swapped && announce ? announce : ''}
      </span>
    </span>
  );
}

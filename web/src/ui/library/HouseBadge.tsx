// An auction house (house.ts) as a muted label with a 6 px dot in the house's brand color (audit
// #12): the urgency colors own the color budget of a lot, so the house stays quiet. In a narrow
// card (a container under 220 px wide) only the dot shows; the name stays for screen readers.
import { cn } from '@/lib/cn';
import type { House } from './house';
import '@/styles/auctions.css';

export function HouseBadge({ house, className }: { house: House; className?: string }) {
  return (
    <span
      data-house=""
      className={cn(
        'house-badge inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle text-[11.5px] leading-[16px] font-medium text-muted',
        className,
      )}
    >
      <span
        aria-hidden
        data-house-dot=""
        className="size-1.5 shrink-0 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.06)]"
        style={{ backgroundColor: house.color }}
      />
      <span className="house-badge-name truncate">{house.name}</span>
    </span>
  );
}

// Small marks drawn in more than one place: Saver's logo, a site's first letter in a circle, and
// a site's icon (WP-10.12).
import type { Row } from '@saver/extension/sync/merge';
import { cn } from '@/lib/cn';
import { AssetImage } from './media';

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-5', className)} aria-hidden>
      <rect x="3" y="5" width="26" height="22" rx="5" fill="var(--ink)" />
      <rect x="10" y="9.5" width="12" height="13" rx="2" fill="var(--mark)" />
    </svg>
  );
}

const MARK_SIZES = {
  xs: 'size-4 text-[9px]',
  sm: 'size-6 text-[11px]',
  md: 'size-7 text-[12px]',
  lg: 'size-14 rounded-[16px] text-[24px]',
} as const;

/** A site's first letter in a circle: the mark of a link without a picture or icon. */
export function SiteMark({
  site,
  large = false,
  size,
  className,
}: {
  site: string | null;
  large?: boolean;
  size?: keyof typeof MARK_SIZES;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-full bg-ink/6 font-semibold text-ink/70 uppercase',
        MARK_SIZES[size ?? (large ? 'md' : 'sm')],
        className,
      )}
    >
      {(site ?? '·').charAt(0)}
    </span>
  );
}

const ICON_SIZES = {
  xs: 'size-4 rounded-[4px]',
  sm: 'size-6 rounded-[6px]',
  md: 'size-7 rounded-[7px]',
  lg: 'size-14 rounded-[16px] p-1.5 bg-white shadow-[0_1px_2px_rgb(0_0_0/0.08),0_8px_24px_-8px_rgb(0_0_0/0.3)]',
} as const;

/** A site's icon (asset role `icon`), else its letter mark. */
export function SiteIcon({
  icon,
  site,
  size = 'xs',
  className,
}: {
  icon: Row | null;
  site: string | null;
  size?: keyof typeof ICON_SIZES;
  className?: string;
}) {
  if (!icon) return <SiteMark site={site} size={size} className={className} />;
  return (
    <span aria-hidden className={cn('block shrink-0 overflow-hidden', ICON_SIZES[size], className)}>
      <AssetImage asset={icon} alt="" fit="contain" tint="transparent" className="size-full" />
    </span>
  );
}

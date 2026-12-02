// A saved page's logo as its picture (WP-10.37, feedback B3: "extract logo"): a page with no
// preview image (og:image, twitter:image) shows its site's icon (apple-touch-icon, icon, the web
// manifest's, favicon.ico; link-preview and the extension pick it) in a tile on a panel in the
// site's theme color. Small icons stay small, so a 32 px favicon is not blown up into a blur.
import type { Row } from '@saver/extension/sync/merge';
import type { CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { AssetImage, hexColor } from '@/ui/library/media';

/** Icons narrower than this show at their own small size. */
const SMALL_ICON = 64;

export function LogoPanel({
  item,
  icon,
  className,
  style,
}: {
  item: Row;
  icon: Row;
  className?: string;
  style?: CSSProperties;
}) {
  const color = hexColor(item.source_theme_color) ?? hexColor(item.dominant_color);
  const width = Number(icon.width) || 0;
  return (
    <div
      data-panel="logo"
      className={cn('face-logo relative grid place-items-center overflow-hidden', className)}
      style={{ ...(color ? { '--logo-color': color } : null), ...style } as CSSProperties}
    >
      <span
        data-logo-tile=""
        data-small={width > 0 && width < SMALL_ICON ? '' : undefined}
        className="face-logo-tile"
      >
        <AssetImage asset={icon} alt="" fit="contain" tint="transparent" className="size-full" />
      </span>
    </div>
  );
}

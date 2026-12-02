// A collection's look as a surface (WP-10.27, contract C10; R-44, R-48 to R-50): the same wash in
// the sidebar's selected row, a Home collection card, an All collections pile and the style
// gallery's swatches. Layers, bottom up: the wash's CSS (always, so nothing is ever blank), the
// cover or backdrop picture blurred 24 px (a collection with no gradient, pattern or color), a
// live preset's still frame or, for a card that asks and when the budget allows, its live canvas
// fading in over 240 ms, and the page's texture. No live canvas is ever drawn in a row.
//
// variant 'row':    for the selected sidebar row: masked from the left (R-49), 0.5 light / 0.55
//                   dark; strength 'hint' (0.16) for a hovered row, 'drop' (1) for a drop target.
// variant 'card':   the base of a Home collection card (248 × 176): still frame or CSS, texture,
//                   and the live canvas when `live` (the hovered card) and the budget allows.
// variant 'swatch': a small swatch (the style gallery, All collections' piles).
import type { CSSProperties } from 'react';
import { textureLayers } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { useApp } from '@/ui/app/context';
import { useAssetUrl } from '@/ui/library/media';
import { imageChoice } from '@/ui/page/style/images';
import { washPicture, type CollectionLook } from './identity';
import { ShaderCanvas } from './ShaderCanvas';
import '@/styles/looks.css';

export interface ThemeSurfaceProps {
  look: CollectionLook;
  variant: 'row' | 'card' | 'swatch';
  /** A card only: mount the live canvas (the hovered card), when the look has a preset. */
  live?: boolean;
  /** A row only: how strong the wash is. */
  strength?: 'full' | 'hint' | 'drop';
  className?: string;
}

const SAFE_URL = /^(blob:|data:image\/)/;

export function ThemeSurface({
  look,
  variant,
  live = false,
  strength = 'full',
  className,
}: ThemeSurfaceProps) {
  const pictureId = look.live ? null : washPicture(look);
  const texture = variant === 'row' ? null : textureLayers(look.style.texture, look.dark);
  return (
    <span
      className={cn('theme-surface', className)}
      data-variant={variant}
      data-strength={variant === 'row' ? strength : undefined}
      data-dark={look.dark ? '' : undefined}
      aria-hidden
    >
      {look.live ? (
        <ShaderCanvas
          preset={look.live}
          motion={look.style.backdrop.motion ?? 'calm'}
          role={variant === 'card' ? 'card' : 'swatch'}
          live={variant === 'card' && live}
          className="theme-surface-layer"
        />
      ) : (
        <span className="theme-surface-layer" style={{ background: look.washCss }} />
      )}
      {pictureId && <SurfacePicture itemId={pictureId} />}
      {texture && (
        <>
          <span
            className="theme-surface-layer theme-texture"
            style={texture.base as CSSProperties}
          />
          {texture.overlay && (
            <span
              className="theme-surface-layer theme-texture"
              style={texture.overlay as CSSProperties}
            />
          )}
        </>
      )}
    </span>
  );
}

/** The cover or backdrop picture, blurred 24 px; the wash shows until it loads or without it. */
function SurfacePicture({ itemId }: { itemId: string }) {
  const { library } = useApp();
  const item = library.index.byId.get(itemId);
  const choice = item ? imageChoice(item, library.assets) : null;
  const { url } = useAssetUrl(choice?.thumb ?? null);
  if (!url || !SAFE_URL.test(url)) return null;
  return (
    <span
      className="theme-surface-layer theme-surface-picture"
      style={{ backgroundImage: `url("${url.replace(/["\\\n\r]/g, '')}")` }}
    />
  );
}

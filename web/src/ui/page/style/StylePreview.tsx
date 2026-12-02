// A page style in miniature (WP-10.15, ADR-0013 §3; Craft's style gallery cards): the backdrop
// drawn at a quarter of its size so patterns keep their proportions, and on it a small document
// in the style's colors, with its title in the style's font, a few lines of text, a row of cards
// in its card style and its separator. Drawn from CSS only; an image backdrop or a cover comes
// from the display cache as a blob: URL.
//
// WP-10.27: a gradient with a live preset shows its shader's still frame (drawn once, cached), or
// moves when `shader.live` (the one hovered swatch; the budget decides); a texture shows too.
import type { CSSProperties } from 'react';
import { LIVE_PRESETS, backdropCss, textureLayers, type PageStyle } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { ShaderCanvas } from '@/ui/look/ShaderCanvas';
import { pageLook } from '../look';
import { AUTO_INK } from './tokens';

const SAFE_URL = /^(blob:|data:image\/)/;

export interface StylePreviewProps {
  style: PageStyle;
  /** The image backdrop's picture (blob: or data:). */
  imageUrl?: string | null;
  /** The cover's picture (blob: or data:). */
  coverUrl?: string | null;
  /** The title the small document shows, in the style's title font. */
  title?: string;
  size?: 'card' | 'hero';
  className?: string;
  /**
   * Draw a gradient with a live preset as its shader: a still frame, or live while `live`.
   * Off (undefined) for a picture of a page that is not live.
   */
  shader?: { live: boolean };
}

export function StylePreview({
  style,
  imageUrl,
  coverUrl,
  title,
  size = 'card',
  className,
  shader,
}: StylePreviewProps) {
  const look = pageLook(style);
  const b = style.backdrop;
  const preset =
    shader && b.kind === 'gradient' && b.value && b.value in LIVE_PRESETS ? b.value : null;
  const texture = textureLayers(style.texture, style.dark ?? false);
  const sheet = look.sheet;
  const auto = style.dark ? AUTO_INK.dark : AUTO_INK.light;
  const ink = style.textColor ?? (style.docColor ? auto : 'var(--ink)');
  const doc =
    style.docColor ??
    (style.backdrop.kind === 'none'
      ? 'var(--surface)'
      : 'color-mix(in srgb, var(--surface) 84%, transparent)');
  const vars = {
    ...look.style,
    '--mini-doc': doc,
    '--mini-ink': ink,
    '--mini-accent': style.accent ?? 'var(--accent)',
  } as CSSProperties;
  const cover = coverUrl && SAFE_URL.test(coverUrl) ? coverUrl : null;
  return (
    <div
      className={cn('style-preview', className)}
      data-size={size}
      data-sheet={sheet ? '' : undefined}
      data-wide={style.wide ? '' : undefined}
      aria-hidden
    >
      <div className="style-preview-backdrop">
        <div className="absolute inset-0" style={backdropCss(style, imageUrl)} />
      </div>
      {preset && (
        <ShaderCanvas
          preset={preset}
          motion={b.motion ?? 'calm'}
          role="swatch"
          live={!!shader?.live}
          className="style-preview-shader"
        />
      )}
      {texture && (
        <span className="style-preview-texture" aria-hidden>
          <i
            style={{
              ...(texture.base as CSSProperties),
              opacity: Math.min(1, texture.base.opacity * 2.5),
            }}
          />
        </span>
      )}
      <div
        className="style-preview-doc"
        data-cards={style.cardStyle ?? undefined}
        data-dark={style.dark ? '' : undefined}
        style={vars}
      >
        {cover && (
          <span
            className="style-preview-cover"
            style={{ backgroundImage: `url("${cover.replace(/["\\\n\r]/g, '')}")` }}
          />
        )}
        <span className="style-preview-title">
          {style.accent && <i className="style-preview-dot" />}
          <span className="truncate">{title}</span>
        </span>
        <span className="style-preview-lines">
          <i />
          <i />
        </span>
        <span className="style-preview-tiles">
          <i />
          <i />
          <i />
          <i />
        </span>
        <MiniSeparator kind={style.separator} />
        <span className="style-preview-lines">
          <i />
        </span>
      </div>
    </div>
  );
}

function MiniSeparator({ kind }: { kind: PageStyle['separator'] }) {
  return (
    <span className="style-preview-sep" data-kind={kind}>
      {kind === 'line' && <span className="style-preview-sep-line" />}
      {kind === 'dots' && (
        <span className="style-preview-sep-dots">
          <i />
          <i />
          <i />
        </span>
      )}
      {kind === 'wave' && (
        <svg viewBox="0 0 64 6" preserveAspectRatio="none" className="style-preview-sep-wave">
          <path
            d="M0 3 C 4 0, 8 0, 12 3 S 20 6, 24 3 S 32 0, 36 3 S 44 6, 48 3 S 56 0, 64 3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </svg>
      )}
      {kind === 'ornament' && (
        <span className="style-preview-sep-ornament">
          <span />
          <i />
          <span />
        </span>
      )}
    </span>
  );
}

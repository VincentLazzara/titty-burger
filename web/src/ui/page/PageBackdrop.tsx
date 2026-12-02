// What lies behind a collection page (WP-10.15, ADR-0013 §3; Craft's backdrop): a color, a
// gradient, a pattern, or a saved image from the display cache, immersive or faded under a wash
// of the document's color, blurred when asked. It fills the library's main area behind the
// scrolling page and cross-fades when it changes. Only blob: and data: images reach the CSS (the
// CSP allows no other).
//
// WP-10.27 (R-42 to R-46): a live gradient draws its shader (ShaderCanvas; Paper's code is a lazy
// chunk) over its own CSS, under the faded wash when faded; and the page's texture (grain, paper
// or film) lies over the backdrop, static.
//
// WP-10.65 (ADR-0021 §4): a `media` backdrop is a picture baked for the page (a collection_media
// row), drawn as an image is; while the background picker shows an effect, the page draws that
// choice instead (pageFx's preview), faded as the picker says.
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { CSSProperties } from 'react';
import {
  backdropCss,
  backdropDark,
  fadedWash,
  livePreset,
  textureLayers,
  type PageStyle,
} from '@/core/page/style';
import { useApp } from '@/ui/app/context';
import { fullAsset, useAssetUrl, useMediaRow, useMediaUrl } from '@/ui/library/media';
import { useScheme } from '@/ui/look/scheme';
import { ShaderCanvas } from '@/ui/look/ShaderCanvas';
import '@/styles/looks.css';
import { easeLayout } from '@/ui/kit/motion';
import { usePagePreview } from './style/pageFx';

/** The ink outside the document: light on a dark backdrop, dark on a light one, else the library's. */
export function groundTone(style: PageStyle): 'light' | 'dark' | undefined {
  const dark = backdropDark(style);
  return dark == null ? undefined : dark ? 'dark' : 'light';
}

export function PageBackdrop({ style: own }: { style: PageStyle }) {
  const { library } = useApp();
  const reduce = useReducedMotion();
  const scheme = useScheme();
  const preview = usePagePreview('background');
  const fade = preview?.fade ?? 0;
  const style: PageStyle = preview
    ? {
        ...own,
        backdrop: {
          kind: 'media',
          value: 'preview',
          mode: fade > 0 ? 'faded' : 'immersive',
          blur: 0,
          fade,
        },
      }
    : own;
  const b = style.backdrop;
  const item = b.kind === 'image' && b.value ? library.index.byId.get(b.value) : undefined;
  const asset =
    item && item.deleted_at == null ? fullAsset(item, library.assets.get(item.id)) : null;
  const { url: itemUrl } = useAssetUrl(asset, b.kind === 'image');
  const media = useMediaRow(b.kind === 'media' && !preview ? b.value : null);
  const mediaUrl = useMediaUrl(media, b.kind === 'media');
  const url = preview ? preview.url : b.kind === 'media' ? mediaUrl : itemUrl;
  const live = livePreset(b);
  const dark = backdropDark(style) ?? style.dark ?? scheme === 'dark';
  const texture = textureLayers(style.texture, dark);
  if (b.kind === 'none' && !texture) return null;
  const css = backdropCss(style, url);
  const key = `${b.kind}:${b.value}:${b.mode}:${b.blur}:${live ? 'live' : ''}:${url ?? ''}`;
  // Live: the canvas brings its own gradient; the layer keeps only the blur.
  const layer: CSSProperties = live ? { filter: css.filter, transform: css.transform } : css;
  return (
    <div
      className="page-backdrop"
      aria-hidden
      data-backdrop={b.kind}
      data-mode={b.mode}
      data-live={live ? '' : undefined}
      data-texture={texture ? style.texture : undefined}
    >
      <AnimatePresence initial={false}>
        {b.kind !== 'none' && (
          <motion.div
            key={key}
            className="absolute inset-0"
            style={layer}
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={easeLayout}
          >
            {live && (
              <ShaderCanvas
                preset={live}
                motion={b.motion ?? 'calm'}
                role="page"
                className="shader-fill"
              />
            )}
            {live && b.mode === 'faded' && (
              <div className="absolute inset-0" style={{ backgroundImage: fadedWash(style) }} />
            )}
          </motion.div>
        )}
      </AnimatePresence>
      {texture && (
        <div className="page-texture" data-texture={style.texture}>
          <span style={texture.base as CSSProperties} />
          {texture.overlay && <span style={texture.overlay as CSSProperties} />}
        </div>
      )}
    </div>
  );
}

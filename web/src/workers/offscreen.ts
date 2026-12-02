// Decoding and encoding in the cut-out worker (WP-10.18): createImageBitmap (EXIF orientation
// applied, scaled down to the working size) and OffscreenCanvas. Straight alpha in and out.
import type { ImageBackend } from '@/core/cutouts/pipeline';
import { fitInside } from '@/core/cutouts/treatment';

export const offscreenBackend: ImageBackend = {
  async decode(blob, maxSide) {
    const bitmap = await createImageBitmap(blob, {
      imageOrientation: 'from-image',
      premultiplyAlpha: 'none',
    });
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    const [w, h] = fitInside(sourceWidth, sourceHeight, maxSide);
    let source: ImageBitmap = bitmap;
    if (w !== sourceWidth || h !== sourceHeight) {
      source = await createImageBitmap(bitmap, {
        resizeWidth: w,
        resizeHeight: h,
        resizeQuality: 'high',
        premultiplyAlpha: 'none',
      });
      bitmap.close();
    }
    try {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('no 2d context');
      ctx.drawImage(source, 0, 0);
      const { data } = ctx.getImageData(0, 0, w, h);
      return { img: { width: w, height: h, data }, sourceWidth, sourceHeight };
    } finally {
      source.close();
    }
  },

  async encode(img, mime, quality = 1) {
    const canvas = new OffscreenCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    // The card formats at full quality; the JPEG sent to the cut-out service at `quality`.
    const blob = await canvas.convertToBlob({
      type: mime,
      quality: mime === 'image/jpeg' ? quality : 1,
    });
    return blob.type === mime ? blob : null;
  },
};

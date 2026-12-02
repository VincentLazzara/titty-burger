// CanvasBackend for Node tests: @napi-rs/canvas (Skia). Like createImageBitmap, its decoder
// applies the EXIF orientation.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { CanvasBackend, Context2D } from './thumbnail';

export const nodeCanvas: CanvasBackend = {
  async decode(blob) {
    const image = await loadImage(Buffer.from(await blob.arrayBuffer()));
    return { width: image.width, height: image.height, source: image, close: () => {} };
  },
  surface(width, height) {
    const canvas = createCanvas(width, height);
    return {
      source: canvas,
      context: () => canvas.getContext('2d') as unknown as Context2D,
      async encode(type, quality) {
        const q = Math.round(quality * 100);
        const blob = (bytes: Buffer, mime: string) =>
          new Blob([new Uint8Array(bytes)], { type: mime });
        if (type === 'image/webp') return blob(await canvas.encode('webp', q), type);
        if (type === 'image/jpeg') return blob(await canvas.encode('jpeg', q), type);
        return blob(await canvas.encode('png'), 'image/png');
      },
    };
  },
};

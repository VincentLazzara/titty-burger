# Thumbnail cases

Shared by the extension (`vitest:thumbnail`, WP-0.6) and SaverCore (`xctest:ThumbnailTests`, WP-0.8d). Each client makes the thumbnail and the dominant color of every image in `cases.json` and compares the result with the expected values.

`generate.py` writes the images and `cases.json` (Pillow 12.0.0). Run it from the repository root with `uv run tools/fixtures/thumbnail-cases/generate.py`. The expected dominant color comes from the full-size source, decoded from the written file. The clients compute it from their thumbnail, so the tolerance absorbs resampling differences.

## Rules

1. **Orientation.** Apply the EXIF orientation before anything else. All widths and heights are display dimensions (after orientation). This includes the `width` and `height` of the original asset. The browser's `createImageBitmap` applies the orientation by default. ImageIO applies it with `kCGImageSourceCreateThumbnailWithTransform`.
2. **Size.** `scale = min(1, 512 / max(width, height))`. Each side is `max(1, floor(side * scale + 0.5))` (round half up). A source of 512 px or less keeps its size. There is no upscale. A thumbnail is made for every image, also for small ones.
3. **Format.** If every thumbnail pixel is opaque (alpha 255), write JPEG at quality 0.85. Otherwise keep the alpha channel: the extension writes WebP at quality 0.85. The asset `mime` is the type that the encoder returned. If ImageIO cannot write WebP, WP-0.8d records the alpha format it uses as an Open item. `alpha` in a case tells if the output must keep alpha.
4. **Dominant color.** Use the thumbnail's RGBA pixels (not premultiplied). Skip pixels with alpha below 128. Put each pixel in a bucket with the key `(r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)`. The bucket with the most pixels wins. For a tie, the lowest key wins. The color is the mean of each channel in that bucket, rounded half up, written as lowercase `#rrggbb`. If no pixel has alpha of 128 or more, the color is null. The capturing client stores it in `items.dominant_color`.
5. **Pass.** The thumbnail dimensions equal `thumb_width` and `thumb_height` exactly. Each channel of the dominant color is within `color_tolerance` of `dominant_color`.

## Case fields

| Field | Meaning |
| --- | --- |
| `file`, `mime` | input image in this directory |
| `exif_orientation` | EXIF orientation tag of the file (1 = none) |
| `source_width`, `source_height` | display dimensions of the input |
| `thumb_width`, `thumb_height` | expected thumbnail dimensions |
| `alpha` | the output must keep the alpha channel |
| `dominant_color`, `color_tolerance` | expected color and the largest difference allowed per channel |

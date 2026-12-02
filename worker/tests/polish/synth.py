"""Synthetic product photos with a known subject mask, so that polish tests need no model."""

from __future__ import annotations

import io

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

SIZE = (800, 600)
BODY = [190, 150, 610, 450]  # the subject's bounding box in the photo
RED, BLUE, YELLOW = (200, 40, 40), (30, 60, 200), (240, 200, 30)


def product_image(size: tuple[int, int] = SIZE) -> tuple[Image.Image, np.ndarray]:
    """A striped light background and a rounded red body with a blue band and a yellow disc.
    Returns the photo and the true subject mask."""
    width, height = size
    yy, xx = np.mgrid[0:height, 0:width]
    background = np.empty((height, width, 3), np.uint8)
    background[:] = (215 + 15 * xx / width).astype(np.uint8)[..., None]
    background[(yy // 40) % 7 == 0] = (170, 170, 175)
    photo = Image.fromarray(background)

    layer = Image.new("RGB", size, RED)
    draw = ImageDraw.Draw(layer)
    draw.rectangle([0, 260, width, 320], fill=BLUE)
    draw.ellipse([380, 340, 440, 400], fill=YELLOW)
    mask = Image.new("L", size, 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle(BODY, radius=60, fill=255)
    photo.paste(layer, mask=mask)
    return photo, np.asarray(mask) > 127


def soft_alpha(truth: np.ndarray, defects: bool = False) -> np.ndarray:
    """What a model returns: the true mask with a soft edge, as uint8. `defects` adds the two errors
    that the cleanup repairs: a small hole in the subject and a speck of background."""
    mask = truth.copy()
    if defects:
        mask[195:203, 300:308] = False
        mask[40:46, 40:46] = True
    soft = ndimage.gaussian_filter(mask.astype(np.float32) * 255, 1.5)
    return np.clip(soft, 0, 255).astype(np.uint8)


def png_bytes(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


def lab(rgb: np.ndarray) -> np.ndarray:
    """sRGB (N, 3) uint8 to CIELAB (D65)."""
    c = rgb.astype(np.float64) / 255
    linear = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    matrix = np.array(
        [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.072175],
            [0.0193339, 0.119192, 0.9503041],
        ]
    )
    xyz = linear @ matrix.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)


def delta_e(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """CIE76 color difference of two (N, 3) uint8 arrays."""
    return np.linalg.norm(lab(a) - lab(b), axis=1)

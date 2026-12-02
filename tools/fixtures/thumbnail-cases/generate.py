# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==12.0.0"]
# ///
"""Writes the thumbnail fixture images and cases.json (rules: README.md).

Run from the repository root: uv run tools/fixtures/thumbnail-cases/generate.py
"""

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

HERE = Path(__file__).parent
MAX_SIDE = 512
COLOR_TOLERANCE = 8


def thumb_size(width: int, height: int) -> tuple[int, int]:
    """Longest side min(512, longest); the other side scaled and rounded half up, at least 1."""
    scale = min(1.0, MAX_SIDE / max(width, height))

    def side(value: int) -> int:
        return max(1, int(value * scale + 0.5))

    return side(width), side(height)


def dominant_color(image: Image.Image) -> str | None:
    """Mode of 4-bit-per-channel buckets over pixels with alpha >= 128, then the mean inside it."""
    counts: dict[int, list[int]] = {}
    for r, g, b, a in image.convert("RGBA").getdata():
        if a < 128:
            continue
        key = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)
        entry = counts.setdefault(key, [0, 0, 0, 0])
        entry[0] += 1
        entry[1] += r
        entry[2] += g
        entry[3] += b
    if not counts:
        return None
    key = min(counts, key=lambda k: (-counts[k][0], k))
    n, r, g, b = counts[key]
    return "#" + "".join(f"{int(v / n + 0.5):02x}" for v in (r, g, b))


def gradient(draw: ImageDraw.ImageDraw, box: tuple[int, int, int, int]) -> None:
    x0, y0, x1, y1 = box
    for x in range(x0, x1):
        v = round(255 * (x - x0) / max(1, x1 - x0 - 1))
        draw.line([(x, y0), (x, y1 - 1)], fill=(v, v, v))


def landscape_png() -> Image.Image:
    im = Image.new("RGB", (1600, 800), "#c83828")
    d = ImageDraw.Draw(im)
    d.rectangle([0, 600, 1599, 799], fill="#2858b8")
    gradient(d, (0, 520, 1600, 600))
    return im


def portrait_jpeg() -> Image.Image:
    im = Image.new("RGB", (900, 1800), "#38a848")
    d = ImageDraw.Draw(im)
    d.rectangle([100, 200, 799, 849], fill="#ffffff")
    for y in range(1000, 1700, 60):
        d.rectangle([100, y, 700, y + 20], fill="#202020")
    return im


def small_png() -> Image.Image:
    im = Image.new("RGB", (320, 200), "#e8c818")
    ImageDraw.Draw(im).rectangle([20, 20, 79, 79], fill="#000000")
    return im


def exact_512_jpeg() -> Image.Image:
    im = Image.new("RGB", (512, 512), "#7838a8")
    ImageDraw.Draw(im).ellipse([156, 156, 355, 355], fill="#18d8e8")
    return im


def exif_rotated_jpeg() -> Image.Image:
    # Stored 1200 x 600; EXIF orientation 6 shows it as 600 x 1200.
    im = Image.new("RGB", (1200, 600), "#e85888")
    ImageDraw.Draw(im).rectangle([0, 0, 299, 599], fill="#787878")
    return im


def alpha_png() -> Image.Image:
    im = Image.new("RGBA", (1200, 900), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse([250, 100, 950, 800], fill=(232, 120, 24, 255))
    # Semi-transparent (alpha 100 < 128): left out of the dominant color.
    d.rectangle([0, 780, 1199, 899], fill=(40, 88, 184, 100))
    return im


def half_round_png() -> Image.Image:
    im = Image.new("RGB", (1024, 333), "#18a898")
    ImageDraw.Draw(im).rectangle([0, 0, 1023, 59], fill="#ffffff")
    return im


def wide_png() -> Image.Image:
    im = Image.new("RGB", (3000, 120), "#888888")
    ImageDraw.Draw(im).rectangle([0, 0, 399, 119], fill="#d82828")
    return im


CASES = [
    ("landscape_png", "png", landscape_png, None),
    ("portrait_jpeg", "jpeg", portrait_jpeg, None),
    ("small_png", "png", small_png, None),
    ("exact_512_jpeg", "jpeg", exact_512_jpeg, None),
    ("exif_rotated_jpeg", "jpeg", exif_rotated_jpeg, 6),
    ("alpha_png", "png", alpha_png, None),
    ("half_round_png", "png", half_round_png, None),
    ("wide_png", "png", wide_png, None),
]


def main() -> None:
    cases = []
    for case_id, fmt, build, orientation in CASES:
        image = build()
        name = f"{case_id}.{'jpg' if fmt == 'jpeg' else 'png'}"
        path = HERE / name
        if fmt == "jpeg":
            exif = image.getexif()
            if orientation:
                exif[0x0112] = orientation
            image.save(path, quality=92, exif=exif)
        else:
            image.save(path, optimize=True)
        # Decode the written file, so JPEG loss is part of the expected color.
        shown = ImageOps.exif_transpose(Image.open(path))
        width, height = shown.size
        thumb_width, thumb_height = thumb_size(width, height)
        has_alpha = shown.mode == "RGBA" and shown.getchannel("A").getextrema()[0] < 255
        cases.append(
            {
                "id": case_id,
                "file": name,
                "mime": f"image/{fmt}",
                "exif_orientation": orientation or 1,
                "source_width": width,
                "source_height": height,
                "thumb_width": thumb_width,
                "thumb_height": thumb_height,
                "alpha": has_alpha,
                "dominant_color": dominant_color(shown),
                "color_tolerance": COLOR_TOLERANCE,
            }
        )
    out = {
        "description": "Thumbnail and dominant color cases (WP-0.6, WP-0.8d). Rules: README.md.",
        "max_side": MAX_SIDE,
        "cases": cases,
    }
    (HERE / "cases.json").write_text(json.dumps(out, indent=2) + "\n")


if __name__ == "__main__":
    main()

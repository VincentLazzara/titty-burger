#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==12.3.0"]
# ///
"""Makes test files in fixtures/: a 40 MP JPEG (7728 x 5152) and a 200 MB opaque file.

Send both to the iPhone with AirDrop: the JPEG goes to Photos, the .bin goes to Files. For the video case
record a clip with the iPhone camera (about 1 minute of 4K at 30 fps is more than 200 MB) and check the size in Photos.
For a real HEIC use the camera at 48 MP if the iPhone has that mode.
"""

import os
from pathlib import Path

from PIL import Image

out = Path(__file__).resolve().parent / "fixtures"
out.mkdir(exist_ok=True)

w, h = 7728, 5152
tile = Image.frombytes("RGB", (w // 8, h // 8), os.urandom((w // 8) * (h // 8) * 3))
photo = tile.resize((w, h), Image.BILINEAR)
photo.save(out / "photo_40mp.jpg", quality=92)
print(
    f"photo_40mp.jpg  {w * h / 1e6:.1f} MP  {(out / 'photo_40mp.jpg').stat().st_size / 1e6:.1f} MB"
)

with (out / "file_200mb.bin").open("wb") as f:
    for _ in range(200):
        f.write(os.urandom(1024 * 1024))
print("file_200mb.bin  200 MB")

"""Mask area of rembg output for blank and flat inputs. Feeds the WP-3.5 mask guard test."""

import os

import numpy as np
import rembg
from PIL import Image

os.environ.setdefault("U2NET_HOME", str(__import__("pathlib").Path(__file__).parent / ".models"))
cases = {
    "white": Image.new("RGB", (1600, 1600), (255, 255, 255)),
    "grey": Image.new("RGB", (1600, 1600), (128, 128, 128)),
    "black": Image.new("RGB", (1600, 1600), (0, 0, 0)),
    "noise": Image.fromarray(np.random.default_rng(0).integers(0, 255, (1600, 1600, 3), dtype=np.uint8)),
}
for model in ("birefnet-general-lite", "isnet-general-use"):
    session = rembg.new_session(model)
    for name, image in cases.items():
        alpha = np.asarray(rembg.remove(image, session=session).getchannel("A"))
        print(f"{model} {name}: subject area {100 * (alpha > 127).mean():.1f}%", flush=True)
os._exit(0)

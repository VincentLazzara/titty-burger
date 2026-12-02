"""pytest:worker/polish (real model): runs rembg. Off by default: it needs the model file, up to
14 GB of RAM and photos.

    POLISH_REAL_MODEL=1 U2NET_HOME=<dir with models/<name>/<name>.onnx> \\
    [POLISH_MODEL=isnet-general-use] [POLISH_TEST_IMAGES=<dir of jpg or png>] \\
    uv run pytest tests/polish/test_polish_model.py -s

Without POLISH_TEST_IMAGES the tests use spikes/S6/images (git-ignored; see S6 for the download).
"""

import io
import os
import time
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from saver_worker.handlers.polish import (
    MAX_AREA,
    MAX_SIDE,
    MIN_AREA,
    PolishParams,
    PolishSettings,
    RembgSegmenter,
    clean_mask,
    compose,
    decode,
    is_flat,
    process_peak_rss_mb,
    render,
)
from saver_worker.jobs import JobError
from scipy import ndimage
from tests.polish.synth import delta_e

pytestmark = pytest.mark.skipif(
    not os.environ.get("POLISH_REAL_MODEL"), reason="set POLISH_REAL_MODEL=1 to run the real model"
)
IMAGES = Path(
    os.environ.get("POLISH_TEST_IMAGES", Path(__file__).parents[3] / "spikes" / "S6" / "images")
)


@pytest.fixture(scope="module")
def segmenter():
    return RembgSegmenter(PolishSettings.from_env(os.environ))


@pytest.fixture(scope="module")
def photos():
    found = sorted([*IMAGES.glob("*.jpg"), *IMAGES.glob("*.png")])[:4]
    if not found:
        pytest.skip(f"no photos in {IMAGES}")
    return found


def test_real_model_cutout_keeps_subject_pixels_and_the_original(segmenter, photos):
    for path in photos:
        data = path.read_bytes()
        image, icc = decode(data)
        started = time.monotonic()
        alpha = segmenter(image)
        seconds = time.monotonic() - started
        out = render(image, alpha, PolishParams(), icc)
        assert MIN_AREA <= out.area <= MAX_AREA

        subject = clean_mask(alpha)
        rgb = np.asarray(image)
        x0, y0, x1, y1 = compose(rgb, subject, PolishParams()).box
        rows, cols = np.flatnonzero(subject.any(axis=1)), np.flatnonzero(subject.any(axis=0))
        top, left = rows[0], cols[0]
        if out.side < MAX_SIDE:
            interior = ndimage.binary_erosion(subject, iterations=5)
            ys, xs = np.nonzero(interior)
            pick = np.random.default_rng(0).choice(len(ys), min(5000, len(ys)), replace=False)
            with Image.open(io.BytesIO(out.png)) as result:
                pixels = np.asarray(result.convert("RGB"))
            moved = pixels[ys[pick] - top + y0, xs[pick] - left + x0]
            assert delta_e(rgb[ys[pick], xs[pick]], moved).max() < 1
        assert path.read_bytes() == data
        print(
            f"{path.name}: segment {seconds:.2f} s, canvas {out.side}, "
            f"process peak RSS {process_peak_rss_mb()} MB"
        )


def test_real_model_returns_a_mask_for_a_blank_image_so_the_source_check_is_needed(segmenter):
    """S6: the model scales its output to 0..1, so a flat image still gets a mask. Only the source
    check stops it."""
    blank = Image.new("RGB", (1600, 1600), (255, 255, 255))
    area = float((segmenter(blank) > 127).mean())
    print(f"blank white: model mask area {area:.1%}")
    assert is_flat(blank)
    with pytest.raises(JobError):
        render(blank, np.zeros((1600, 1600), np.uint8), PolishParams(), None)

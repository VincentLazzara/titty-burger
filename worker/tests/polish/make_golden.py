"""Regenerates tests/polish/golden/: `uv run python -m tests.polish.make_golden` from worker/.

Run it only when the pipeline's look changes on purpose, and look at the new images first."""

from pathlib import Path

from PIL import Image
from saver_worker.handlers.polish import PolishParams, render
from tests.polish.synth import product_image, soft_alpha

GOLDEN = Path(__file__).parent / "golden"
CASES = {
    "soft_12": PolishParams(12, "soft"),
    "none_20": PolishParams(20, "none"),
    "strong_0": PolishParams(0, "strong"),
}


def main() -> None:
    GOLDEN.mkdir(exist_ok=True)
    photo, truth = product_image()
    alpha = soft_alpha(truth, defects=True)
    photo.save(GOLDEN / "source.png")
    Image.fromarray(alpha).save(GOLDEN / "mask.png")
    for name, params in CASES.items():
        (GOLDEN / f"expected_{name}.png").write_bytes(render(photo, alpha, params, None).png)


if __name__ == "__main__":
    main()

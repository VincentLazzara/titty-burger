"""Writes tools/fixtures/cutout-treatment-cases.json from the server worker's polish handler
(WP-10.18).

The web library ports the worker's treatment to TypeScript (web/src/core/cutouts/treatment.ts);
its tests read these cases, so both layers clean masks, guard areas and read polish params the
same way. Run it with the worker's environment:

    uv --directory worker run --locked python ../tools/cutout_fixture.py

"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))
from saver_worker.handlers import polish  # noqa: E402

OUT = Path(__file__).resolve().parent / "fixtures" / "cutout-treatment-cases.json"


def rows(a: np.ndarray) -> list[str]:
    return ["".join("#" if v else "." for v in row) for row in a]


def alpha_case(name: str, picture: list[str]) -> dict:
    """`#` is 255, `+` is 140 (above SUBJECT_ALPHA), `-` is 100 (below), `.` is 0."""
    values = {"#": 255, "+": 140, "-": 100, ".": 0}
    alpha = np.array([[values[c] for c in row] for row in picture], np.uint8)
    subject = polish.clean_mask(alpha)
    return {"name": name, "alpha": picture, "subject": rows(subject), "area": float(subject.mean())}


def main() -> int:
    big_hole = ["." * 40] + ["." + "#" * 38 + "." for _ in range(3)]
    big_hole += ["." + "#" * 10 + "." * 18 + "#" * 10 + "." for _ in range(8)]
    big_hole += ["." + "#" * 38 + "." for _ in range(3)] + ["." * 40]
    pinhole = ["." * 30] + ["." + "#" * 28 + "." for _ in range(28)] + ["." * 30]
    pinhole[14] = "." + "#" * 13 + "." + "#" * 14 + "."
    shoes = "..." + "#" * 12 + "." * 10 + "#" * 11 + "...."
    pair = ["." * 40] + [shoes for _ in range(12)] + ["." * 40]
    speck = ["." * 40] + ["..." + "#" * 20 + "." * 17 for _ in range(15)] + ["." * 40]
    speck[3] = speck[3][:35] + "#" + speck[3][36:]
    diagonal = ["#....", ".#...", "..#..", "...#.", "....#"]
    soft = ["....", ".+-.", ".++.", "...."]
    mask_cases = [
        alpha_case("a hole of 1 pixel is filled", pinhole),
        alpha_case("a large hole stays open", big_hole),
        alpha_case("both shoes of a pair are kept", pair),
        alpha_case("a speck under 2% of the largest part is dropped", speck),
        alpha_case("diagonal neighbours are one part (8-connected)", diagonal),
        alpha_case("the threshold is above 127", soft),
        alpha_case("an empty mask stays empty", ["....", "...."]),
    ]
    params_cases = []
    for raw in [
        {},
        {"padding_pct": 5, "shadow": "strong"},
        {"padding_pct": 99, "shadow": "none"},
        {"padding_pct": -3},
        {"padding_pct": True, "shadow": False},
        {"padding_pct": "8", "shadow": "glow"},
        {"padding_pct": 7.5, "shadow": "soft"},
    ]:
        p = polish.PolishParams.from_job(raw)
        params_cases.append({"params": raw, "padding_pct": p.padding_pct, "shadow": p.shadow})
    fixture = {
        "source": "worker/saver_worker/handlers/polish.py",
        "constants": {
            "SUBJECT_ALPHA": polish.SUBJECT_ALPHA,
            "MIN_STD": polish.MIN_STD,
            "MIN_AREA": polish.MIN_AREA,
            "MAX_AREA": polish.MAX_AREA,
            "HOLE_FRACTION": polish.HOLE_FRACTION,
            "PART_FRACTION": polish.PART_FRACTION,
            "FEATHER_PX": polish.FEATHER_PX,
            "FOOTPRINT_ROWS": polish.FOOTPRINT_ROWS,
            "SHADOW_SHAPES": [list(s) for s in polish.SHADOW_SHAPES],
            "SHADOWS": {k: list(v) for k, v in polish.SHADOWS.items()},
            "DEFAULT_PADDING_PCT": polish.DEFAULT_PADDING_PCT,
            "MAX_PADDING_PCT": polish.MAX_PADDING_PCT,
            "MASK_MESSAGE": polish.MASK_MESSAGE,
        },
        "clean_mask": mask_cases,
        "params": params_cases,
    }
    OUT.write_text(json.dumps(fixture, indent=1) + "\n")
    print(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

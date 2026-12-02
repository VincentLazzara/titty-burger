"""Export Sanzo Wada's color combinations for the web library (collection icons and titles).

Reads the Wada Picker dataset (data/build/wada.json: Sanzo Wada, A Dictionary of Color
Combinations, 1933; 171 colors, hex ICC-converted from the book's CMYK) and writes the compact
web/src/data/wada.json the web app loads lazily:

    {"source": ..., "generated": "YYYY-MM-DD", "colors": [[hex, name], ...],
     "palettes": [{"id": "v1-001", "colors": [0, 5]},
                  {"id": "v2-s-01", "colors": [...], "month": 1}]}

Only the classic combinations (volume 1) and the seasonal ones (volume 2, with their month) are
kept. `generated` is the dataset's own date, so the same input gives the same output. Stdlib only.

    python3 tools/wada_export.py [SOURCE] [--out web/src/data/wada.json]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT_SOURCE = Path.home() / "Desktop/color/data/build/wada.json"
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "web/src/data/wada.json"
SECTIONS = ("classic", "seasons")
MONTHS = (
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
)
HEX = re.compile(r"^#[0-9a-f]{6}$")
SOURCE = (
    "Sanzo Wada, A Dictionary of Color Combinations (1933; public domain); colors converted from "
    "the book's CMYK by the Wada Picker pipeline"
)


class ExportError(ValueError):
    pass


def _entry(entry: object, where: str, keys: tuple[str, ...]) -> None:
    """Refuse an entry that is not an object or lacks a required key (an ExportError, which
    main() reports, rather than a KeyError or AttributeError traceback)."""
    if not isinstance(entry, dict):
        raise ExportError(f"{where}: expected an object, got {type(entry).__name__}")
    for key in keys:
        if entry.get(key) in (None, ""):
            raise ExportError(f"{where}: missing {key!r}")


def export(data: dict) -> dict:
    """The compact dataset of `data` (the Wada Picker's wada.json)."""
    if not isinstance(data, dict):
        raise ExportError("expected an object with colors and palettes")
    colors = data.get("colors")
    palettes = data.get("palettes")
    if not isinstance(colors, list) or not isinstance(palettes, list):
        raise ExportError("expected colors and palettes lists")
    index: dict[str, int] = {}
    out_colors: list[list[str]] = []
    for n, c in enumerate(colors):
        _entry(c, f"color #{n + 1}", ("id",))
        hex_ = str(c.get("hex", "")).lower()
        if not HEX.match(hex_):
            raise ExportError(f"color {c.get('id')}: bad hex {c.get('hex')!r}")
        if c["id"] in index:
            raise ExportError(f"color {c['id']}: duplicate id")
        index[c["id"]] = len(out_colors)
        out_colors.append([hex_, str(c.get("name_en") or c["id"])])
    out_palettes: list[dict] = []
    for n, p in enumerate(palettes):
        _entry(p, f"palette #{n + 1}", ("id",))
        if p.get("section") not in SECTIONS:
            continue
        if not isinstance(p.get("colors"), list):
            raise ExportError(f"palette {p['id']}: expected a colors list")
        try:
            members = [index[cid] for cid in p["colors"]]
        except KeyError as e:
            raise ExportError(f"palette {p.get('id')}: unknown color {e.args[0]}") from None
        if len(members) < 2:
            raise ExportError(f"palette {p.get('id')}: fewer than two colors")
        entry: dict = {"id": p["id"], "colors": members}
        if p.get("section") == "seasons":
            month = p.get("month")
            if month not in MONTHS:
                raise ExportError(f"palette {p.get('id')}: bad month {month!r}")
            entry["month"] = MONTHS.index(month) + 1
        out_palettes.append(entry)
    return {
        "source": SOURCE,
        "generated": str(data.get("generated", "")),
        "colors": out_colors,
        "palettes": out_palettes,
    }


def dumps(out: dict) -> str:
    """Compact JSON: one color and one palette per line, so a change reads as a small diff."""
    head = json.dumps({"source": out["source"], "generated": out["generated"]}, ensure_ascii=False)
    compact = {"ensure_ascii": False, "separators": (",", ":")}
    colors = ",\n".join(json.dumps(c, **compact) for c in out["colors"])
    palettes = ",\n".join(json.dumps(p, **compact) for p in out["palettes"])
    return f'{head[:-1]},\n"colors":[\n{colors}\n],\n"palettes":[\n{palettes}\n]}}\n'


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("source", nargs="?", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args(argv)
    try:
        data = json.loads(args.source.read_text(encoding="utf-8"))
        out = export(data)
    except (OSError, json.JSONDecodeError, ExportError) as e:
        print(f"wada_export: {e}", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(dumps(out), encoding="utf-8")
    counts = f"{len(out['colors'])} colors, {len(out['palettes'])} palettes"
    print(f"wada_export: {counts} -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

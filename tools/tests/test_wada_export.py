"""pytest:test_wada_export — tools/wada_export.py keeps the classic and seasonal combinations,
maps colors to indices and months to numbers, refuses a broken dataset, and the committed
web/src/data/wada.json is what the exporter writes for it (its shape, when the source is absent)."""

import json
from pathlib import Path

import pytest
import wada_export

COMMITTED = Path(__file__).resolve().parents[2] / "web/src/data/wada.json"


def dataset() -> dict:
    return {
        "generated": "2026-09-25",
        "colors": [
            {"id": "c001", "hex": "#F8CAD6", "name_en": "Hermosa Pink"},
            {"id": "c002", "hex": "#1d2b3a", "name_en": "Ink"},
            {"id": "c003", "hex": "#e0c060", "name_en": None},
        ],
        "palettes": [
            {"id": "v1-001", "section": "classic", "colors": ["c001", "c002"], "month": None},
            {
                "id": "v2-s-01",
                "section": "seasons",
                "colors": ["c002", "c003", "c001"],
                "month": "march",
            },
            {"id": "v2-d-001", "section": "other", "colors": ["c001", "c003"], "month": None},
        ],
    }


def test_export_keeps_classic_and_seasonal_with_indices_and_months():
    out = wada_export.export(dataset())
    assert out["generated"] == "2026-09-25"
    assert out["colors"] == [["#f8cad6", "Hermosa Pink"], ["#1d2b3a", "Ink"], ["#e0c060", "c003"]]
    assert out["palettes"] == [
        {"id": "v1-001", "colors": [0, 1]},
        {"id": "v2-s-01", "colors": [1, 2, 0], "month": 3},
    ]
    assert "Wada" in out["source"]


@pytest.mark.parametrize(
    "break_it, message",
    [
        (lambda d: d["colors"][0].update(hex="pink"), "bad hex"),
        (lambda d: d["palettes"][0].update(colors=["c001", "c999"]), "unknown color"),
        (lambda d: d["palettes"][1].update(month="smarch"), "bad month"),
        (lambda d: d["palettes"][0].update(colors=["c001"]), "fewer than two"),
        (lambda d: d["colors"].append({"id": "c001", "hex": "#000000"}), "duplicate"),
        (lambda d: d["colors"][0].pop("id"), "color #1: missing 'id'"),
        (lambda d: d["colors"].append("#000000"), "color #4: expected an object"),
        (lambda d: d["palettes"][0].pop("id"), "palette #1: missing 'id'"),
        (lambda d: d["palettes"].append(["c001", "c002"]), "palette #4: expected an object"),
        (lambda d: d["palettes"][0].pop("colors"), "palette v1-001: expected a colors list"),
    ],
)
def test_export_refuses_a_broken_dataset(break_it, message):
    data = dataset()
    break_it(data)
    with pytest.raises(wada_export.ExportError, match=message):
        wada_export.export(data)


def test_main_writes_compact_json_that_round_trips(tmp_path):
    src = tmp_path / "wada.json"
    src.write_text(json.dumps(dataset()))
    out = tmp_path / "out/wada.json"
    assert wada_export.main([str(src), "--out", str(out)]) == 0
    text = out.read_text()
    assert json.loads(text) == wada_export.export(dataset())
    assert text.count("\n") == 2 + 3 + 2 + 2 + 1  # head, colors, palettes, brackets
    # The same input gives the same bytes.
    assert wada_export.main([str(src), "--out", str(out)]) == 0
    assert out.read_text() == text


def test_main_reports_a_malformed_entry_without_a_traceback(tmp_path, capsys):
    data = dataset()
    del data["colors"][1]["id"]
    src = tmp_path / "wada.json"
    src.write_text(json.dumps(data))
    assert wada_export.main([str(src), "--out", str(tmp_path / "o.json")]) == 1
    assert "wada_export: color #2: missing 'id'" in capsys.readouterr().err


def test_main_reports_a_missing_source(tmp_path, capsys):
    assert wada_export.main([str(tmp_path / "nope.json"), "--out", str(tmp_path / "o.json")]) == 1
    assert "wada_export" in capsys.readouterr().err


def test_committed_json_is_the_export_of_the_dataset():
    committed = json.loads(COMMITTED.read_text())
    assert len(committed["colors"]) == 171
    assert all(len(c) == 2 and c[0].startswith("#") and len(c[0]) == 7 for c in committed["colors"])
    classic = [p for p in committed["palettes"] if "month" not in p]
    seasonal = [p for p in committed["palettes"] if "month" in p]
    assert len(classic) == 348 and len(seasonal) == 72
    assert {p["month"] for p in seasonal} == set(range(1, 13))
    n = len(committed["colors"])
    assert all(0 <= i < n for p in committed["palettes"] for i in p["colors"])
    # Where the source is on this machine (not in CI), the committed file is its export.
    if wada_export.DEFAULT_SOURCE.exists():
        source = json.loads(wada_export.DEFAULT_SOURCE.read_text())
        assert COMMITTED.read_text() == wada_export.dumps(wada_export.export(source))

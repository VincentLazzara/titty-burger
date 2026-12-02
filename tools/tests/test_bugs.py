"""tools/bugs.mjs (`make bugs`): the open bug notes as Markdown (user, 2026-11-29).

The renderer runs on rows from a file (`--rows`), so no stack is needed here: each note gets its
heading, its id, time, collection and tags, its text with each picture named by a local file the
agent can open (copied from the prod copy's object cache to .prod-copy/bugs/<id>.<ext>), and its
Context section as written. The query (bug and not fixed) is checked against the local stack by
hand: `make prod-copy && make bugs`.
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BUGS = ROOT / "tools" / "bugs.mjs"
NODE = shutil.which("node")
ASSET = "01930000-0000-7000-8000-00000000a551"

pytestmark = pytest.mark.skipif(NODE is None, reason="needs node")


def note(**over):
    row = {
        "id": "01930000-0000-7000-8000-0000000000n1",
        "created_at": "2026-11-29T14:02:03.120+00:00",
        "body_md": (
            "Paste does nothing in the sheet\n\n"
            f"![Photo](saver-asset:{ASSET})\n\n"
            "## Context\n\n- Page: Home\n- Route: `#/`\n"
        ),
        "conflict": False,
        "tags": ["bug"],
        "collections": ["Saver feedback"],
        "assets": [
            {
                "id": ASSET,
                "mime": "image/png",
                "width": 1200,
                "height": 800,
                "bucket": "originals",
                "storage_path": "u1/abc123",
                "state": "uploaded",
            }
        ],
    }
    row.update(over)
    return row


def run(root: Path, notes: list[dict]) -> str:
    rows = root / "rows.json"
    rows.write_text(json.dumps(notes))
    done = subprocess.run(
        [NODE, str(BUGS), "--rows", str(rows), "--root", str(root)],
        capture_output=True,
        text=True,
        check=True,
    )
    return done.stdout


def test_prints_each_open_note_with_its_pictures_and_context(tmp_path):
    cached = tmp_path / ".prod-copy/storage/originals/u1/abc123"
    cached.parent.mkdir(parents=True)
    cached.write_bytes(b"\x89PNG-bytes")

    md = run(tmp_path, [note()])

    assert md.startswith("# Open bugs: 1\n")
    assert "## 1. Paste does nothing in the sheet\n" in md
    assert (
        "note `01930000-0000-7000-8000-0000000000n1` · saved 2026-11-29 14:02:03 UTC"
        " · Saver feedback · #bug" in md
    )
    picture = f".prod-copy/bugs/{ASSET}.png"
    assert f"- {picture} (image/png, 1200×800)" in md
    assert f"![Photo]({picture})" in md
    assert (tmp_path / picture).read_bytes() == b"\x89PNG-bytes"
    assert "## Context\n\n- Page: Home\n- Route: `#/`" in md


def test_names_a_picture_it_cannot_find(tmp_path):
    md = run(tmp_path, [note()])

    assert "- not available here (uploaded) (image/png, 1200×800)" in md
    assert f"![Photo](missing-picture:{ASSET})" in md


def test_never_follows_a_storage_path_out_of_the_cache(tmp_path):
    outside = tmp_path / "secret.png"
    outside.write_bytes(b"not yours")
    cache = tmp_path / ".prod-copy/storage/originals"
    cache.mkdir(parents=True)
    asset = {**note()["assets"][0], "storage_path": "../../../secret.png"}

    md = run(tmp_path, [note(assets=[asset])])

    assert "- not available here (uploaded)" in md
    assert not (tmp_path / ".prod-copy/bugs").exists()


def test_numbers_several_notes_oldest_first_and_flags_a_conflict(tmp_path):
    first = note(body_md="First problem\n", assets=[])
    second = note(
        id="01930000-0000-7000-8000-0000000000n2",
        body_md="## Second problem\n",
        assets=[],
        conflict=True,
    )

    md = run(tmp_path, [first, second])

    assert md.startswith("# Open bugs: 2\n")
    assert md.index("## 1. First problem") < md.index("## 2. Second problem")
    assert "has a conflicting version" in md
    assert "Pictures:" not in md


def test_says_when_there_is_nothing_open(tmp_path):
    assert run(tmp_path, []).startswith("# Open bugs: 0\n")

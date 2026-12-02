"""Client building blocks without the stack: HLC, UUIDv7, tag_norm, merge on apply, note leaves."""

import json
import uuid

from syncsim import hlc
from syncsim.client import MAP_FIELDS, Account, head, leaves, overlay, tag_norm
from syncsim.stack import REPO


def test_hlc_tick_and_receive():
    clock = hlc.HLC("dev")
    assert clock.tick(1000) == "000000000001000:00000:dev"
    assert clock.tick(1000) == "000000000001000:00001:dev"
    assert clock.tick(900) == "000000000001000:00002:dev"
    clock.receive(5000)
    assert clock.tick(1000) == "000000000005000:00001:dev"
    clock.receive_version("000000000009000:00007:other")
    assert clock.tick(1000) == "000000000009000:00008:dev"
    assert hlc.newer("000000000001000:00000:b", "000000000001000:00000:a")
    assert not hlc.newer(None, "x") and hlc.newer("x", None)


def test_uuid7_is_version_7_and_increasing():
    ids = [hlc.uuid7() for _ in range(2000)]
    assert all(uuid.UUID(i).version == 7 and uuid.UUID(i).variant == uuid.RFC_4122 for i in ids)
    assert ids == sorted(ids) and len(set(ids)) == len(ids)


def test_tag_norm_fixture():
    cases = json.loads((REPO / "tools/fixtures/tag-norm-cases.json").read_text())["cases"]
    for case in cases:
        assert tag_norm(case["input"]) == case["tag_norm"], case["name"]


def test_overlay_last_writer_wins_per_field_and_map_key():
    row = {
        "id": "r",
        "title": "old",
        "user_overrides": {"a": 1, "b": 2},
        "deleted_at": None,
        "field_versions": {
            "title": "000000000000005:00000:x",
            "user_overrides.a": "000000000000005:00000:x",
        },
    }
    change = {
        "op": "upsert",
        "fields": {"title": "stale", "user_overrides": {"a": None, "c": 3}},
        "versions": {
            "title": "000000000000004:00000:y",
            "user_overrides.a": "000000000000006:00000:y",
            "user_overrides.c": "000000000000006:00000:y",
        },
    }
    out = overlay(row, change, "2026-01-01T00:00:00.000Z")
    assert out["title"] == "old"
    assert out["user_overrides"] == {"b": 2, "c": 3}
    deleted = overlay(
        out, {"op": "delete", "versions": {"deleted_at": "000000000000007:00000:y"}}, "T"
    )
    assert deleted["deleted_at"] == "T"
    stale_restore = overlay(
        deleted, {"op": "restore", "versions": {"deleted_at": "000000000000006:00000:z"}}, "U"
    )
    assert stale_restore["deleted_at"] == "T"


def test_collection_page_merge_lists():
    """WP-10.14: block_props merges per key; places are children of their item."""
    assert "block_props" in MAP_FIELDS
    row = {
        "id": "row1",
        "block_props": {"title": "Living room", "layout": "row"},
        "deleted_at": None,
        "field_versions": {"block_props.layout": "000000000000005:00000:x"},
    }
    a = {
        "op": "upsert",
        "fields": {"block_props": {"subtitle": "By the window", "layout": "film"}},
        "versions": {"block_props": "000000000000004:00000:a"},
    }
    b = {
        "op": "upsert",
        "fields": {"block_props": {"layout": "grid"}},
        "versions": {"block_props.layout": "000000000000006:00000:b"},
    }
    out = overlay(overlay(row, a, "T"), b, "T")
    assert out["block_props"] == {
        "title": "Living room",
        "layout": "grid",
        "subtitle": "By the window",
    }
    assert "collection_places" in Account._child_entities()
    assert "page_blocks" not in Account._child_entities()


def test_leaves_and_head():
    def rev(id, parent=None, resolves=(), v="000000000000001:00000:d"):
        return {
            "id": id,
            "parent_rev_id": parent,
            "resolves": list(resolves),
            "field_versions": {"body_md": v},
        }

    revs = [
        rev("p"),
        rev("a", "p", v="000000000000002:00000:d"),
        rev("b", "p", v="000000000000003:00000:d"),
    ]
    assert {r["id"] for r in leaves(revs)} == {"a", "b"}
    assert head(leaves(revs))["id"] == "b"
    revs.append(rev("c", "a", ["b"]))
    assert [r["id"] for r in leaves(revs)] == ["c"]
    # A parent that the device does not hold is accepted (pulls and snapshots may skip it).
    assert [r["id"] for r in leaves([rev("s", "r")])] == ["s"]

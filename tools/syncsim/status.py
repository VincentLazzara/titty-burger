"""Status derivation (02 §12, "Status derivation"). Cases: tools/fixtures/status-cases.json."""

from __future__ import annotations

READING_TYPES = ("article", "video")


def required_assets(item: dict) -> tuple[list[dict], int]:
    """The item's required assets and the number of required roles that have no asset row yet."""
    kind = item["type"]
    assets = item.get("assets", [])
    by_role: dict[str, list[dict]] = {}
    for asset in assets:
        by_role.setdefault(asset["role"], []).append(asset)
    slots: list[list[dict]] = []
    if kind == "image":
        slots = [
            by_role.get("original") or by_role.get("screenshot", []),
            by_role.get("thumbnail", []),
        ]
    elif kind == "snip":
        slots = [by_role.get("screenshot", []), by_role.get("thumbnail", [])]
    elif kind == "file":
        slots = [by_role.get("original", [])]
    elif kind == "video" and media_originals(item):
        # A stored video (ADR-0020): the file, its poster when it has one (a thumbnail, else a
        # fallback screenshot), plus the transcript once available.
        slots = [media_originals(item)]
        poster = by_role.get("thumbnail") or by_role.get("screenshot")
        if poster:
            slots.append(poster)
        if item.get("reading") == "available":
            slots.append(by_role.get("transcript", []))
    elif kind in ("product", "auction"):
        cover = item.get("cover_asset_id")
        if cover is not None:
            slots = [[a for a in assets if a.get("id") == cover], by_role.get("thumbnail", [])]
    elif reads(item) and item.get("reading") == "available":
        if kind == "video":
            slots = [by_role.get("transcript", [])]
        else:
            slots = [by_role.get("article_html", [])] + [
                [a] for a in by_role.get("article_image", [])
            ]
    required = [a for slot in slots for a in slot]
    return required, sum(1 for slot in slots if not slot)


def media_originals(item: dict) -> list[dict]:
    """Live originals with a video/* or audio/* mime: a stored video's file (ADR-0020)."""
    return [
        a
        for a in item.get("assets", [])
        if a["role"] == "original"
        and str(a.get("mime") or "").startswith(("video/", "audio/"))
        and a.get("deleted_at") is None
    ]


def stored_video(item: dict) -> bool:
    """A video whose file is stored (ADR-0020). A linked video has no such original."""
    return item["type"] == "video" and bool(media_originals(item))


def reads(item: dict) -> bool:
    """Articles and videos, and a bookmark made available for reading (it has a reading state,
    DEC-10)."""
    return item["type"] in READING_TYPES or (
        item["type"] == "bookmark" and item.get("reading") is not None
    )


def derive(item: dict) -> dict:
    """item: {type, cover_asset_id, outbox: {pending, in_flight, paused_error}, network, session,
    assets: [{id, role, server_state, origin_here, local, uploading, mime, deleted_at}],
    reading}."""
    required, missing_slots = required_assets(item)
    outbox = item.get("outbox", {})
    pending_ops = outbox.get("pending", 0) > 0
    in_flight = outbox.get("in_flight", 0) > 0 or any(a.get("uploading") for a in required)
    own_uploads = any(a["server_state"] == "pending_upload" and a["origin_here"] for a in required)
    pending = pending_ops or in_flight or own_uploads
    blocked = item.get("network") == "offline" or item.get("session") != "valid"

    if outbox.get("paused_error") or any(a["server_state"] == "failed" for a in required):
        sync = "needs_attention"
    elif pending and blocked:
        sync = "waiting"
    elif in_flight:
        sync = "syncing"
    elif pending:
        sync = "saved_here"
    else:
        sync = "synced"

    if any(a["server_state"] == "failed" for a in required):
        content = "missing"
    elif missing_slots or any(
        a["server_state"] == "pending_upload" and not a["origin_here"] for a in required
    ):
        content = "arriving"
    elif any(a["server_state"] == "uploaded" and not a["local"] for a in required):
        content = "not_downloaded"
    else:
        content = "complete_here"

    offline = content == "complete_here" and (
        stored_video(item) or not reads(item) or item.get("reading") == "available"
    )
    return {"sync": sync, "content": content, "available_offline": offline}

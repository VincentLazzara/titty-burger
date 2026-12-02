"""The Python reference sync client (02 §2-§11): local writes, outbox, push, pull, full resync,
merge on apply, blob upload and download, Needs attention, sessions and account switching.

A Device is one install. It keeps one Account (store, outbox, upload queue, device id) per user id
and never mixes them (02 §11).
"""

from __future__ import annotations

import hashlib
import json
import time
import unicodedata
from pathlib import Path

from . import hlc as clock
from .stack import HttpError, NetworkError, Session, Stack
from .status import derive
from .store import Store


def asset_needs_attention(asset: dict) -> bool:
    """A failed asset the user hears about (asset_failed): not a website's preview image or site
    icon, which is looked up again (tools/fixtures/attention-asset-cases.json, phase 8)."""
    return asset.get("state") == "failed" and asset.get("role") not in ("preview", "icon")


PROTOCOL_VERSION = 2
PULL_LIMIT = 500
SNAPSHOT_LIMIT = 500
BATCH_CHANGES = 200
BATCH_BYTES = 900_000

MAP_FIELDS = (
    "user_overrides",
    "polish_params",
    "hover_save_sites",
    "attributes",
    "user_flags",
    "block_props",
    "web_prefs",
    "ai_features",
)
DETAIL_ENTITIES = (
    "product_details",
    "auction_details",
    "reading_content",
    "transcripts",
    "item_attributes",
)
PAUSE_STATUSES = ("target_deleted", "forbidden_reference", "forbidden_field", "invalid")
CAPTURED_BY = {"mac": "mac", "ios": "ios", "ipad": "ios", "firefox": "extension", "web": "web"}
ORIGINALS_ROLES = ("original", "screenshot", "snapshot")
ROLE_MIME = {"snapshot": "text/html", "article_html": "text/html", "transcript": "application/json"}
ROLE_ACQUISITION = {"screenshot": "screenshot", "thumbnail": "page_local_reencoded"}
WHITESPACE = (
    [chr(c) for c in range(0x09, 0x0E)]
    + [" ", "\u0085", " ", " "]
    + [chr(c) for c in range(0x2000, 0x200B)]
    + [" ", " ", " ", " ", "　"]
)


class Offline(Exception):
    """The device has no network: nothing was sent."""


class SessionInvalid(Exception):
    """No valid session: push and pull are paused until sign-in (02 §11)."""


class SyncStopped(Exception):
    """upgrade_required or account_deleted stopped sync for this account."""


def tag_norm(tag: str) -> str:
    """tools/fixtures/tag-norm-cases.json."""
    text = unicodedata.normalize("NFKC", tag).replace("Σ", "σ").lower()
    out, space = [], False
    for ch in text:
        if ch in WHITESPACE:
            space = True
            continue
        if space and out:
            out.append(" ")
        space = False
        out.append(ch)
    return "".join(out)


def overlay(row: dict, change: dict, now_iso: str) -> dict:
    """Applies one local change to a row with the server's merge rules (02 §7): per field and per
    map key last-writer-wins; deleted_at between delete and restore. Returns the new row."""
    row = dict(row)
    fv = dict(row.get("field_versions") or {})
    versions = change.get("versions") or {}
    op = change["op"]
    if op == "upsert":
        for field, value in (change.get("fields") or {}).items():
            if field in MAP_FIELDS:
                if not isinstance(value, dict):
                    continue
                current = dict(row.get(field) or {})
                for key, kv in value.items():
                    ver = versions.get(f"{field}.{key}", versions.get(field))
                    if clock.newer(ver, fv.get(f"{field}.{key}")):
                        if kv is None:
                            current.pop(key, None)
                        else:
                            current[key] = kv
                        fv[f"{field}.{key}"] = ver
                row[field] = current or None
            elif clock.newer(versions.get(field), fv.get(field)):
                row[field] = value
                fv[field] = versions[field]
    elif op in ("delete", "restore"):
        ver = versions.get("deleted_at")
        if clock.newer(ver, fv.get("deleted_at")):
            row["deleted_at"] = (row.get("deleted_at") or now_iso) if op == "delete" else None
            fv["deleted_at"] = ver
    row["field_versions"] = fv
    return row


def leaves(revisions: list[dict]) -> list[dict]:
    """Revisions that are nobody's parent and in nobody's resolves (02 note_revisions)."""
    replaced = set()
    for rev in revisions:
        if rev.get("parent_rev_id"):
            replaced.add(rev["parent_rev_id"])
        replaced.update(rev.get("resolves") or [])
    return [r for r in revisions if r["id"] not in replaced]


def head(leaf_rows: list[dict]) -> dict | None:
    """The leaf with the highest hlc (field_versions.body_md); equal hlcs break on the higher id."""
    if not leaf_rows:
        return None
    return max(
        leaf_rows, key=lambda r: ((r.get("field_versions") or {}).get("body_md") or "", r["id"])
    )


class Account:
    """One user's sync engine on one device (02 §11)."""

    def __init__(self, device: Device, user_id: str):
        self.device = device
        self.stack = device.stack
        self.user_id = user_id
        self.store = Store(device.root / f"{user_id}.sqlite3")
        if self.store.get("device_id") is None:
            self.store.put("device_id", clock.uuid7())
        self.device_id: str = self.store.get("device_id")
        last = self.store.get("hlc", [0, 0])
        self.hlc = clock.HLC(self.device_id, last[0], last[1])

    def close(self) -> None:
        self.store.close()

    # -- session ----------------------------------------------------------------------------

    @property
    def session(self) -> Session | None:
        raw = self.store.get("session")
        return Session(**raw) if raw else None

    def set_session(self, session: Session | None) -> None:
        self.store.put("session", session.__dict__ if session else None)
        self.store.put("session_state", "valid" if session else "none")

    @property
    def session_state(self) -> str:
        return self.store.get("session_state", "none")

    # -- clock ------------------------------------------------------------------------------

    def version(self) -> str:
        v = self.hlc.tick(self.device.now_ms())
        self.store.put("hlc", [self.hlc.last_ms, self.hlc.counter])
        return v

    def now_iso(self) -> str:
        return clock.iso(self.device.now_ms())

    def _receive_server_time(self, server_time: str | None) -> None:
        if server_time:
            self.hlc.receive(clock.parse_iso_ms(server_time))
            self.store.put("hlc", [self.hlc.last_ms, self.hlc.counter])
            self.store.put("last_server_time", server_time)

    # -- local writes (02 §2) ---------------------------------------------------------------

    def _change(self, entity: str, id: str, op: str, fields: dict | None, version: str) -> dict:
        change = {"client_change_id": clock.uuid7(), "entity": entity, "id": id, "op": op}
        if op == "upsert":
            versions = {}
            for field, value in fields.items():
                if field in MAP_FIELDS and isinstance(value, dict):
                    versions.update({f"{field}.{key}": version for key in value})
                else:
                    versions[field] = version
            change.update(fields=fields, versions=versions)
        elif op in ("delete", "restore"):
            change["versions"] = {"deleted_at": version}
        return change

    def _record(self, change: dict) -> None:
        self.store.append(change, self.now_iso())
        entity, id = change["entity"], change["id"]
        row = self.store.row(entity, id) or {"id": id, "deleted_at": None, "field_versions": {}}
        row = overlay(row, change, self.now_iso())
        self.store.save_row(entity, row)
        if entity == "note_revisions":
            self.refresh_note(row["item_id"])

    def write(self, entity: str, id: str, fields: dict) -> None:
        """create and update: one upsert; every field gets the same new version."""
        fields = dict(fields)
        if entity == "items" and "captured_by" not in fields and self.store.row(entity, id) is None:
            fields["captured_by"] = CAPTURED_BY.get(self.device.platform, "mac")
        if entity in ("item_tags", "item_collections") and "added_at" not in fields:
            if self.store.row(entity, id) is None:
                fields["added_at"] = self.now_iso()
        if entity == "item_tags" and "tag" in fields:
            fields["tag_norm"] = tag_norm(fields["tag"])
        with self.store.transaction():
            self._record(self._change(entity, id, "upsert", fields, self.version()))

    def delete(self, entity: str, id: str) -> None:
        with self.store.transaction():
            self._record(self._change(entity, id, "delete", None, self.version()))

    def restore(self, id: str) -> None:
        with self.store.transaction():
            self._record(self._change("items", id, "restore", None, self.version()))

    def purge(self, id: str) -> None:
        """ "Delete now": the local row becomes the tombstone; local children go."""
        with self.store.transaction():
            self.store.append(
                {"client_change_id": clock.uuid7(), "entity": "items", "id": id, "op": "purge"},
                self.now_iso(),
            )
            row = self.store.row("items", id) or {"id": id}
            self.store.save_row("items", self._tombstone(row, self.now_iso()))
            for entity in self._child_entities():
                for child in self.store.rows(entity):
                    if self.item_of(entity, child) == id:
                        self.store.delete_row(entity, child["id"])

    def _tombstone(self, row: dict, now_iso: str) -> dict:
        return {
            "id": row["id"],
            "seq": row.get("seq"),
            "deleted_at": row.get("deleted_at") or now_iso,
            "purged_at": row.get("purged_at") or now_iso,
        }

    @staticmethod
    def _child_entities() -> list[str]:
        return [
            "assets", "item_collections", "item_tags", "note_revisions", "item_links", "reminders",
            "price_observations", "research_reports", "plan_entries", "collection_places",
            *DETAIL_ENTITIES,
        ]  # fmt: skip

    def add_to_collection(self, item_id: str, collection_id: str, add_id: str) -> None:
        self.write("item_collections", add_id, {"item_id": item_id, "collection_id": collection_id})

    def remove_from_collection(self, item_id: str, collection_id: str) -> None:
        """Tombstones every live add this device knows for the pair (02 item_collections)."""
        for row in self.store.rows("item_collections"):
            if row.get("item_id") == item_id and row.get("collection_id") == collection_id:
                if row.get("deleted_at") is None:
                    self.delete("item_collections", row["id"])

    def add_tag(self, item_id: str, tag: str, row_id: str) -> None:
        self.write("item_tags", row_id, {"item_id": item_id, "tag": tag, "source": "user"})

    def remove_tag(self, item_id: str, tag: str) -> None:
        """Tombstones every live row of the tag on the item, rule rows included (02 item_tags)."""
        norm = tag_norm(tag)
        for row in self.store.rows("item_tags"):
            if (
                row.get("item_id") == item_id
                and row.get("tag_norm") == norm
                and row.get("deleted_at") is None
            ):
                self.delete("item_tags", row["id"])

    def revisions(self, item_id: str) -> list[dict]:
        return [r for r in self.store.rows("note_revisions") if r.get("item_id") == item_id]

    def edit_note(self, item_id: str, body: str, new_id: str) -> str:
        """The editor writes body. This device's newest revision op of the item is edited in place
        while it is unpushed, that is, no push attempt was counted for it (02 coalescing): a sent
        revision can be on the server with a receipt, and its replay is already_applied. Otherwise
        a new revision whose parent is the displayed leaf. Returns the revision id."""
        newest = next(
            (
                op
                for op in reversed(self.store.outbox(paused=False))
                if op["change"]["entity"] == "note_revisions"
                and (op["change"].get("fields") or {}).get("item_id") == item_id
                and (op["change"].get("fields") or {}).get("device_id") == self.device_id
            ),
            None,
        )
        if newest is not None and newest["attempts"] == 0:
            change = newest["change"]
            change["fields"]["body_md"] = body
            with self.store.transaction():
                self.store.update_change(newest["client_change_id"], change)
                row = self.store.row("note_revisions", change["id"])
                row["body_md"] = body
                self.store.save_row("note_revisions", row)
                self.refresh_note(item_id)
            return change["id"]
        parent = head(leaves(self.revisions(item_id)))
        self.write(
            "note_revisions",
            new_id,
            {
                "item_id": item_id,
                "parent_rev_id": parent["id"] if parent else None,
                "resolves": [],
                "device_id": self.device_id,
                "body_md": body,
            },
        )
        return new_id

    def resolve_conflict(
        self, item_id: str, new_id: str, keep: str | None, combine: str | None
    ) -> None:
        """Keep one leaf or combine: one revision whose parent and resolves name every leaf (02)."""
        current = leaves(self.revisions(item_id))
        if keep is not None:
            parent = next(r for r in current if r["id"] == keep)
            body = parent["body_md"]
        else:
            parent, body = head(current), combine
        self.write(
            "note_revisions",
            new_id,
            {
                "item_id": item_id,
                "parent_rev_id": parent["id"],
                "resolves": sorted(r["id"] for r in current if r["id"] != parent["id"]),
                "device_id": self.device_id,
                "body_md": body,
            },
        )

    def refresh_note(self, item_id: str) -> None:
        """Local items.body_md and conflict from the revisions this device holds."""
        revs = self.revisions(item_id)
        item = self.store.row("items", item_id)
        if not revs or item is None or item.get("purged_at"):
            return
        current = leaves(revs)
        item["body_md"] = head(current)["body_md"]
        item["conflict"] = len(current) > 1
        self.store.save_row("items", item)

    def attach_asset(
        self, item_id: str, asset_id: str, role: str, content: str, fields: dict, cover: bool
    ) -> None:
        """Local bytes for an item: the asset row (pending_upload), the bytes, an upload queue
        entry, and with cover an update of items.cover_asset_id after the asset (02 §1)."""
        data = content.encode()
        sha = hashlib.sha256(data).hexdigest()
        row = {
            "item_id": item_id,
            "role": role,
            "acquisition": ROLE_ACQUISITION.get(role, "page_local"),
            "mime": ROLE_MIME.get(role, "image/jpeg"),
            "bytes": len(data),
            "sha256": sha,
            "bucket": "originals" if role in ORIGINALS_ROLES else "derived",
            "storage_path": f"{self.user_id}/{sha}",
            "state": "pending_upload",
            "origin_device_id": self.device_id,
        }
        row.update(fields)
        with self.store.transaction():
            self.store.put_bytes(asset_id, data)
            self.store.queue_upload(asset_id)
        self.write("assets", asset_id, row)
        if cover:
            self.write("items", item_id, {"cover_asset_id": asset_id})

    # -- network ----------------------------------------------------------------------------

    def _require_network(self) -> None:
        if not self.device.online:
            raise Offline()
        if self.store.get("stopped"):
            raise SyncStopped(self.store.get("stopped"))
        if self.session_state != "valid" or self.session is None:
            raise SessionInvalid()

    def call(self, name: str, p: dict) -> dict:
        """One client RPC. HTTP 401 tries the refresh token once, then marks the session expired."""
        self._require_network()
        session = self.session
        try:
            res = self.stack.rpc(name, p, session.access_token)
        except HttpError as err:
            if err.status != 401:
                raise
            if not self._refresh():
                self.store.put("session_state", "expired")
                raise SessionInvalid() from None
            res = self.stack.rpc(name, p, self.session.access_token)
        self._receive_server_time(res.get("server_time"))
        if res.get("status") == "account_deleted":
            # 03 account deletion: stop sync and sign out.
            self.store.put("stopped", "account_deleted")
            self.set_session(None)
            raise SyncStopped("account_deleted")
        if res.get("upgrade_required"):
            self.store.put("stopped", "upgrade_required")
            raise SyncStopped("upgrade_required")
        return res

    def _refresh(self) -> bool:
        session = self.session
        if not session.refresh_token:
            return False
        try:
            res = self.stack.request(
                "POST",
                "/auth/v1/token?grant_type=refresh_token",
                {"refresh_token": session.refresh_token},
            )
        except HttpError:
            return False
        self.set_session(
            Session(session.user_id, session.email, res["access_token"], res["refresh_token"])
        )
        return True

    def expire_session(self) -> None:
        """The server stops accepting this session: refresh token revoked, access token unusable."""
        session = self.session
        if session is None:
            return
        if self.device.online:
            self.stack.sign_out(session)
        bad = Session(session.user_id, session.email, "expired." + session.access_token[-16:], None)
        self.store.put("session", bad.__dict__)

    def ensure_registered(self) -> None:
        if self.store.get("registered"):
            return
        res = self.call(
            "register_device",
            {
                "protocol_version": PROTOCOL_VERSION,
                "device_id": self.device_id,
                "platform": self.device.platform,
                "name": self.device.name,
            },
        )
        if res.get("status") != "applied":
            raise RuntimeError(f"register_device: {res}")
        self.store.put("registered", True)

    # -- push (02 §3) -----------------------------------------------------------------------

    def push(self) -> bool:
        """Pushes every op that is not paused, in FIFO batches. Returns full_resync_required."""
        self._require_network()
        self.ensure_registered()
        resync = False
        sent: set[str] = set()
        while True:
            ops = [
                op for op in self.store.outbox(paused=False) if op["client_change_id"] not in sent
            ]
            if not ops:
                return resync
            batch, size = [], 0
            for op in ops:
                size += len(json.dumps(op["change"]))
                if batch and (len(batch) >= BATCH_CHANGES or size > BATCH_BYTES):
                    break
                batch.append(op)
            ids = [op["client_change_id"] for op in batch]
            sent.update(ids)
            request = {
                "protocol_version": PROTOCOL_VERSION,
                "device_id": self.device_id,
                "cursor": self.store.get("cursor"),
                "client_now": self.now_iso(),
                "changes": [op["change"] for op in batch],
            }
            self.store.count_attempt(ids)
            if self.device.drop_next_ack:
                # drop_next_ack: the server applies the batch; the response never arrives.
                self.device.drop_next_ack = False
                self.call("sync_push", request)
                self.store.note_error(ids, "the response was lost")
                raise NetworkError("the push response was lost")
            try:
                res = self.call("sync_push", request)
            except NetworkError as err:
                self.store.note_error(ids, str(err))
                raise
            self.store.put("clock_skew_seconds", res.get("clock_skew_seconds"))
            resync = resync or bool(res.get("full_resync_required"))
            acks = {a["client_change_id"]: a for a in res.get("acks", [])}
            with self.store.transaction():
                for op in batch:
                    self._ack(op, acks.get(op["client_change_id"]))

    def _ack(self, op: dict, ack: dict | None) -> None:
        """02 Acknowledgements: the client action for each status."""
        ccid = op["client_change_id"]
        if ack is None:
            self.store.note_error([ccid], "no ack")
            return
        status = ack["status"]
        if status in ("applied", "already_applied"):
            self.store.remove_op(ccid)
        elif status == "purged":
            self.store.remove_op(ccid)
            self.store.add_notice("purged", op["entity"], op["id"], ack)
            # The answer names the purge: the item is its tombstone now, not after the next pull.
            row = self.store.row(op["entity"], op["id"]) or {}
            self.apply_incoming(
                op["entity"],
                {
                    "id": op["id"],
                    "seq": row.get("seq"),
                    "deleted_at": ack.get("deleted_at") or ack["purged_at"],
                    "purged_at": ack["purged_at"],
                },
            )
        elif status in PAUSE_STATUSES:
            self.store.pause_op(ccid, status, ack)
        else:
            raise RuntimeError(f"unknown ack status {status}: {ack}")

    # -- pull (02 §4) -----------------------------------------------------------------------

    def pull(self) -> None:
        """Pulls pages until caught up. full_resync_required runs a full resync, then pulls on."""
        self._require_network()
        while True:
            res = self.call(
                "sync_pull",
                {
                    "protocol_version": PROTOCOL_VERSION,
                    "since": self.store.get("cursor") or 0,
                    "limit": PULL_LIMIT,
                    "device_id": self.device_id,
                },
            )
            if res.get("full_resync_required"):
                self.full_resync()
                continue
            with self.store.transaction():
                for change in res["changes"]:
                    if change["op"] == "purge":
                        self._apply_purge(change["entity"], change["id"])
                    else:
                        self.apply_incoming(change["entity"], change["row"])
                self.store.put("cursor", res["cursor"])
            if not res["has_more"]:
                return

    def _apply_purge(self, entity: str, id: str) -> None:
        row = self.store.row(entity, id)
        self.store.delete_row(entity, id)
        if entity == "note_revisions" and row:
            self.refresh_note(row["item_id"])

    def apply_incoming(self, entity: str, row: dict) -> None:
        """Merge on apply: the server row, then every pending local op of that row on top with the
        server's rules. A purged item is only its tombstone; nothing is merged into it."""
        for version in (row.get("field_versions") or {}).values():
            self.hlc.receive_version(version)
        if entity == "items" and row.get("purged_at"):
            tombstone = self._tombstone(row, row["purged_at"])
            self.store.save_row("items", tombstone)
            self.store.save_base("items", row["id"], tombstone)
            return
        item_id = self.item_of(entity, row)
        if item_id and self._purge_pending(item_id):
            return
        self._rebuild(entity, row["id"], row)

    def _rebuild(self, entity: str, id: str, base: dict | None) -> None:
        """Local row = the server's row (base) with every pending op of the row on top. Without a
        base and without ops the row goes (a local create that was discarded)."""
        ops = [
            op
            for op in self.store.outbox_for(entity, id)
            if op["op"] in ("upsert", "delete", "restore")
        ]
        if base is None and not ops:
            self._apply_purge(entity, id)
            return
        merged = dict(base) if base else {"id": id, "deleted_at": None, "field_versions": {}}
        for op in ops:
            merged = overlay(merged, op["change"], self.now_iso())
        self.store.save_row(entity, merged)
        if base is not None:
            self.store.save_base(entity, id, base)
        if entity == "note_revisions":
            self.refresh_note(merged["item_id"])
        elif entity == "items":
            self.refresh_note(merged["id"])

    def _purge_pending(self, item_id: str) -> bool:
        return any(op["op"] == "purge" for op in self.store.outbox_for("items", item_id))

    def item_of(self, entity: str, row: dict) -> str | None:
        if entity == "items" or entity in DETAIL_ENTITIES:
            return row.get("id")
        return row.get("item_id")

    # -- full resync (02 §5) ----------------------------------------------------------------

    def full_resync(
        self, page_limit: int | None = None, stop_after_pages: int | None = None
    ) -> bool:
        """Runs or resumes a full resync. Pushing waits until it finishes. Returns True when
        finished, False when it stopped after stop_after_pages pages (progress stays in sync_state).
        """
        self._require_network()
        pages = 0
        while True:
            snap = self.store.get("snapshot") or {
                "snapshot_seq": None,
                "cursor": None,
                "seen": {},
                "limit": page_limit or SNAPSHOT_LIMIT,
            }
            p = {
                "protocol_version": PROTOCOL_VERSION,
                "limit": snap["limit"],
                "device_id": self.device_id,
            }
            if snap["snapshot_seq"] is not None:
                p.update(snapshot_seq=snap["snapshot_seq"], cursor=snap["cursor"])
            res = self.call("sync_snapshot", p)
            if res.get("full_resync_required"):
                self.store.put("snapshot", None)
                continue
            with self.store.transaction():
                snap["snapshot_seq"] = res["snapshot_seq"]
                for item in res["rows"]:
                    self.apply_incoming(item["entity"], item["row"])
                    snap["seen"].setdefault(item["entity"], []).append(item["id"])
                for entity in res["completed_entities"]:
                    self._prune(entity, set(snap["seen"].get(entity, [])))
                snap["cursor"] = res["cursor"]
                if res["has_more"]:
                    self.store.put("snapshot", snap)
                else:
                    self.store.put("snapshot", None)
                    self.store.put("cursor", snap["snapshot_seq"])
                    self.store.put("full_resyncs", self.store.get("full_resyncs", 0) + 1)
            if not res["has_more"]:
                return True
            pages += 1
            if stop_after_pages is not None and pages >= stop_after_pages:
                return False

    def _prune(self, entity: str, seen: set[str]) -> None:
        """§5 step 4: local rows that were in no page and have no pending op go."""
        for id in self.store.row_ids(entity):
            if id not in seen and not self.store.outbox_for(entity, id):
                self._apply_purge(entity, id)

    # -- sync -------------------------------------------------------------------------------

    def sync(self) -> None:
        """Push, then pull until caught up (02 §4, §5). A store without a cursor (first sign-in) and
        a full_resync_required answer run a full resync. An unfinished full resync resumes first."""
        self._require_network()
        self.ensure_registered()
        if self.store.get("snapshot"):
            self.full_resync()
        resync = self.push()
        if resync or self.store.get("cursor") is None:
            self.full_resync()
        self.pull()

    def on_broadcast(self, seq: int) -> bool:
        """A Realtime broadcast: pull when seq is above the cursor (02 §4). Returns True when it
        pulled."""
        if seq <= (self.store.get("cursor") or 0):
            return False
        self.pull()
        return True

    # -- blobs (02 §8) ----------------------------------------------------------------------

    def upload(self, asset_id: str | None = None, interrupt: bool = False) -> None:
        """Uploads queued bytes whose asset row the server has, then calls asset_mark_uploaded. A
        duplicate object counts as success. interrupt: the transfer stops before it completes."""
        self._require_network()
        unacked = {op["id"] for op in self.store.outbox() if op["entity"] == "assets"}
        for entry in self.store.uploads():
            aid = entry["asset_id"]
            if (asset_id and aid != asset_id) or aid in unacked:
                continue
            row = self.store.row("assets", aid)
            if row is None or row.get("state") != "pending_upload":
                self.store.upload_done(aid)
                continue
            if interrupt:
                self.store.upload_failed(aid, "the connection dropped during the transfer")
                continue
            data = self.store.get_bytes(aid)
            token = self.session.access_token
            self.stack.upload(row["bucket"], row["storage_path"], data, token, row["mime"])
            res = self.call(
                "asset_mark_uploaded", {"protocol_version": PROTOCOL_VERSION, "asset_id": aid}
            )
            with self.store.transaction():
                if res["status"] == "applied":
                    self.store.upload_done(aid)
                    self.apply_incoming("assets", res["asset"])
                elif res["status"] in ("target_deleted", "forbidden_reference"):
                    self.store.upload_done(aid)
                else:
                    self.store.upload_failed(aid, res["status"])

    def download(self, asset_id: str | None = None, item_id: str | None = None) -> None:
        """Downloads uploaded assets this device does not hold and checks their sha256."""
        self._require_network()
        for row in self.store.rows("assets"):
            if row.get("state") != "uploaded" or self.store.get_bytes(row["id"]) is not None:
                continue
            if (asset_id and row["id"] != asset_id) or (item_id and row.get("item_id") != item_id):
                continue
            data = self.stack.download(
                row["bucket"], row["storage_path"], self.session.access_token
            )
            if hashlib.sha256(data).hexdigest() != row["sha256"]:
                raise RuntimeError(f"asset {row['id']}: downloaded bytes do not match sha256")
            self.store.put_bytes(row["id"], data)

    # -- Needs attention and status ---------------------------------------------------------

    def attention(self) -> list[str]:
        """Kinds of the open Needs attention entries: paused ops (their ack status), dropped
        restores (purged) and failed assets (asset_failed) other than website previews and
        icons, which are looked up again (asset_needs_attention)."""
        kinds = [op["paused"] for op in self.store.outbox(paused=True)]
        kinds += [n["kind"] for n in self.store.notices()]
        kinds += ["asset_failed" for a in self.store.rows("assets") if asset_needs_attention(a)]
        return sorted(kinds)

    def discard(self, kind: str | None = None) -> None:
        """Drops paused ops (and notices) of kind, or all. Each row returns to the server's state
        with the remaining pending ops on top."""
        with self.store.transaction():
            rows = set()
            for op in self.store.outbox(paused=True):
                if kind is None or op["paused"] == kind:
                    self.store.remove_op(op["client_change_id"])
                    if op["id"] is not None:
                        rows.add((op["entity"], op["id"]))
            self.store.clear_notices(kind)
            for entity, id in sorted(rows):
                base = self.store.base(entity, id)
                if entity == "items" and base and base.get("purged_at"):
                    continue
                self._rebuild(entity, id, base)

    def retry(self) -> None:
        with self.store.transaction():
            self.store.unpause_all()

    def op_item(self, op: dict) -> str | None:
        change = op["change"]
        if change["entity"] == "jobs":
            return change.get("item_id")
        fields = change.get("fields") or {}
        if change["entity"] == "items" or change["entity"] in DETAIL_ENTITIES:
            return change["id"]
        if "item_id" in fields:
            return fields["item_id"]
        row = self.store.row(change["entity"], change["id"])
        return row.get("item_id") if row else None

    def item_status(self, item_id: str) -> dict:
        """02 §12 for one item from this device's local state."""
        item = self.store.row("items", item_id) or {}
        ops = [op for op in self.store.outbox() if self.op_item(op) == item_id]
        paused = [op["paused"] for op in ops if op["paused"]]
        reading = None
        detail = self.store.row(
            "transcripts" if item.get("type") == "video" else "reading_content", item_id
        )
        if detail:
            reading = detail.get("state")
        assets = [
            {
                "id": a["id"],
                "role": a["role"],
                "server_state": a["state"],
                "origin_here": a.get("origin_device_id") == self.device_id,
                "local": self.store.get_bytes(a["id"]) is not None,
            }
            for a in self.store.rows("assets")
            if a.get("item_id") == item_id
        ]
        return derive(
            {
                "type": item.get("type", "note"),
                "cover_asset_id": item.get("cover_asset_id"),
                "outbox": {
                    "pending": len(ops) - len(paused),
                    "in_flight": 0,
                    "paused_error": paused[0] if paused else None,
                },
                "network": "online" if self.device.online else "offline",
                "session": self.session_state,
                "assets": assets,
                "reading": reading,
            }
        )


class Device:
    """One install: an app on a Mac or an iPhone, or the extension in one Firefox profile."""

    def __init__(self, stack: Stack, name: str, platform: str, root: Path):
        self.stack = stack
        self.name = name
        self.platform = platform
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        self.online = True
        self.clock_offset_ms = 0
        self.drop_next_ack = False
        self.accounts: dict[str, Account] = {}
        self.active: Account | None = None
        self._load()

    def now_ms(self) -> int:
        return int(time.time() * 1000) + self.clock_offset_ms

    def _state_path(self) -> Path:
        return self.root / "device.json"

    def _save(self) -> None:
        self._state_path().write_text(
            json.dumps({"active": self.active.user_id if self.active else None})
        )

    def _load(self) -> None:
        if self._state_path().exists():
            active = json.loads(self._state_path().read_text())["active"]
            self.active = self.account(active) if active else None

    def account(self, user_id: str) -> Account:
        if user_id not in self.accounts:
            self.accounts[user_id] = Account(self, user_id)
        return self.accounts[user_id]

    def sign_in(self, email: str, password: str) -> Account:
        """Signs in and opens that user's store. Another account's store stays as it is."""
        session = self.stack.sign_in(email, password)
        account = self.account(session.user_id)
        account.set_session(session)
        self.active = account
        self._save()
        return account

    def sign_out(self) -> None:
        """Keeps the account's files and pending work (02 §11)."""
        if self.active is None:
            return
        session = self.active.session
        if session and self.online:
            self.stack.sign_out(session)
        self.active.set_session(None)
        self.active = None
        self._save()

    def restart(self) -> None:
        """The app quits and opens again: memory is lost; stores and sessions are read from disk."""
        for account in self.accounts.values():
            account.close()
        self.accounts = {}
        self.active = None
        self.drop_next_ack = False
        self._load()

    def close(self) -> None:
        for account in self.accounts.values():
            account.close()

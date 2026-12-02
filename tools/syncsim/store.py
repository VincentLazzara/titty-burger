"""Per-account local store (02 "Client-only tables", §11): one SQLite file per install and user.

Rows hold the synced row as JSON with its field_versions, and base: the row as the server last sent
it. The outbox is FIFO. Notices are Needs attention entries without an outbox op (a dropped
restore). assets_local holds bytes; uploads is the upload queue.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

SCHEMA = """
create table if not exists rows (
  entity text not null, id text not null, data text not null, base text, primary key (entity, id));
create table if not exists outbox (
  pos integer primary key autoincrement, client_change_id text not null unique,
  entity text not null, id text, op text not null, change text not null, created_at text not null,
  attempts integer not null default 0, last_error text, paused text, detail text);
create table if not exists notices (
  pos integer primary key autoincrement, kind text not null, entity text, row_id text, detail text);
create table if not exists assets_local (asset_id text primary key, data blob not null);
create table if not exists uploads (
  asset_id text primary key, attempts integer not null default 0, last_error text);
create table if not exists state (key text primary key, value text);
"""


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.db = sqlite3.connect(path, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)

    def close(self) -> None:
        self.db.close()

    def transaction(self):
        return _Tx(self.db)

    # -- state ------------------------------------------------------------------------------

    def get(self, key: str, default=None):
        row = self.db.execute("select value from state where key = ?", (key,)).fetchone()
        return json.loads(row["value"]) if row else default

    def put(self, key: str, value) -> None:
        self.db.execute(
            "insert into state (key, value) values (?, ?) "
            "on conflict (key) do update set value = excluded.value",
            (key, json.dumps(value)),
        )

    # -- rows -------------------------------------------------------------------------------

    def row(self, entity: str, id: str) -> dict | None:
        r = self.db.execute(
            "select data from rows where entity = ? and id = ?", (entity, id)
        ).fetchone()
        return json.loads(r["data"]) if r else None

    def save_row(self, entity: str, row: dict) -> None:
        self.db.execute(
            "insert into rows (entity, id, data) values (?, ?, ?) "
            "on conflict (entity, id) do update set data = excluded.data",
            (entity, row["id"], json.dumps(row)),
        )

    def base(self, entity: str, id: str) -> dict | None:
        """The row as the server last sent it, without local ops."""
        r = self.db.execute(
            "select base from rows where entity = ? and id = ?", (entity, id)
        ).fetchone()
        return json.loads(r["base"]) if r and r["base"] else None

    def save_base(self, entity: str, id: str, base: dict) -> None:
        self.db.execute(
            "update rows set base = ? where entity = ? and id = ?", (json.dumps(base), entity, id)
        )

    def delete_row(self, entity: str, id: str) -> None:
        self.db.execute("delete from rows where entity = ? and id = ?", (entity, id))

    def rows(self, entity: str) -> list[dict]:
        return [
            json.loads(r["data"])
            for r in self.db.execute(
                "select data from rows where entity = ? order by id", (entity,)
            )
        ]

    def row_ids(self, entity: str) -> list[str]:
        return [r["id"] for r in self.db.execute("select id from rows where entity = ?", (entity,))]

    # -- outbox -----------------------------------------------------------------------------

    def append(self, change: dict, created_at: str) -> None:
        self.db.execute(
            "insert into outbox (client_change_id, entity, id, op, change, created_at) "
            "values (?, ?, ?, ?, ?, ?)",
            (
                change["client_change_id"],
                change["entity"],
                change.get("id"),
                change["op"],
                json.dumps(change),
                created_at,
            ),
        )

    def outbox(self, *, paused: bool | None = None) -> list[dict]:
        sql = "select * from outbox"
        if paused is True:
            sql += " where paused is not null"
        elif paused is False:
            sql += " where paused is null"
        return [_op(r) for r in self.db.execute(sql + " order by pos")]

    def outbox_for(self, entity: str, id: str) -> list[dict]:
        return [
            _op(r)
            for r in self.db.execute(
                "select * from outbox where entity = ? and id = ? order by pos", (entity, id)
            )
        ]

    def update_change(self, client_change_id: str, change: dict) -> None:
        self.db.execute(
            "update outbox set change = ? where client_change_id = ?",
            (json.dumps(change), client_change_id),
        )

    def remove_op(self, client_change_id: str) -> None:
        self.db.execute("delete from outbox where client_change_id = ?", (client_change_id,))

    def pause_op(self, client_change_id: str, status: str, detail: dict) -> None:
        self.db.execute(
            "update outbox set paused = ?, detail = ? where client_change_id = ?",
            (status, json.dumps(detail), client_change_id),
        )

    def unpause_all(self) -> None:
        self.db.execute("update outbox set paused = null, detail = null")

    def count_attempt(self, client_change_ids: list[str]) -> None:
        """Counted before the request is sent: a revision op with attempts > 0 is never edited in
        place again (02 note_revisions)."""
        self.db.executemany(
            "update outbox set attempts = attempts + 1 where client_change_id = ?",
            [(c,) for c in client_change_ids],
        )

    def note_error(self, client_change_ids: list[str], error: str) -> None:
        self.db.executemany(
            "update outbox set last_error = ? where client_change_id = ?",
            [(error, c) for c in client_change_ids],
        )

    # -- notices ----------------------------------------------------------------------------

    def add_notice(self, kind: str, entity: str | None, row_id: str | None, detail: dict) -> None:
        self.db.execute(
            "insert into notices (kind, entity, row_id, detail) values (?, ?, ?, ?)",
            (kind, entity, row_id, json.dumps(detail)),
        )

    def notices(self) -> list[dict]:
        return [dict(r) for r in self.db.execute("select * from notices order by pos")]

    def clear_notices(self, kind: str | None = None) -> None:
        if kind is None:
            self.db.execute("delete from notices")
        else:
            self.db.execute("delete from notices where kind = ?", (kind,))

    # -- bytes and uploads ------------------------------------------------------------------

    def put_bytes(self, asset_id: str, data: bytes) -> None:
        self.db.execute(
            "insert into assets_local (asset_id, data) values (?, ?) "
            "on conflict (asset_id) do update set data = excluded.data",
            (asset_id, data),
        )

    def get_bytes(self, asset_id: str) -> bytes | None:
        r = self.db.execute(
            "select data from assets_local where asset_id = ?", (asset_id,)
        ).fetchone()
        return bytes(r["data"]) if r else None

    def queue_upload(self, asset_id: str) -> None:
        self.db.execute("insert or ignore into uploads (asset_id) values (?)", (asset_id,))

    def uploads(self) -> list[dict]:
        return [dict(r) for r in self.db.execute("select * from uploads order by rowid")]

    def upload_failed(self, asset_id: str, error: str) -> None:
        self.db.execute(
            "update uploads set attempts = attempts + 1, last_error = ? where asset_id = ?",
            (error, asset_id),
        )

    def upload_done(self, asset_id: str) -> None:
        self.db.execute("delete from uploads where asset_id = ?", (asset_id,))


def _op(r: sqlite3.Row) -> dict:
    op = dict(r)
    op["change"] = json.loads(op["change"])
    op["detail"] = json.loads(op["detail"]) if op["detail"] else None
    return op


class _Tx:
    def __init__(self, db: sqlite3.Connection):
        self.db = db

    def __enter__(self):
        self.db.execute("begin")
        return self

    def __exit__(self, exc_type, exc, tb):
        self.db.execute("commit" if exc_type is None else "rollback")
        return False

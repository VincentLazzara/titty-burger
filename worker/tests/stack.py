"""The local Supabase stack for worker tests.

URL and keys come from SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and
SUPABASE_DB_URL, else from `supabase status -o env` in the repository. The database connection is
for test setup and checks only (moving queue time, reading app_private.jobs); the worker itself
uses PostgREST.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
import psycopg
from psycopg.rows import dict_row
from saver_worker.jobs import Job, WorkerApi

REPO = Path(__file__).resolve().parents[2]


def load_env() -> dict[str, str]:
    names = {
        "API_URL": "SUPABASE_URL",
        "ANON_KEY": "SUPABASE_ANON_KEY",
        "SERVICE_ROLE_KEY": "SUPABASE_SERVICE_ROLE_KEY",
        "DB_URL": "SUPABASE_DB_URL",
    }
    values = {k: os.environ[v] for k, v in names.items() if os.environ.get(v)}
    if len(values) < len(names):
        binary = shutil.which("supabase") or str(Path.home() / ".local/bin/supabase")
        out = subprocess.run(
            [binary, "status", "-o", "env"], cwd=REPO, capture_output=True, text=True, check=True
        ).stdout
        for line in out.splitlines():
            key, sep, value = line.partition("=")
            if sep and key in names and key not in values:
                values[key] = value.strip('"')
    return values


def hlc(device: str, counter: int = 0) -> str:
    return f"{int(time.time() * 1000):015d}:{counter:05d}:{device}"


def change(
    entity: str, row_id: str | None, fields: dict[str, Any], device: str, *, op: str = "upsert"
) -> dict[str, Any]:
    version = hlc(device)
    out: dict[str, Any] = {
        "client_change_id": str(uuid.uuid4()),
        "entity": entity,
        "id": row_id,
        "op": op,
        "fields": fields,
        "versions": {"deleted_at": version}
        if op in ("delete", "restore")
        else dict.fromkeys(fields, version),
    }
    return out


class Stack:
    def __init__(self) -> None:
        env = load_env()
        self.url = env["API_URL"].rstrip("/")
        self.anon_key = env["ANON_KEY"]
        self.service_key = env["SERVICE_ROLE_KEY"]
        self.db = psycopg.connect(env["DB_URL"], autocommit=True, row_factory=dict_row)

    def sql(self, query: str, *args: Any) -> list[dict[str, Any]]:
        with self.db.cursor() as cur:
            cur.execute(query, args)
            return cur.fetchall() if cur.description else []

    def one(self, query: str, *args: Any) -> dict[str, Any] | None:
        rows = self.sql(query, *args)
        return rows[0] if rows else None

    def job(self, item_id: str, kind: str) -> dict[str, Any]:
        """The item's job of kind: the live one, else the latest."""
        row = self.one(
            "select * from app_private.jobs where item_id = %s and kind = %s"
            " order by (state in ('waiting_for_input', 'queued', 'running')) desc,"
            " updated_at desc limit 1",
            item_id,
            kind,
        )
        assert row is not None, f"no {kind} job for {item_id}"
        return row

    def make_visible(self, queue: str, msg_id: int) -> None:
        """Time passes: the message's visibility timeout or backoff is over."""
        self.sql("select pgmq.set_vt(%s, %s, 0)", queue, msg_id)

    def unclaim(self, job: Job) -> None:
        """Puts back a job another test or agent owns, as if this claim never happened."""
        row = self.one(
            "update app_private.jobs set state = 'queued', claim_token = null,"
            " attempts = attempts - 1 where id = %s and claim_token = %s returning msg_id",
            job.job_id,
            job.claim_token,
        )
        if row:
            self.make_visible(job.queue, row["msg_id"])

    def user(self) -> User:
        return User(self)


class User:
    """A confirmed user with one registered device, calling client RPCs with its own JWT."""

    def __init__(self, stack: Stack) -> None:
        self.stack = stack
        email = f"wp07-{uuid.uuid4()}@test.local"
        password = f"pw-{uuid.uuid4()}"
        service = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
        with httpx.Client(base_url=stack.url, timeout=30) as http:
            created = http.post(
                "/auth/v1/admin/users",
                json={"email": email, "password": password, "email_confirm": True},
                headers=service,
            )
            created.raise_for_status()
            self.id: str = created.json()["id"]
            token = http.post(
                "/auth/v1/token?grant_type=password",
                json={"email": email, "password": password},
                headers={"apikey": stack.anon_key},
            )
            token.raise_for_status()
        self.headers = {
            "apikey": stack.anon_key,
            "Authorization": f"Bearer {token.json()['access_token']}",
        }
        self.device = str(uuid.uuid4())
        res = self.rpc("register_device", {"device_id": self.device, "platform": "mac"})
        assert res["status"] == "applied", res

    def rpc(self, name: str, payload: dict[str, Any]) -> dict[str, Any]:
        with httpx.Client(timeout=30) as http:
            response = http.post(
                f"{self.stack.url}/rest/v1/rpc/{name}",
                json={"p": {"protocol_version": 1, **payload}},
                headers=self.headers,
            )
        assert response.status_code == 200, response.text
        return response.json()

    def push(self, *changes: dict[str, Any]) -> list[dict[str, Any]]:
        res = self.rpc("sync_push", {"device_id": self.device, "changes": list(changes)})
        acks = res["acks"]
        assert all(a["status"] == "applied" for a in acks), acks
        return acks

    def change(self, entity: str, row_id: str | None, fields: dict[str, Any], **kw: Any) -> dict:
        return change(entity, row_id, fields, self.device, **kw)

    def new_asset(
        self, item_id: str, data: bytes, role: str = "original", mime: str = "image/png"
    ) -> tuple[str, dict]:
        asset_id = str(uuid.uuid4())
        sha = hashlib.sha256(data).hexdigest()
        bucket = "originals" if role in ("original", "screenshot", "snapshot") else "derived"
        fields = {
            "item_id": item_id,
            "role": role,
            "acquisition": "page_local",
            "mime": mime,
            "bytes": len(data),
            "sha256": sha,
            "bucket": bucket,
            "storage_path": f"{self.id}/{sha}",
            "state": "pending_upload",
            "origin_device_id": self.device,
        }
        return asset_id, self.change("assets", asset_id, fields)

    def product_with_cover(self) -> tuple[str, str, bytes]:
        """A product item whose cover is not uploaded yet: its polish job waits for it."""
        item_id = str(uuid.uuid4())
        data = b"cover:" + os.urandom(32)
        asset_id, asset = self.new_asset(item_id, data)
        self.push(
            self.change("items", item_id, {"type": "product", "captured_by": "extension"}),
            asset,
            self.change("product_details", item_id, {"price": 10}),
            self.change("items", item_id, {"cover_asset_id": asset_id}),
        )
        return item_id, asset_id, data

    def video(self) -> str:
        """A video item with a transcripts row: its transcribe job is queued at once."""
        item_id = str(uuid.uuid4())
        self.push(
            self.change(
                "items",
                item_id,
                {
                    "type": "video",
                    "captured_by": "extension",
                    "source_url": f"https://video.example.com/watch?v={item_id}",
                },
            ),
            self.change("transcripts", item_id, {"state": "queued"}),
        )
        return item_id

    def article(
        self, url: str, item_type: str = "article", captured_by: str = "share"
    ) -> tuple[str, list[dict[str, Any]]]:
        """An item with a reading_content row and no snapshot: its archive job fetches the URL.
        A bookmark here is a bookmark made available for reading. Returns the item id and the
        changes, so a caller can push a snapshot asset in the same batch."""
        item_id = str(uuid.uuid4())
        return item_id, [
            self.change(
                "items", item_id, {"type": item_type, "captured_by": captured_by, "source_url": url}
            ),
            self.change("reading_content", item_id, {"state": "link_saved"}),
        ]

    def mark_uploaded(self, asset_id: str) -> dict[str, Any]:
        return self.rpc("asset_mark_uploaded", {"asset_id": asset_id})

    def cleanup(self) -> None:
        """Cancels this user's open jobs so that their messages do not stay in the shared queues."""
        self.stack.sql(
            "update app_private.jobs set state = 'cancelled', claim_token = null"
            " where user_id = %s and state in ('waiting_for_input', 'queued', 'running')",
            self.id,
        )


class OwnJobsApi(WorkerApi):
    """WorkerApi that hands out only the test users' jobs. The local stack is shared: jobs of other
    tests and agents that a claim takes are put back at once."""

    def __init__(self, base: WorkerApi, stack: Stack, users: set[str]) -> None:
        super().__init__(base.base_url, "unused", base.client)
        self.headers = base.headers
        self.stack, self.users = stack, users
        self.completed: list[dict[str, Any]] = []
        self.failed: list[dict[str, Any]] = []

    async def claim(self, queue: str, vt_seconds: int, max_jobs: int) -> list[Job]:
        # Other jobs stay claimed until the reads are over: put back at once, they would be read
        # again first, and a queue holding ten or more of them would never reach ours.
        own: list[Job] = []
        held: list[Job] = []
        try:
            for _ in range(20):
                batch = await super().claim(queue, vt_seconds, 10)
                for job in batch:
                    if job.user_id in self.users and len(own) < max_jobs:
                        own.append(job)
                    else:
                        held.append(job)
                if own or not batch:
                    break
        finally:
            for job in held:
                self.stack.unclaim(job)
        return own

    async def complete(self, job: Job, outputs: list[dict[str, Any]]) -> dict[str, Any]:
        res = await super().complete(job, outputs)
        self.completed.append(res)
        return res

    async def fail(self, job: Job, error: str, retryable: bool, outcome: str | None = None):
        res = await super().fail(job, error, retryable, outcome)
        self.failed.append(res)
        return res

    async def claim_job(self, queue: str, job_id: str, vt_seconds: int = 600) -> Job:
        """Claims one specific job (it must be claimable now)."""
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            for job in await self.claim(queue, vt_seconds, 10):
                if job.job_id == job_id:
                    return job
                self.stack.unclaim(job)
            await asyncio.sleep(0.2)
        raise AssertionError(f"job {job_id} was not claimable on {queue}")

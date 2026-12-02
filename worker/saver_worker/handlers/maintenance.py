"""Maintenance handlers (docs/dev-plan/03): mirror, storage_gc and purge_account. Restore drill
tools (docs/ops/restore-drill.md): verify-assets, restore-media and mirror on the command line.

    python -m saver_worker.handlers.maintenance verify-assets [--sample N|all] [--user UUID]
    python -m saver_worker.handlers.maintenance restore-media [--bucket B] [--from-deleted DAY]
    python -m saver_worker.handlers.maintenance mirror [--date YYYY-MM-DD] [--dry-run]

Mirror settings (all of them, or none: then a mirror job fails without retry):
STORAGE_S3_ACCESS_KEY_ID, STORAGE_S3_SECRET_ACCESS_KEY, STORAGE_S3_REGION, STORAGE_S3_ENDPOINT
(default SUPABASE_URL/storage/v1/s3); R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_ENDPOINT or
CLOUDFLARE_ACCOUNT_ID. Optional: R2_PROVIDER (Cloudflare), R2_REGION (auto), STORAGE_S3_PROVIDER
(Other), MIRROR_BUCKET (saver-mirror), MIRROR_DELETED_BUCKET (saver-mirror-deleted),
MIRROR_RCLONE_FLAGS (extra rclone flags, for example --bwlimit 4M), MIRROR_TIMEOUT_SECONDS (43200),
RCLONE_BINARY (rclone).
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import json
import logging
import os
import random
import re
import shlex
import signal
import sys
import time
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any
from urllib.parse import quote

import httpx

from ..jobs import ConfigError, Handler, JobContext, JobError, RpcError, WorkerApi, log_event
from ..redact import redact_text
from ..storage import BUCKETS, IntegrityError, Storage

# ---------------------------------------------------------------------------------------------
# Mirror: rclone sync from the Storage S3 endpoint to R2 (docs/dev-plan/03 "Backups and restore")
# ---------------------------------------------------------------------------------------------

NOT_CONFIGURED = "The mirror is not configured on this worker."
NO_RCLONE = "rclone is not installed on this worker."
# Object paths are {user_id}/{sha256}, so the same path and size means the same bytes. Modification
# times are not compared: Supabase S3 cannot set them (CopyObject answers 500).
COMMON_FLAGS = (
    "--size-only",
    "--fast-list",
    "--use-json-log",
    "--log-level",
    "NOTICE",
    "--stats-log-level",
    "NOTICE",
)
# rclone exit codes that another attempt does not fix: usage error, directory (bucket) not found,
# fatal error (for example refused credentials).
FINAL_EXIT_CODES = {2: "usage error", 3: "bucket not found", 7: "fatal error"}
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_SHA256 = re.compile(r"\b[0-9a-f]{64}\b")


@dataclass(frozen=True)
class S3Remote:
    """An rclone S3 remote, configured through RCLONE_CONFIG_<NAME>_* variables (no config file)."""

    name: str
    provider: str
    endpoint: str
    region: str
    access_key_id: str = field(repr=False)
    secret_access_key: str = field(repr=False)

    def env(self) -> dict[str, str]:
        p = f"RCLONE_CONFIG_{self.name.upper()}_"
        return {
            p + "TYPE": "s3",
            p + "PROVIDER": self.provider,
            p + "ENDPOINT": self.endpoint,
            p + "REGION": self.region,
            p + "ACCESS_KEY_ID": self.access_key_id,
            p + "SECRET_ACCESS_KEY": self.secret_access_key,
            p + "FORCE_PATH_STYLE": "true",
            # The R2 token is scoped to two buckets and cannot create or check buckets.
            p + "NO_CHECK_BUCKET": "true",
        }


@dataclass(frozen=True)
class MirrorSettings:
    storage: S3Remote | None = None  # remote "storage": the project's Storage S3 endpoint
    r2: S3Remote | None = None  # remote "r2"
    mirror_bucket: str = "saver-mirror"
    deleted_bucket: str = "saver-mirror-deleted"
    buckets: tuple[str, ...] = BUCKETS
    extra_flags: tuple[str, ...] = ()
    timeout_seconds: float = 12 * 3600
    rclone: str = "rclone"

    @property
    def configured(self) -> bool:
        return self.storage is not None and self.r2 is not None

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> MirrorSettings:
        def get(name: str, default: str = "") -> str:
            return env.get(name, "").strip() or default

        storage_keys = (
            "STORAGE_S3_ACCESS_KEY_ID",
            "STORAGE_S3_SECRET_ACCESS_KEY",
            "STORAGE_S3_REGION",
        )
        r2_keys = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
        r2_endpoint = get("R2_ENDPOINT")
        if not r2_endpoint and get("CLOUDFLARE_ACCOUNT_ID"):
            r2_endpoint = f"https://{get('CLOUDFLARE_ACCOUNT_ID')}.r2.cloudflarestorage.com"
        storage_endpoint = get("STORAGE_S3_ENDPOINT")
        if not storage_endpoint and get("SUPABASE_URL"):
            storage_endpoint = get("SUPABASE_URL").rstrip("/") + "/storage/v1/s3"
        given = [k for k in (*storage_keys, *r2_keys) if get(k)]
        timeout = get("MIRROR_TIMEOUT_SECONDS", "43200")
        try:
            timeout_seconds = float(timeout)
        except ValueError:
            raise ConfigError("MIRROR_TIMEOUT_SECONDS must be a number") from None
        if not 60 <= timeout_seconds <= 7 * 86400:
            raise ConfigError("MIRROR_TIMEOUT_SECONDS must be between 60 and 604800")
        try:
            flags = tuple(shlex.split(get("MIRROR_RCLONE_FLAGS")))
        except ValueError as e:
            raise ConfigError(f"MIRROR_RCLONE_FLAGS: {e}") from None
        base = cls(
            mirror_bucket=get("MIRROR_BUCKET", "saver-mirror"),
            deleted_bucket=get("MIRROR_DELETED_BUCKET", "saver-mirror-deleted"),
            extra_flags=flags,
            timeout_seconds=timeout_seconds,
            rclone=get("RCLONE_BINARY", "rclone"),
        )
        if base.mirror_bucket == base.deleted_bucket:
            raise ConfigError("MIRROR_BUCKET and MIRROR_DELETED_BUCKET must differ")
        if not given:
            return base
        missing = [k for k in (*storage_keys, *r2_keys) if not get(k)]
        if not r2_endpoint:
            missing.append("R2_ENDPOINT or CLOUDFLARE_ACCOUNT_ID")
        if not storage_endpoint:
            missing.append("STORAGE_S3_ENDPOINT or SUPABASE_URL")
        if missing:
            raise ConfigError(f"mirror settings incomplete; missing: {', '.join(missing)}")
        storage = S3Remote(
            "storage",
            get("STORAGE_S3_PROVIDER", "Other"),
            storage_endpoint,
            get("STORAGE_S3_REGION"),
            get("STORAGE_S3_ACCESS_KEY_ID"),
            get("STORAGE_S3_SECRET_ACCESS_KEY"),
        )
        r2 = S3Remote(
            "r2",
            get("R2_PROVIDER", "Cloudflare"),
            r2_endpoint,
            get("R2_REGION", "auto"),
            get("R2_ACCESS_KEY_ID"),
            get("R2_SECRET_ACCESS_KEY"),
        )
        return MirrorSettings(**{**base.__dict__, "storage": storage, "r2": r2})

    def env(self) -> dict[str, str]:
        """The rclone process environment: the two remotes and no config file. Nothing else of the
        worker's environment (the service-role key) reaches rclone."""
        out = {
            "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
            "RCLONE_CONFIG": "/dev/null",
        }
        for remote in (self.storage, self.r2):
            if remote:
                out.update(remote.env())
        return out


def mirror_argv(s: MirrorSettings, bucket: str, day: str, stats: str = "10m") -> list[str]:
    """`rclone sync` of one bucket into R2. Deleted and replaced objects move to the deleted bucket
    under the job's date; an R2 lifecycle rule removes them after 30 days."""
    return [
        s.rclone,
        "sync",
        f"storage:{bucket}",
        f"r2:{s.mirror_bucket}/{bucket}",
        "--backup-dir",
        f"r2:{s.deleted_bucket}/{day}/{bucket}",
        *COMMON_FLAGS,
        "--stats",
        stats,
        *s.extra_flags,
    ]


def restore_argv(
    s: MirrorSettings, bucket: str, *, from_deleted: str | None = None, stats: str = "30s"
) -> list[str]:
    """`rclone copy` of one mirrored bucket into the project's Storage. --no-check-dest: a restored
    database already has storage.objects rows, so Storage lists every object as present with the
    right size even when its bytes are missing; a normal copy would skip them all."""
    source = (
        f"r2:{s.mirror_bucket}/{bucket}"
        if from_deleted is None
        else f"r2:{s.deleted_bucket}/{from_deleted}/{bucket}"
    )
    return [
        s.rclone,
        "copy",
        source,
        f"storage:{bucket}",
        "--no-check-dest",
        *COMMON_FLAGS,
        "--stats",
        stats,
        *s.extra_flags,
    ]


def job_day(input_key: str) -> str:
    """The UTC date of a mirror job (`mirror:YYYY-MM-DD`, server time), else today in UTC."""
    m = _DATE.search(input_key or "")
    return m.group(0) if m else datetime.now(UTC).date().isoformat()


@dataclass
class RcloneResult:
    exit_code: int
    seconds: float
    stats: dict[str, Any] = field(default_factory=dict)
    error_lines: int = 0
    last_error: str = ""

    def summary(self) -> dict[str, Any]:
        s = self.stats
        return {
            "exit_code": self.exit_code,
            "seconds": round(self.seconds, 1),
            "transfers": s.get("transfers", 0),
            "bytes": s.get("bytes", 0),
            "checks": s.get("checks", 0),
            "deletes": s.get("deletes", 0),
            "moved_to_backup": s.get("renames", 0) + s.get("serverSideMoves", 0),
            "errors": s.get("errors", 0),
            "error_lines": self.error_lines,
        }


class RcloneTimeout(Exception):
    pass


async def run_rclone(
    argv: Sequence[str],
    env: Mapping[str, str],
    timeout: float,
    on_stats: Callable[[dict[str, Any]], None] | None = None,
) -> RcloneResult:
    """Runs rclone in its own process group and reads its JSON log line by line. Kills the group on
    timeout or cancellation. Keeps only counts, the last stats and the last error message."""
    started = time.monotonic()
    proc = await asyncio.create_subprocess_exec(
        *argv,
        env=dict(env),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
        limit=1 << 20,
    )
    result = RcloneResult(exit_code=-1, seconds=0.0)
    assert proc.stderr is not None

    async def read() -> None:
        async for raw in proc.stderr:
            try:
                entry = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(entry, dict):
                continue
            if isinstance(entry.get("stats"), dict):
                result.stats = entry["stats"]
                if on_stats:
                    on_stats(entry["stats"])
            if entry.get("level") in ("error", "critical", "fatal"):
                result.error_lines += 1
                result.last_error = _clean(str(entry.get("msg", "")))
        await proc.wait()

    try:
        async with asyncio.timeout(timeout):
            await read()
    except BaseException as e:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        await proc.wait()
        if isinstance(e, TimeoutError):
            raise RcloneTimeout from None
        raise
    result.exit_code = proc.returncode if proc.returncode is not None else -1
    result.seconds = time.monotonic() - started
    return result


def _clean(message: str) -> str:
    """An rclone message for the log: no sha256 (object names), URLs or tokens."""
    return redact_text(_SHA256.sub("[sha256]", message))[:200]


Runner = Callable[..., Any]


def make_mirror_handler(settings: MirrorSettings, runner: Runner = run_rclone) -> Handler:
    async def mirror(ctx: JobContext) -> None:
        if not settings.configured:
            raise JobError(NOT_CONFIGURED, retryable=False, code="mirror_not_configured")
        day = job_day(ctx.job.input_key)
        failures: list[tuple[str, int, bool]] = []
        for bucket in settings.buckets:
            argv = mirror_argv(settings, bucket, day)
            try:
                res: RcloneResult = await runner(argv, settings.env(), settings.timeout_seconds)
            except FileNotFoundError:
                raise JobError(NO_RCLONE, retryable=False, code="no_rclone") from None
            except RcloneTimeout:
                hours = settings.timeout_seconds / 3600
                raise JobError(
                    f"The mirror of {bucket} took longer than {hours:g} hours.",
                    code="mirror_timeout",
                ) from None
            level = logging.INFO if res.exit_code == 0 else logging.ERROR
            fields = {**ctx.job.ids, "bucket": bucket, "day": day, **res.summary()}
            if res.last_error:
                fields["rclone_error"] = res.last_error
            log_event(level, "mirror_bucket", **fields)
            if res.exit_code != 0:
                failures.append((bucket, res.exit_code, res.exit_code not in FINAL_EXIT_CODES))
        if failures:
            bucket, code, _ = failures[0]
            reason = FINAL_EXIT_CODES.get(code, "error")
            raise JobError(
                f"The mirror of {bucket} failed (rclone exit {code}, {reason}).",
                retryable=all(retry for _, _, retry in failures),
                code="mirror_failed",
            )
        return None

    return mirror


# ---------------------------------------------------------------------------------------------
# Storage GC (docs/dev-plan/03 "Storage")
# ---------------------------------------------------------------------------------------------

GC_BATCH = 1000


def make_storage_gc_handler(batch: int = GC_BATCH) -> Handler:
    async def storage_gc(ctx: JobContext) -> None:
        totals = {"listed": 0, "removed": 0, "rearmed": 0, "failed": 0, "requeued": 0, "rounds": 0}
        while not ctx.stopping.is_set():
            try:
                listed = (await ctx.api.rpc("storage_gc_candidates", {"limit": batch}))["objects"]
                if not listed:
                    break
                by_bucket: dict[str, list[str]] = defaultdict(list)
                for obj in listed:
                    by_bucket[obj["bucket"]].append(obj["path"])
                for bucket, paths in sorted(by_bucket.items()):
                    await ctx.storage.remove(bucket, paths)
                done = await ctx.api.rpc(
                    "storage_gc_done",
                    {"objects": [{"bucket": o["bucket"], "path": o["path"]} for o in listed]},
                )
            except RpcError as e:
                raise JobError(
                    f"Storage GC stopped: {e.name} failed (HTTP {e.status}).", code="gc_rpc"
                ) from None
            totals["rounds"] += 1
            totals["listed"] += len(listed)
            totals["removed"] += done.get("removed", 0)
            for key in ("rearmed", "failed", "requeued"):
                totals[key] += len(done.get(key) or [])
            if done.get("still_present"):
                # The next listing would return the same objects: stop instead of looping.
                log_event(logging.ERROR, "storage_gc_round", **ctx.job.ids, **totals)
                raise JobError(
                    f"Storage did not remove {len(done['still_present'])} unreferenced objects.",
                    code="gc_still_present",
                )
        log_event(logging.INFO, "storage_gc_finished", **ctx.job.ids, **totals)
        return None

    return storage_gc


# ---------------------------------------------------------------------------------------------
# Account purge (docs/dev-plan/03 "Account deletion"): steps storage, rows, auth; each resumable
# ---------------------------------------------------------------------------------------------

NEXT_STATE = {"storage": "rows", "rows": "auth", "auth": "done"}


async def list_objects(storage: Storage, bucket: str, prefix: str, limit: int = 1000) -> list[str]:
    """Up to `limit` object paths under `prefix` (any depth), from the Storage list API."""
    found: list[str] = []
    folders = [prefix.strip("/")]
    while folders and len(found) < limit:
        folder = folders.pop()
        offset = 0
        while len(found) < limit:
            try:
                response = await storage.client.post(
                    f"{storage.base}/object/list/{quote(bucket)}",
                    json={"prefix": folder + "/", "limit": 1000, "offset": offset},
                    headers=storage.headers,
                )
            except httpx.HTTPError as e:
                raise RpcError("storage_list", None, type(e).__name__, "request failed") from e
            if response.status_code != 200:
                raise Storage._error("storage_list", response)
            page = response.json()
            for entry in page:
                path = f"{folder}/{entry['name']}"
                (found if entry.get("id") else folders).append(path)
            if len(page) < 1000:
                break
            offset += len(page)
    return found[:limit]


async def delete_auth_user(api: WorkerApi, user_id: str) -> None:
    """auth.admin.deleteUser. A user that is already gone counts as deleted (a resumed step)."""
    try:
        response = await api.client.delete(
            f"{api.base_url}/auth/v1/admin/users/{quote(user_id)}", headers=api.headers
        )
    except httpx.HTTPError as e:
        raise RpcError("auth_delete_user", None, type(e).__name__, "request failed") from e
    if response.status_code in (200, 204, 404):
        return
    try:
        body = response.json()
    except ValueError:
        body = {}
    raise RpcError(
        "auth_delete_user", response.status_code, body.get("error_code") or body.get("code"), ""
    )


def make_purge_handler(list_batch: int = 1000) -> Handler:
    async def purge_account(ctx: JobContext) -> None:
        token = {"job_id": ctx.job.job_id, "claim_token": ctx.job.claim_token}
        user_id = ctx.job.user_id or ctx.job.inputs.get("user_id")

        async def update(**fields: Any) -> dict[str, Any]:
            return await ctx.api.rpc("account_deletion_update", {**token, **fields})

        while not ctx.stopping.is_set():
            res = await ctx.api.rpc("account_deletion_next", token)
            if res["status"] != "ok":
                return None  # superseded: job_complete reports it
            deletion = res["deletion"]
            step = deletion["step"]
            if step is None:
                break
            log_event(logging.INFO, "purge_step", **ctx.job.ids, step=step)
            try:
                if step == "storage":
                    if deletion["state"] == "requested":
                        await update(state="storage")
                    removed = 0
                    for bucket in BUCKETS:
                        while paths := await list_objects(ctx.storage, bucket, user_id, list_batch):
                            gone = await ctx.storage.remove(bucket, paths)
                            if not gone:  # the next listing would be the same
                                raise JobError(f"Step storage: {bucket} kept {len(paths)} objects.")
                            removed += len(gone)
                    log_event(logging.INFO, "purge_storage_removed", **ctx.job.ids, objects=removed)
                elif step == "rows":
                    rows = await ctx.api.rpc("purge_account_rows", token)
                    if rows["status"] != "ok":
                        raise JobError(f"purge_account_rows answered {rows['status']}.")
                elif step == "auth":
                    await delete_auth_user(ctx.api, user_id)
                else:
                    raise JobError(f"Unknown purge step {step}.", retryable=False)
            except (RpcError, JobError) as e:
                message = (
                    e.message
                    if isinstance(e, JobError)
                    else f"Step {step}: {e.name} failed (HTTP {e.status})."
                )
                with contextlib.suppress(RpcError):
                    await update(error=message)
                raise JobError(
                    message,
                    retryable=getattr(e, "retryable", True),
                    code=f"purge_{step}",
                ) from None
            moved = await update(state=NEXT_STATE[step], error=None)
            if moved["status"] == "superseded":
                return None
            if moved["status"] != "ok":
                detail = moved.get("detail") or moved["status"]
                with contextlib.suppress(RpcError):
                    await update(error=f"Step {step} did not finish: {detail}")
                raise JobError(f"Step {step} did not finish: {detail}", code=f"purge_{step}")
        log_event(logging.INFO, "purge_finished", **ctx.job.ids)
        return None

    return purge_account


# ---------------------------------------------------------------------------------------------
# verify_assets: every uploaded asset has its bytes; a sample of objects matches its sha256
# ---------------------------------------------------------------------------------------------


@dataclass
class VerifyReport:
    assets: int = 0
    objects: int = 0
    missing: list[dict[str, Any]] = field(default_factory=list)
    size_mismatch: list[dict[str, Any]] = field(default_factory=list)
    sampled: int = 0
    hash_mismatch: list[dict[str, Any]] = field(default_factory=list)
    seconds: float = 0.0

    @property
    def ok(self) -> bool:
        return not (self.missing or self.size_mismatch or self.hash_mismatch)

    def as_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, **self.__dict__, "seconds": round(self.seconds, 1)}


async def uploaded_assets(api: WorkerApi, user_id: str | None = None) -> list[dict[str, Any]]:
    """Every `uploaded` asset row, read with the service role through PostgREST, in id order."""
    rows: list[dict[str, Any]] = []
    last = None
    while True:
        params = {
            "select": "id,user_id,bucket,storage_path,bytes,sha256",
            "state": "eq.uploaded",
            "order": "id.asc",
            "limit": "1000",
        }
        if user_id:
            params["user_id"] = f"eq.{user_id}"
        if last:
            params["id"] = f"gt.{last}"
        try:
            response = await api.client.get(
                f"{api.base_url}/rest/v1/assets", params=params, headers=api.headers
            )
        except httpx.HTTPError as e:
            raise RpcError("assets", None, type(e).__name__, "request failed") from e
        if response.status_code not in (200, 206):
            raise RpcError("assets", response.status_code, None, response.text[:200])
        page = response.json()
        rows.extend(page)
        if len(page) < 1000:
            return rows
        last = page[-1]["id"]


async def probe_object(storage: Storage, bucket: str, path: str) -> tuple[int, int | None]:
    """(HTTP status, size) from a one-byte ranged GET. HEAD, the list API and the S3 listing read
    storage.objects rows only; the GET reads the stored bytes, so a row without its file fails."""
    status, size = 0, None
    for attempt in range(2):
        try:
            response = await storage.client.get(
                storage._url(bucket, path), headers={**storage.headers, "Range": "bytes=0-0"}
            )
        except httpx.HTTPError:
            status = 0
        else:
            status = response.status_code
            if status in (200, 206):
                total = response.headers.get("content-range", "").rpartition("/")[2]
                if total.isdigit():
                    size = int(total)
                elif status == 200:
                    size = len(response.content)
                return status, size
            if status < 500:
                status = Storage._error("probe", response).status or status
                return status, None
        if attempt == 0:
            await asyncio.sleep(0.5)
    return status, None


async def verify_assets(
    api: WorkerApi,
    storage: Storage,
    *,
    sample: int | None = 50,
    user_id: str | None = None,
    concurrency: int = 8,
    rng: random.Random | None = None,
) -> VerifyReport:
    """Checks every uploaded asset's object (ranged GET, size) and the sha256 of `sample` random
    objects (None: all of them)."""
    started = time.monotonic()
    report = VerifyReport()
    rows = await uploaded_assets(api, user_id)
    report.assets = len(rows)
    objects: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        objects[(row["bucket"], row["storage_path"])].append(row)
    report.objects = len(objects)
    gate = asyncio.Semaphore(concurrency)
    present: list[tuple[str, str]] = []

    async def check(key: tuple[str, str]) -> None:
        async with gate:
            status, size = await probe_object(storage, *key)
        assets = objects[key]
        if size is None:
            report.missing.extend(
                {"asset_id": a["id"], "bucket": key[0], "path": key[1], "http_status": status}
                for a in assets
            )
            return
        present.append(key)
        for a in assets:
            if a["bytes"] != size:
                report.size_mismatch.append(
                    {"asset_id": a["id"], "expected_bytes": a["bytes"], "actual_bytes": size}
                )

    await asyncio.gather(*(check(k) for k in objects))
    present.sort()
    count = len(present) if sample is None else min(sample, len(present))
    chosen = (rng or random.Random()).sample(present, count)
    report.sampled = len(chosen)

    async def hash_one(key: tuple[str, str]) -> None:
        async with gate:
            try:
                data = await storage.download(*key)
            except (RpcError, IntegrityError) as e:
                report.missing.extend(
                    {"asset_id": a["id"], "bucket": key[0], "path": key[1], "detail": str(e)[:120]}
                    for a in objects[key]
                )
                return
        digest = hashlib.sha256(data).hexdigest()
        for a in objects[key]:
            if a["sha256"].lower() != digest:
                report.hash_mismatch.append({"asset_id": a["id"], "bucket": key[0], "path": key[1]})

    await asyncio.gather(*(hash_one(k) for k in chosen))
    report.seconds = time.monotonic() - started
    return report


# ---------------------------------------------------------------------------------------------
# Command line (docs/ops/restore-drill.md)
# ---------------------------------------------------------------------------------------------


def _sample(value: str) -> int | None:
    if value == "all":
        return None
    n = int(value)
    if n < 0:
        raise argparse.ArgumentTypeError("sample must be 0 or more, or all")
    return n


def _day(value: str) -> str:
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise argparse.ArgumentTypeError("use YYYY-MM-DD") from None


def _print(obj: Any) -> None:
    print(json.dumps(obj, indent=2, default=str), flush=True)


def _progress(label: str) -> Callable[[dict[str, Any]], None]:
    def show(stats: dict[str, Any]) -> None:
        print(
            f"{label}: {stats.get('transfers', 0)} files, {stats.get('bytes', 0)} bytes,"
            f" {stats.get('errors', 0)} errors",
            file=sys.stderr,
            flush=True,
        )

    return show


async def _verify_cli(env: Mapping[str, str], args: argparse.Namespace) -> int:
    url, key = env.get("SUPABASE_URL", "").strip(), env.get("SERVICE_ROLE_KEY", "").strip()
    if not url or not key:
        raise ConfigError("SUPABASE_URL and SERVICE_ROLE_KEY are required")
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0)) as client:
        report = await verify_assets(
            WorkerApi(url, key, client),
            Storage(url, key, client),
            sample=args.sample,
            user_id=args.user,
            concurrency=args.concurrency,
        )
    _print(report.as_dict())
    return 0 if report.ok else 1


async def _rclone_cli(env: Mapping[str, str], args: argparse.Namespace) -> int:
    settings = MirrorSettings.from_env(env)
    if not settings.configured:
        raise ConfigError(NOT_CONFIGURED + " Set the STORAGE_S3_* and R2_* variables.")
    if args.flags:
        settings = MirrorSettings(
            **{**settings.__dict__, "extra_flags": (*settings.extra_flags, *args.flags)}
        )
    buckets = args.bucket or list(settings.buckets)
    results, started = {}, time.monotonic()
    for bucket in buckets:
        if args.command == "mirror":
            argv = mirror_argv(settings, bucket, args.date, stats="30s")
        else:
            argv = restore_argv(settings, bucket, from_deleted=args.from_deleted)
        if args.dry_run:
            argv.append("--dry-run")
        res = await run_rclone(argv, settings.env(), settings.timeout_seconds, _progress(bucket))
        results[bucket] = {**res.summary(), "last_error": res.last_error}
    _print(
        {
            "command": args.command,
            "buckets": results,
            "seconds": round(time.monotonic() - started, 1),
        }
    )
    return 0 if all(r["exit_code"] == 0 for r in results.values()) else 1


def main(argv: Sequence[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m saver_worker.handlers.maintenance")
    sub = parser.add_subparsers(dest="command", required=True)
    v = sub.add_parser("verify-assets", help="every uploaded asset has its object; sample sha256")
    v.add_argument(
        "--sample", type=_sample, default=50, help="objects to hash, or all (default 50)"
    )
    v.add_argument("--user", help="only this user's assets")
    v.add_argument("--concurrency", type=int, default=8)
    for name, text in (
        ("restore-media", "copy the R2 mirror into the project's Storage"),
        ("mirror", "run the nightly mirror now"),
    ):
        p = sub.add_parser(name, help=text)
        p.add_argument("--bucket", action="append", choices=BUCKETS)
        p.add_argument("--dry-run", action="store_true")
        p.add_argument(
            "--flag", dest="flags", action="append", default=[], help="extra rclone flag"
        )
        if name == "mirror":
            p.add_argument("--date", type=_day, default=datetime.now(UTC).date().isoformat())
        else:
            p.add_argument(
                "--from-deleted", type=_day, help="copy from the deleted bucket of this date"
            )
    args = parser.parse_args(argv)
    env = os.environ if env is None else env
    try:
        if args.command == "verify-assets":
            return asyncio.run(_verify_cli(env, args))
        return asyncio.run(_rclone_cli(env, args))
    except ConfigError as e:
        print(f"config error: {e}", file=sys.stderr)
        return 2
    except FileNotFoundError:
        print(NO_RCLONE, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

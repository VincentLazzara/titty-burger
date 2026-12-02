"""Worker RPCs and the run of one job (docs/dev-plan/03, "Claim and completion").

The worker has no database connection: it calls service-role RPCs through PostgREST. Logs carry ids,
kinds, states and error codes only, never inputs, URLs or claim tokens (WP-0.12).
"""

from __future__ import annotations

import asyncio
import logging
import time
import traceback
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

import httpx

if TYPE_CHECKING:
    from .storage import Storage

log = logging.getLogger("saver_worker")

QUEUES = ("polish", "archive", "transcribe", "maintenance")
QUEUE_KINDS = {
    "polish": ("polish",),
    "archive": ("archive",),
    "transcribe": ("transcribe",),
    "maintenance": ("purge_account", "storage_gc", "mirror"),
}
# Shown to the user through reading_content.error and transcripts.error; details go to the log.
UNEXPECTED_ERROR = "The worker could not finish this job."
NO_HANDLER_ERROR = "This worker cannot run this kind of job yet."


def log_event(level: int, event: str, **fields: Any) -> None:
    log.log(level, event, extra={"fields": fields})


class RpcError(Exception):
    """An RPC or Storage call failed. `transient` is true for network errors and 5xx answers."""

    def __init__(self, name: str, status: int | None, code: str | None, message: str) -> None:
        super().__init__(f"{name}: HTTP {status} {code or ''} {message}".strip())
        self.name, self.status, self.code = name, status, code
        self.transient = status is None or status >= 500 or status == 429


def auth_headers(key: str) -> dict[str, str]:
    """A legacy service_role JWT goes in both headers; an sb_secret_ key only in apikey."""
    headers = {"apikey": key}
    if key.count(".") == 2:
        headers["Authorization"] = f"Bearer {key}"
    return headers


@dataclass(frozen=True)
class Job:
    job_id: str
    claim_token: str
    kind: str
    user_id: str | None
    item_id: str | None
    input_key: str
    params: dict[str, Any]
    attempts: int
    inputs: dict[str, Any]
    queue: str

    @classmethod
    def from_claim(cls, row: dict[str, Any], queue: str) -> Job:
        return cls(
            job_id=row["job_id"],
            claim_token=row["claim_token"],
            kind=row["kind"],
            user_id=row.get("user_id"),
            item_id=row.get("item_id"),
            input_key=row["input_key"],
            params=row.get("params") or {},
            attempts=row["attempts"],
            inputs=row.get("inputs") or {},
            queue=queue,
        )

    @property
    def ids(self) -> dict[str, Any]:
        return {
            "job_id": self.job_id,
            "kind": self.kind,
            "user_id": self.user_id,
            "item_id": self.item_id,
            "attempt": self.attempts,
        }


class WorkerApi:
    """job_claim, job_heartbeat, job_complete, job_fail and queue_depths over PostgREST."""

    def __init__(self, base_url: str, key: str, client: httpx.AsyncClient) -> None:
        self.base_url = base_url.rstrip("/")
        self.headers = auth_headers(key)
        self.client = client

    async def rpc(self, name: str, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            response = await self.client.post(
                f"{self.base_url}/rest/v1/rpc/{name}", json={"p": payload}, headers=self.headers
            )
        except httpx.HTTPError as e:
            raise RpcError(name, None, type(e).__name__, "request failed") from e
        if response.status_code != 200:
            try:
                body = response.json()
            except ValueError:
                body = {}
            raise RpcError(name, response.status_code, body.get("code"), body.get("message", ""))
        return response.json()

    async def claim(self, queue: str, vt_seconds: int, max_jobs: int) -> list[Job]:
        res = await self.rpc(
            "job_claim", {"queue": queue, "vt_seconds": vt_seconds, "max": max_jobs}
        )
        return [Job.from_claim(row, queue) for row in res["jobs"]]

    async def heartbeat(self, job: Job, vt_seconds: int) -> str:
        res = await self.rpc(
            "job_heartbeat",
            {"job_id": job.job_id, "claim_token": job.claim_token, "vt_seconds": vt_seconds},
        )
        return res["status"]

    async def complete(self, job: Job, outputs: list[dict[str, Any]]) -> dict[str, Any]:
        return await self.rpc(
            "job_complete",
            {
                "job_id": job.job_id,
                "claim_token": job.claim_token,
                "input_key": job.input_key,
                "outputs": outputs,
            },
        )

    async def fail(
        self, job: Job, error: str, retryable: bool, outcome: str | None = None
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "job_id": job.job_id,
            "claim_token": job.claim_token,
            "error": error,
            "retryable": retryable,
        }
        if outcome:
            payload["outcome"] = outcome
        return await self.rpc("job_fail", payload)

    async def queue_depths(self) -> dict[str, Any]:
        return await self.rpc("queue_depths", {})


class ConfigError(Exception):
    """A setting is missing or invalid; the worker does not start."""


class JobError(Exception):
    """A handler failure. `message` is shown to the user. `outcome="unsupported"` (archive and
    transcribe) fails at once and marks the item unsupported."""

    def __init__(
        self, message: str, *, retryable: bool = True, outcome: str | None = None, code: str = ""
    ) -> None:
        super().__init__(message)
        self.message, self.retryable, self.outcome, self.code = message, retryable, outcome, code


@dataclass
class JobContext:
    job: Job
    api: WorkerApi
    storage: Storage
    # Set when the server says the job was superseded or cancelled, or the worker shuts down.
    stopping: asyncio.Event = field(default_factory=asyncio.Event)


# A handler returns the job_complete outputs ([{entity, id, fields}]) or None for none.
Handler = Callable[[JobContext], Awaitable[list[dict[str, Any]] | None]]


@dataclass(frozen=True)
class Timing:
    vt_seconds: int = 600
    heartbeat_seconds: float = 60.0
    release_vt_seconds: int = 10  # a job stopped by shutdown is claimable again after this


DEFAULT_TIMING = Timing()


async def _heartbeats(ctx: JobContext, timing: Timing, task: asyncio.Task, verdict: list[str]):
    while True:
        await asyncio.sleep(timing.heartbeat_seconds)
        try:
            status = await ctx.api.heartbeat(ctx.job, timing.vt_seconds)
        except RpcError as e:
            log_event(
                logging.WARNING, "heartbeat_failed", **ctx.job.ids, status=e.status, code=e.code
            )
            continue
        if status != "ok":
            verdict.append(status)
            ctx.stopping.set()
            task.cancel()
            return


async def run_job(
    job: Job,
    handler: Handler | None,
    api: WorkerApi,
    storage: Storage,
    timing: Timing = DEFAULT_TIMING,
) -> str:
    """Runs one claimed job to its end. Returns the outcome: done, queued (retry), failed,
    superseded, cancelled or invalid. On shutdown it releases the job and raises CancelledError."""
    started = time.monotonic()
    log_event(logging.INFO, "job_started", **job.ids)
    if handler is None:
        res = await api.fail(job, NO_HANDLER_ERROR, retryable=True)
        return _finish(job, res["status"], started, code="no_handler")

    ctx = JobContext(job, api, storage)
    task = asyncio.create_task(handler(ctx))
    verdict: list[str] = []
    beats = asyncio.create_task(_heartbeats(ctx, timing, task, verdict))
    try:
        outputs = await task
    except asyncio.CancelledError:
        if verdict:  # the server stopped the job: no job_complete
            return _finish(job, verdict[0], started)
        ctx.stopping.set()
        task.cancel()
        await _release(api, job, timing)
        raise
    except JobError as e:
        res = await api.fail(job, e.message, e.retryable, e.outcome)
        return _finish(job, res["status"], started, code=e.code or "handler_error")
    except Exception as e:
        log_event(
            logging.ERROR,
            "handler_crashed",
            **job.ids,
            error_type=type(e).__name__,
            traceback="".join(traceback.format_tb(e.__traceback__)),
        )
        res = await api.fail(job, UNEXPECTED_ERROR, retryable=True)
        return _finish(job, res["status"], started, code="handler_crashed")
    finally:
        beats.cancel()

    res = await api.complete(job, outputs or [])
    if res["status"] == "invalid":
        # An output was refused and the job is still running: retry it with backoff.
        error = res.get("error") or {}
        log_event(
            logging.ERROR,
            "output_refused",
            **job.ids,
            **{f"output_{k}": v for k, v in error.items()},
        )
        res = await api.fail(job, UNEXPECTED_ERROR, retryable=True)
        return _finish(job, res["status"], started, code="output_refused")
    return _finish(job, res["status"], started)


async def _release(api: WorkerApi, job: Job, timing: Timing) -> None:
    """Shutdown: a short visibility timeout lets another worker reclaim the job soon."""
    try:
        await asyncio.shield(api.heartbeat(job, timing.release_vt_seconds))
        log_event(logging.INFO, "job_released", **job.ids)
    except (RpcError, asyncio.CancelledError):
        log_event(logging.WARNING, "job_release_failed", **job.ids)


def _finish(job: Job, outcome: str, started: float, code: str | None = None) -> str:
    level = logging.WARNING if outcome in ("failed", "invalid") else logging.INFO
    fields: dict[str, Any] = {"outcome": outcome, "seconds": round(time.monotonic() - started, 3)}
    if code:
        fields["code"] = code
    log_event(level, "job_finished", **job.ids, **fields)
    return outcome

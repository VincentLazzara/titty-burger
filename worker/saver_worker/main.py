"""Worker process: configuration, the claim loop, metrics, JSON logs and graceful shutdown.

Environment: SUPABASE_URL, SERVICE_ROLE_KEY (required); QUEUES (comma list, default: every queue
with a registered handler), CONCURRENCY (default 1). Optional: VT_SECONDS, HEARTBEAT_SECONDS,
POLL_SECONDS, POLL_MAX_SECONDS, METRICS_SECONDS, SHUTDOWN_GRACE_SECONDS, LOG_LEVEL. The polish
handler reads POLISH_MODEL, POLISH_THREADS and POLISH_LEAN (handlers/polish.py); the transcribe
handler reads TRANSCRIBE_MODEL, TRANSCRIBE_THREADS and TRANSCRIBE_BACKEND (handlers/transcribe.py).
The mirror handler reads STORAGE_S3_*, R2_* and MIRROR_* (handlers/maintenance.py).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import sys
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx

from .handlers import Registry, default_registry
from .jobs import (
    QUEUE_KINDS,
    QUEUES,
    ConfigError,
    Job,
    RpcError,
    Timing,
    WorkerApi,
    log_event,
    run_job,
)
from .redact import redact_fields, redact_text
from .storage import Storage


def _number(env: Mapping[str, str], name: str, default: float, low: float, high: float) -> float:
    raw = env.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ConfigError(f"{name} must be a number") from None
    if not low <= value <= high:
        raise ConfigError(f"{name} must be between {low:g} and {high:g}")
    return value


@dataclass(frozen=True)
class Config:
    supabase_url: str
    service_role_key: str = field(repr=False)
    queues: tuple[str, ...]
    concurrency: int = 1
    vt_seconds: int = 600
    heartbeat_seconds: float = 60.0
    poll_seconds: float = 2.0
    poll_max_seconds: float = 20.0
    metrics_seconds: float = 60.0
    shutdown_grace_seconds: float = 20.0
    log_level: str = "INFO"

    @property
    def timing(self) -> Timing:
        return Timing(vt_seconds=self.vt_seconds, heartbeat_seconds=self.heartbeat_seconds)

    @classmethod
    def from_env(cls, env: Mapping[str, str], registry: Registry) -> Config:
        url = env.get("SUPABASE_URL", "").strip()
        key = env.get("SERVICE_ROLE_KEY", "").strip()
        if not url.startswith(("http://", "https://")):
            raise ConfigError("SUPABASE_URL must be an http or https URL")
        if not key:
            raise ConfigError("SERVICE_ROLE_KEY is required")
        raw_queues = [q.strip() for q in env.get("QUEUES", "").split(",") if q.strip()]
        queues = tuple(dict.fromkeys(raw_queues)) or tuple(registry.queues())
        for q in queues:
            if q not in QUEUES:
                raise ConfigError(f"QUEUES: unknown queue {q!r} (use {', '.join(QUEUES)})")
            if q not in registry.queues():
                raise ConfigError(f"QUEUES: this worker has no handler for queue {q!r}")
        if not queues:
            raise ConfigError("no handler is registered, so there is no queue to work on")
        vt = int(_number(env, "VT_SECONDS", 600, 10, 43200))
        heartbeat = _number(env, "HEARTBEAT_SECONDS", min(60.0, vt / 3), 0.1, vt / 2)
        poll = _number(env, "POLL_SECONDS", 2, 0.1, 300)
        level = env.get("LOG_LEVEL", "INFO").strip().upper() or "INFO"
        if level not in ("DEBUG", "INFO", "WARNING", "ERROR"):
            raise ConfigError("LOG_LEVEL is DEBUG, INFO, WARNING or ERROR")
        return cls(
            supabase_url=url.rstrip("/"),
            service_role_key=key,
            queues=queues,
            concurrency=int(_number(env, "CONCURRENCY", 1, 1, 64)),
            vt_seconds=vt,
            heartbeat_seconds=heartbeat,
            poll_seconds=poll,
            poll_max_seconds=_number(env, "POLL_MAX_SECONDS", max(20, poll), poll, 3600),
            metrics_seconds=_number(env, "METRICS_SECONDS", 60, 1, 3600),
            shutdown_grace_seconds=_number(env, "SHUTDOWN_GRACE_SECONDS", 20, 0, 3600),
            log_level=level,
        )


class JsonFormatter(logging.Formatter):
    """One JSON object per line: ts, level, event and the event's fields, redacted (redact.py)."""

    def format(self, record: logging.LogRecord) -> str:
        out: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "event": redact_text(record.getMessage()),
        }
        out.update(redact_fields(getattr(record, "fields", {})))
        if record.exc_info and record.exc_info[0]:
            # The type only: exception messages can carry URLs.
            out["error_type"] = record.exc_info[0].__name__
        return json.dumps(out, default=str, separators=(",", ":"))


def setup_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level)
    # httpx logs every request URL at INFO.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)


class Worker:
    def __init__(self, config: Config, registry: Registry, api: WorkerApi, storage: Storage):
        self.config, self.registry, self.api, self.storage = config, registry, api, storage
        self.running: set[asyncio.Task] = set()
        self.counts: Counter[str] = Counter()  # outcomes since the last metrics line
        self._stop = asyncio.Event()
        self._force = asyncio.Event()

    def request_stop(self) -> None:
        """First call: finish running jobs (up to the grace period). Second call: stop now."""
        if self._stop.is_set():
            self._force.set()
        else:
            log_event(logging.INFO, "worker_stopping", running=len(self.running))
            self._stop.set()

    async def run(self) -> None:
        metrics = asyncio.create_task(self._metrics_loop())
        try:
            await self._claim_loop()
        finally:
            await self._drain()
            metrics.cancel()
            await self.log_metrics()

    async def _claim_loop(self) -> None:
        delay, turn = self.config.poll_seconds, 0
        queues = list(self.config.queues)
        while not self._stop.is_set():
            if len(self.running) >= self.config.concurrency:
                await self._wait(set(self.running), None)
                continue
            claimed = 0
            for queue in queues[turn:] + queues[:turn]:
                free = self.config.concurrency - len(self.running)
                if free <= 0 or self._stop.is_set():
                    break
                try:
                    jobs = await self.api.claim(queue, self.config.vt_seconds, free)
                except RpcError as e:
                    self.counts["claim_errors"] += 1
                    log_event(
                        logging.WARNING, "claim_failed", queue=queue, status=e.status, code=e.code
                    )
                    continue
                for job in jobs:
                    self._spawn(job)
                claimed += len(jobs)
            turn = (turn + 1) % len(queues)
            if claimed:
                delay = self.config.poll_seconds
            else:
                await self._wait(set(), delay)
                delay = min(delay * 2, self.config.poll_max_seconds)

    async def _wait(self, tasks: set[asyncio.Task], timeout: float | None) -> None:
        """Until one task ends, stop is requested, or the timeout passes."""
        stop = asyncio.create_task(self._stop.wait())
        try:
            await asyncio.wait(tasks | {stop}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        finally:
            stop.cancel()

    def _spawn(self, job: Job) -> None:
        task = asyncio.create_task(self._run(job))
        self.running.add(task)
        task.add_done_callback(self.running.discard)

    async def _run(self, job: Job) -> None:
        try:
            outcome = await run_job(
                job, self.registry.get(job.kind), self.api, self.storage, self.config.timing
            )
            self.counts[outcome] += 1
        except asyncio.CancelledError:
            self.counts["released"] += 1
            raise
        except RpcError as e:
            # The job stays running; another claim takes it after the visibility timeout.
            self.counts["errors"] += 1
            log_event(
                logging.ERROR, "job_rpc_failed", **job.ids, rpc=e.name, status=e.status, code=e.code
            )

    async def _drain(self) -> None:
        """Lets running jobs finish for the grace period, then cancels (releases) the rest."""
        if not self.running:
            return
        log_event(logging.INFO, "worker_draining", running=len(self.running))
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.config.shutdown_grace_seconds
        force = asyncio.create_task(self._force.wait())
        while self.running and not self._force.is_set() and loop.time() < deadline:
            await asyncio.wait(
                set(self.running) | {force},
                timeout=deadline - loop.time(),
                return_when=asyncio.FIRST_COMPLETED,
            )
        force.cancel()
        pending = set(self.running)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)

    async def _metrics_loop(self) -> None:
        while True:
            await asyncio.sleep(self.config.metrics_seconds)
            await self.log_metrics()

    async def log_metrics(self) -> None:
        """The metrics line: queue depths, job counts by state, and this worker's outcomes."""
        fields: dict[str, Any] = {}
        try:
            depths = await self.api.queue_depths()
            fields["queues"] = {
                q["queue"]: {"length": q["queue_length"], "oldest_age_sec": q["oldest_msg_age_sec"]}
                for q in depths["queues"]
            }
            fields["jobs"] = depths["jobs"]
        except RpcError as e:
            fields["queues_error"] = {"status": e.status, "code": e.code}
        counts, self.counts = self.counts, Counter()
        fields["worker"] = {
            "running": len(self.running),
            "done": counts["done"],
            "failed": counts["failed"],
            "retried": counts["queued"],
            "superseded": counts["superseded"],
            "cancelled": counts["cancelled"],
            "released": counts["released"],
            "errors": counts["errors"] + counts["invalid"],
            "claim_errors": counts["claim_errors"],
        }
        log_event(logging.INFO, "metrics", **fields)


def client_timeout() -> httpx.Timeout:
    return httpx.Timeout(60.0, connect=10.0)


async def serve(config: Config, registry: Registry) -> None:
    async with httpx.AsyncClient(timeout=client_timeout()) as client:
        worker = Worker(
            config,
            registry,
            WorkerApi(config.supabase_url, config.service_role_key, client),
            Storage(config.supabase_url, config.service_role_key, client),
        )
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, worker.request_stop)
        unhandled = [k for q in config.queues for k in QUEUE_KINDS[q] if registry.get(k) is None]
        log_event(
            logging.INFO,
            "worker_started",
            queues=list(config.queues),
            kinds=registry.kinds(),
            kinds_without_handler=unhandled,
            concurrency=config.concurrency,
            vt_seconds=config.vt_seconds,
        )
        await worker.run()
        log_event(logging.INFO, "worker_stopped")


def main(env: Mapping[str, str] | None = None, registry: Registry | None = None) -> int:
    env = os.environ if env is None else env
    try:
        registry = registry or default_registry(env)
        config = Config.from_env(env, registry)
    except ConfigError as e:
        setup_logging()
        log_event(logging.ERROR, "config_error", detail=str(e))
        return 2
    setup_logging(config.log_level)
    asyncio.run(serve(config, registry))
    return 0

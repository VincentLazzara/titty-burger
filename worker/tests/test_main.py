"""Worker process without the stack: configuration, logs, metrics, concurrency and shutdown."""

import asyncio
import json
import logging

import pytest
from saver_worker.handlers import Registry
from saver_worker.jobs import (
    NO_HANDLER_ERROR,
    UNEXPECTED_ERROR,
    Job,
    JobError,
    Timing,
    run_job,
)
from saver_worker.main import Config, ConfigError, JsonFormatter, Worker, main

ENV = {"SUPABASE_URL": "http://127.0.0.1:54321/", "SERVICE_ROLE_KEY": "secret-key"}


async def noop(ctx):
    return []


def registry(*kinds: str, handler=noop) -> Registry:
    r = Registry()
    for kind in kinds:
        r.register(kind, handler)
    return r


def make_job(n: int = 1, kind: str = "polish", queue: str = "polish") -> Job:
    return Job(
        job_id=f"job-{n}",
        claim_token=f"token-{n}",
        kind=kind,
        user_id="user-1",
        item_id=f"item-{n}",
        input_key="asset:x",
        params={},
        attempts=1,
        inputs={},
        queue=queue,
    )


class FakeApi:
    def __init__(self, jobs=(), complete_status="done"):
        self.queue = list(jobs)
        self.calls: list[tuple] = []
        self.complete_status = complete_status

    async def claim(self, queue, vt_seconds, max_jobs):
        taken = [j for j in self.queue if j.queue == queue][:max_jobs]
        for j in taken:
            self.queue.remove(j)
        return taken

    async def heartbeat(self, job, vt_seconds):
        self.calls.append(("heartbeat", job.job_id, vt_seconds))
        return "ok"

    async def complete(self, job, outputs):
        self.calls.append(("complete", job.job_id, outputs))
        if self.complete_status == "invalid":
            return {"status": "invalid", "error": {"status": "invalid", "index": 0}}
        return {"status": self.complete_status}

    async def fail(self, job, error, retryable, outcome=None):
        self.calls.append(("fail", job.job_id, error, retryable, outcome))
        return {"status": "queued" if retryable else "failed"}

    async def queue_depths(self):
        return {
            "queues": [
                {"queue": "polish", "queue_length": 2, "oldest_msg_age_sec": 7, "total_messages": 9}
            ],
            "jobs": {"polish": {"queued": 2}},
        }


def config(**kw) -> Config:
    base = dict(
        supabase_url="http://stack.test",
        service_role_key="k",
        queues=("polish",),
        poll_seconds=0.01,
        poll_max_seconds=0.05,
        heartbeat_seconds=60,
        shutdown_grace_seconds=1,
    )
    return Config(**{**base, **kw})


def events(capsys) -> list[dict]:
    return [json.loads(line) for line in capsys.readouterr().out.splitlines() if line]


# Configuration


def test_config_from_env_defaults_to_the_queues_with_handlers():
    c = Config.from_env(ENV, registry("transcribe", "storage_gc"))
    assert c.supabase_url == "http://127.0.0.1:54321"
    assert c.queues == ("transcribe", "maintenance")
    assert (c.concurrency, c.vt_seconds, c.heartbeat_seconds) == (1, 600, 60)
    assert "secret-key" not in repr(c)


def test_config_from_env_reads_queues_and_concurrency():
    env = {**ENV, "QUEUES": "archive, polish,archive", "CONCURRENCY": "4", "VT_SECONDS": "30"}
    c = Config.from_env(env, registry("polish", "archive"))
    assert (c.queues, c.concurrency, c.vt_seconds, c.heartbeat_seconds) == (
        ("archive", "polish"),
        4,
        30,
        10,
    )


@pytest.mark.parametrize(
    ("env", "message"),
    [
        ({"SERVICE_ROLE_KEY": "k"}, "SUPABASE_URL"),
        ({"SUPABASE_URL": "http://x"}, "SERVICE_ROLE_KEY"),
        ({**ENV, "QUEUES": "videos"}, "unknown queue"),
        ({**ENV, "QUEUES": "archive"}, "no handler for queue 'archive'"),
        ({**ENV, "CONCURRENCY": "0"}, "CONCURRENCY"),
        ({**ENV, "VT_SECONDS": "5"}, "VT_SECONDS"),
        ({**ENV, "LOG_LEVEL": "loud"}, "LOG_LEVEL"),
    ],
)
def test_config_errors(env, message):
    with pytest.raises(ConfigError, match=message):
        Config.from_env(env, registry("polish"))


def test_no_handler_means_no_queue():
    with pytest.raises(ConfigError, match="no handler is registered"):
        Config.from_env(ENV, Registry())


@pytest.fixture
def restore_logging():
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    yield
    root.handlers[:] = handlers
    root.setLevel(level)


def test_main_exits_2_on_a_config_error(capsys, restore_logging):
    assert main(env={}, registry=registry("polish")) == 2
    [line] = events(capsys)
    assert (line["level"], line["event"]) == ("error", "config_error")


def test_registry_rejects_unknown_and_duplicate_kinds():
    r = registry("polish")
    with pytest.raises(ValueError):
        r.register("resize", noop)
    with pytest.raises(ValueError):
        r.register("polish", noop)
    assert r.queues() == ["polish"]


def test_json_log_line():
    record = logging.LogRecord("saver_worker", logging.INFO, __file__, 1, "job_finished", (), None)
    record.fields = {"job_id": "j1", "outcome": "done"}
    line = json.loads(JsonFormatter().format(record))
    assert line["event"] == "job_finished" and line["level"] == "info"
    assert (line["job_id"], line["outcome"]) == ("j1", "done")
    assert line["ts"].endswith("+00:00")


# One job


@pytest.mark.anyio
async def test_a_crash_fails_the_job_as_retryable_without_details():
    async def crash(ctx):
        raise RuntimeError("https://secret.example.com/token=abc")

    api = FakeApi()
    assert await run_job(make_job(), crash, api, None) == "queued"
    assert api.calls == [("fail", "job-1", UNEXPECTED_ERROR, True, None)]


@pytest.mark.anyio
async def test_handler_errors_pass_their_message_and_outcome():
    async def unsupported(ctx):
        raise JobError("This video is private.", retryable=False, outcome="unsupported")

    api = FakeApi()
    assert await run_job(make_job(), unsupported, api, None) == "failed"
    assert api.calls == [("fail", "job-1", "This video is private.", False, "unsupported")]


@pytest.mark.anyio
async def test_a_refused_output_is_retried():
    api = FakeApi(complete_status="invalid")
    assert await run_job(make_job(), noop, api, None) == "queued"
    assert [c[0] for c in api.calls] == ["complete", "fail"]


@pytest.mark.anyio
async def test_a_kind_without_handler_is_failed_as_retryable():
    api = FakeApi()
    assert await run_job(make_job(kind="mirror", queue="maintenance"), None, api, None) == "queued"
    assert api.calls == [("fail", "job-1", NO_HANDLER_ERROR, True, None)]


@pytest.mark.anyio
async def test_heartbeats_while_the_handler_runs():
    async def slow(ctx):
        await asyncio.sleep(0.35)
        return []

    api = FakeApi()
    await run_job(make_job(), slow, api, None, Timing(vt_seconds=30, heartbeat_seconds=0.1))
    beats = [c for c in api.calls if c[0] == "heartbeat"]
    assert len(beats) >= 2 and all(c[2] == 30 for c in beats)


# The loop


@pytest.mark.anyio
async def test_concurrency_limits_running_jobs():
    running, peak = 0, 0

    async def handler(ctx):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.05)
        running -= 1
        return []

    api = FakeApi([make_job(n) for n in range(5)])
    worker = Worker(config(concurrency=2), registry("polish", handler=handler), api, None)
    task = asyncio.create_task(worker.run())
    while api.queue or worker.running:
        await asyncio.sleep(0.01)
    worker.request_stop()
    await task
    assert peak == 2
    assert sorted(c[1] for c in api.calls if c[0] == "complete") == [f"job-{n}" for n in range(5)]


@pytest.mark.anyio
async def test_graceful_shutdown_finishes_the_running_job():
    started, release = asyncio.Event(), asyncio.Event()

    async def handler(ctx):
        started.set()
        await release.wait()
        return []

    api = FakeApi([make_job()])
    worker = Worker(config(), registry("polish", handler=handler), api, None)
    task = asyncio.create_task(worker.run())
    await started.wait()
    worker.request_stop()
    await asyncio.sleep(0.1)
    assert not task.done()  # waits for the job
    release.set()
    await asyncio.wait_for(task, 2)
    assert ("complete", "job-1", []) in api.calls


@pytest.mark.anyio
async def test_shutdown_after_the_grace_period_releases_the_job():
    started = asyncio.Event()

    async def handler(ctx):
        started.set()
        await asyncio.Event().wait()

    api = FakeApi([make_job()])
    worker = Worker(
        config(shutdown_grace_seconds=0.1), registry("polish", handler=handler), api, None
    )
    task = asyncio.create_task(worker.run())
    await started.wait()
    worker.request_stop()
    await asyncio.wait_for(task, 2)
    # A short visibility timeout instead of job_fail: the job stays as it was, claimable soon.
    assert api.calls == [("heartbeat", "job-1", 10)]


@pytest.mark.anyio
async def test_a_second_stop_request_stops_at_once():
    started = asyncio.Event()

    async def handler(ctx):
        started.set()
        await asyncio.Event().wait()

    api = FakeApi([make_job()])
    worker = Worker(
        config(shutdown_grace_seconds=60), registry("polish", handler=handler), api, None
    )
    task = asyncio.create_task(worker.run())
    await started.wait()
    worker.request_stop()
    worker.request_stop()
    await asyncio.wait_for(task, 2)


@pytest.mark.anyio
async def test_metrics_line(caplog):
    caplog.set_level(logging.INFO, logger="saver_worker")
    api = FakeApi([make_job(1), make_job(2)])
    worker = Worker(config(), registry("polish"), api, None)
    task = asyncio.create_task(worker.run())
    while api.queue or worker.running:
        await asyncio.sleep(0.01)
    await worker.log_metrics()
    worker.request_stop()
    await task
    metrics = [r.fields for r in caplog.records if r.getMessage() == "metrics"]
    first = metrics[0]
    assert first["queues"] == {"polish": {"length": 2, "oldest_age_sec": 7}}
    assert first["jobs"] == {"polish": {"queued": 2}}
    assert first["worker"]["done"] == 2 and first["worker"]["failed"] == 0
    assert metrics[-1]["worker"]["done"] == 0  # counts are per line

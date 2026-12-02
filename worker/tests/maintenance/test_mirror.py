"""pytest:worker/maintenance (mirror): the rclone commands, the settings and the handler's outcomes.
No stack and no rclone needed: a fake runner, and a Python script in place of rclone."""

import asyncio
import json
import sys
import time

import pytest
from saver_worker.handlers.maintenance import (
    NO_RCLONE,
    NOT_CONFIGURED,
    MirrorSettings,
    RcloneResult,
    RcloneTimeout,
    job_day,
    make_mirror_handler,
    mirror_argv,
    restore_argv,
    run_rclone,
)
from saver_worker.jobs import ConfigError, Job, JobContext, JobError

pytestmark = pytest.mark.anyio

PRODUCTION = {
    "SUPABASE_URL": "https://abcd.supabase.co",
    "SERVICE_ROLE_KEY": "service-role-secret",
    "STORAGE_S3_ACCESS_KEY_ID": "storage-key-id",
    "STORAGE_S3_SECRET_ACCESS_KEY": "storage-secret",
    "STORAGE_S3_REGION": "us-east-1",
    "R2_ACCESS_KEY_ID": "r2-key-id",
    "R2_SECRET_ACCESS_KEY": "r2-secret",
    "CLOUDFLARE_ACCOUNT_ID": "acct123",
}
FLAGS = [
    "--size-only",
    "--fast-list",
    "--use-json-log",
    "--log-level",
    "NOTICE",
    "--stats-log-level",
    "NOTICE",
]


def mirror_job(input_key: str = "mirror:2026-10-06") -> Job:
    return Job("job-1", "token", "mirror", None, None, input_key, {}, 1, {}, "maintenance")


def ctx(job: Job | None = None) -> JobContext:
    return JobContext(job or mirror_job(), api=None, storage=None)  # type: ignore[arg-type]


def test_mirror_command_per_bucket():
    s = MirrorSettings.from_env(PRODUCTION)
    assert mirror_argv(s, "originals", "2026-10-06") == [
        "rclone",
        "sync",
        "storage:originals",
        "r2:saver-mirror/originals",
        "--backup-dir",
        "r2:saver-mirror-deleted/2026-10-06/originals",
        *FLAGS,
        "--stats",
        "10m",
    ]
    assert mirror_argv(s, "derived", "2026-10-06")[2:6] == [
        "storage:derived",
        "r2:saver-mirror/derived",
        "--backup-dir",
        "r2:saver-mirror-deleted/2026-10-06/derived",
    ]


def test_restore_command_copies_without_checking_the_destination():
    s = MirrorSettings.from_env(PRODUCTION)
    argv = restore_argv(s, "originals")
    assert argv[:5] == [
        "rclone",
        "copy",
        "r2:saver-mirror/originals",
        "storage:originals",
        "--no-check-dest",
    ]
    assert "sync" not in argv and "--backup-dir" not in argv
    deleted = restore_argv(s, "derived", from_deleted="2026-10-01")
    assert deleted[2:4] == ["r2:saver-mirror-deleted/2026-10-01/derived", "storage:derived"]


def test_remotes_come_from_the_environment_and_secrets_stay_out_of_argv():
    s = MirrorSettings.from_env(PRODUCTION)
    env = s.env()
    assert env["RCLONE_CONFIG"] == "/dev/null"
    assert env["RCLONE_CONFIG_STORAGE_ENDPOINT"] == "https://abcd.supabase.co/storage/v1/s3"
    assert env["RCLONE_CONFIG_STORAGE_PROVIDER"] == "Other"
    assert env["RCLONE_CONFIG_STORAGE_REGION"] == "us-east-1"
    assert env["RCLONE_CONFIG_STORAGE_FORCE_PATH_STYLE"] == "true"
    assert env["RCLONE_CONFIG_R2_ENDPOINT"] == "https://acct123.r2.cloudflarestorage.com"
    assert env["RCLONE_CONFIG_R2_PROVIDER"] == "Cloudflare"
    assert env["RCLONE_CONFIG_R2_REGION"] == "auto"
    assert env["RCLONE_CONFIG_R2_NO_CHECK_BUCKET"] == "true"
    assert env["RCLONE_CONFIG_R2_SECRET_ACCESS_KEY"] == "r2-secret"
    assert "service-role-secret" not in json.dumps(env)
    argv = " ".join(mirror_argv(s, "originals", "2026-10-06") + restore_argv(s, "derived"))
    for secret in ("storage-secret", "r2-secret", "storage-key-id", "r2-key-id"):
        assert secret not in argv
    assert "secret" not in repr(s)


def test_settings_validation():
    assert not MirrorSettings.from_env({}).configured
    with pytest.raises(ConfigError, match="R2_SECRET_ACCESS_KEY"):
        MirrorSettings.from_env(
            {k: v for k, v in PRODUCTION.items() if k != "R2_SECRET_ACCESS_KEY"}
        )
    with pytest.raises(ConfigError, match="R2_ENDPOINT or CLOUDFLARE_ACCOUNT_ID"):
        MirrorSettings.from_env(
            {k: v for k, v in PRODUCTION.items() if k != "CLOUDFLARE_ACCOUNT_ID"}
        )
    with pytest.raises(ConfigError, match="must differ"):
        MirrorSettings.from_env({**PRODUCTION, "MIRROR_DELETED_BUCKET": "saver-mirror"})
    custom = MirrorSettings.from_env(
        {
            **PRODUCTION,
            "R2_ENDPOINT": "http://127.0.0.1:9000",
            "STORAGE_S3_ENDPOINT": "https://abcd.storage.supabase.co/storage/v1/s3",
            "MIRROR_RCLONE_FLAGS": "--bwlimit 4M --transfers 2",
        }
    )
    assert custom.env()["RCLONE_CONFIG_R2_ENDPOINT"] == "http://127.0.0.1:9000"
    assert custom.storage and custom.storage.endpoint.startswith("https://abcd.storage.")
    assert mirror_argv(custom, "originals", "2026-10-06")[-4:] == [
        "--bwlimit",
        "4M",
        "--transfers",
        "2",
    ]


def test_the_backup_day_is_the_job_day():
    assert job_day("mirror:2026-10-06") == "2026-10-06"
    assert len(job_day("something-else")) == 10


class FakeRunner:
    def __init__(self, codes: dict[str, int] | None = None, error: BaseException | None = None):
        self.codes, self.error, self.calls = codes or {}, error, []

    async def __call__(self, argv, env, timeout):
        self.calls.append((argv, env, timeout))
        if self.error:
            raise self.error
        bucket = argv[2].split(":")[1]
        return RcloneResult(self.codes.get(bucket, 0), 0.1, {"transfers": 3, "bytes": 30})


async def test_handler_syncs_each_bucket_with_the_job_day():
    s = MirrorSettings.from_env(PRODUCTION)
    runner = FakeRunner()
    assert await make_mirror_handler(s, runner)(ctx(mirror_job("mirror:2031-02-03"))) is None
    assert [c[0][2] for c in runner.calls] == ["storage:originals", "storage:derived"]
    assert all("r2:saver-mirror-deleted/2031-02-03/" in c[0][5] for c in runner.calls)
    assert all(c[2] == s.timeout_seconds for c in runner.calls)


@pytest.mark.parametrize(
    ("codes", "retryable"),
    [
        ({"originals": 5}, True),
        ({"derived": 1}, True),
        ({"originals": 7}, False),
        ({"derived": 3}, False),
    ],
)
async def test_handler_failures(codes, retryable):
    runner = FakeRunner(codes)
    with pytest.raises(JobError) as e:
        await make_mirror_handler(MirrorSettings.from_env(PRODUCTION), runner)(ctx())
    assert e.value.retryable is retryable
    assert len(runner.calls) == 2  # the other bucket is still mirrored
    assert next(iter(codes)) in e.value.message


async def test_unconfigured_missing_rclone_and_timeout():
    with pytest.raises(JobError) as e:
        await make_mirror_handler(MirrorSettings(), FakeRunner())(ctx())
    assert (e.value.message, e.value.retryable) == (NOT_CONFIGURED, False)
    s = MirrorSettings.from_env(PRODUCTION)
    with pytest.raises(JobError) as e:
        await make_mirror_handler(s, FakeRunner(error=FileNotFoundError()))(ctx())
    assert (e.value.message, e.value.retryable) == (NO_RCLONE, False)
    with pytest.raises(JobError) as e:
        await make_mirror_handler(s, FakeRunner(error=RcloneTimeout()))(ctx())
    assert e.value.retryable and "12 hours" in e.value.message


FAKE_RCLONE = r"""
import json, sys, time
log = lambda **e: print(json.dumps(e), file=sys.stderr, flush=True)
log(level="notice", msg="starting")
log(level="error", msg="copy failed: originals/u1/" + "a" * 64 + " https://x.example/y")
log(level="notice", msg="stats", stats={"transfers": 4, "bytes": 40, "renames": 1, "errors": 1})
print("not json", file=sys.stderr, flush=True)
if sys.argv[1] == "sleep":
    time.sleep(60)
sys.exit(int(sys.argv[1]))
"""


async def test_run_rclone_reads_the_json_log(tmp_path):
    script = tmp_path / "rclone.py"
    script.write_text(FAKE_RCLONE)
    seen = []
    res = await run_rclone([sys.executable, str(script), "6"], {}, 30, seen.append)
    assert res.exit_code == 6
    assert res.stats["transfers"] == 4 and seen == [res.stats]
    assert res.error_lines == 1
    assert "a" * 64 not in res.last_error and "x.example" not in res.last_error
    assert res.summary()["moved_to_backup"] == 1


async def test_run_rclone_kills_the_process_on_timeout_and_cancel(tmp_path):
    script = tmp_path / "rclone.py"
    script.write_text(FAKE_RCLONE)
    started = time.monotonic()
    with pytest.raises(RcloneTimeout):
        await run_rclone([sys.executable, str(script), "sleep"], {}, 1)
    task = asyncio.create_task(run_rclone([sys.executable, str(script), "sleep"], {}, 30))
    await asyncio.sleep(0.5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert time.monotonic() - started < 10

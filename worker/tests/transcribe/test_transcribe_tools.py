"""pytest:worker/transcribe: the yt-dlp, ffmpeg and process boundaries."""

import asyncio
import json
import os
import shutil
import sys
import time
import wave

import numpy as np
import pytest
from saver_worker.handlers import transcribe as tr
from saver_worker.handlers.captions import Track
from saver_worker.jobs import JobError

pytestmark = pytest.mark.anyio

URL = "https://video.example.com/watch?v=abc"


class ScriptedRunner:
    """Answers each run with the next scripted result and records the command lines."""

    def __init__(self, *results, writes: dict[str, bytes] | None = None):
        self.results, self.writes = list(results), writes or {}
        self.calls: list[tuple[list[str], str, float]] = []

    async def run(self, argv, *, cwd, timeout):
        self.calls.append((list(argv), str(cwd), timeout))
        for name, data in self.writes.items():
            (cwd / name).write_bytes(data)
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


def ok(stdout: bytes = b"") -> tr.RunResult:
    return tr.RunResult(0, stdout, "")


def failed(stderr: str) -> tr.RunResult:
    return tr.RunResult(1, b"", stderr)


async def test_probe_reads_the_info_without_a_download(tmp_path):
    runner = ScriptedRunner(ok(json.dumps({"id": "x", "duration": 5}).encode()))
    info = await tr.YtDlp(runner).probe(URL, tmp_path)
    assert info == {"id": "x", "duration": 5}
    [(argv, cwd, timeout)] = runner.calls
    assert argv[1:3] == ["-m", "yt_dlp"]
    assert {"--skip-download", "--dump-single-json", "--ignore-config", "--no-playlist"} <= set(
        argv
    )
    assert argv[-2:] == ["--", URL]  # the URL cannot be read as an option
    assert (cwd, timeout) == (str(tmp_path), tr.Limits().probe)


@pytest.mark.parametrize("stdout", [b"", b"not json", b"[1, 2]"])
async def test_probe_output_that_is_not_an_info_object_is_retried(tmp_path, stdout):
    with pytest.raises(JobError) as e:
        await tr.YtDlp(ScriptedRunner(ok(stdout))).probe(URL, tmp_path)
    assert e.value.retryable and e.value.outcome is None


async def test_captions_command_follows_the_work_package(tmp_path):
    runner = ScriptedRunner(ok(), writes={"captions.en.vtt": b"WEBVTT"})
    path = await tr.YtDlp(runner).fetch_captions(URL, Track("en", manual=True), tmp_path)
    assert path == tmp_path / "captions.en.vtt"
    [(argv, _, _)] = runner.calls

    def after(flag: str) -> str:
        return argv[argv.index(flag) + 1]

    assert {"--skip-download", "--write-subs", "--write-auto-subs"} <= set(argv)
    assert after("--sub-format") == "vtt/best"
    assert after("--sub-langs") == "en"  # the chosen track only, not the `en.*` glob


async def test_one_track_is_requested_by_its_exact_name(tmp_path):
    runner = ScriptedRunner(ok())
    assert await tr.YtDlp(runner).fetch_captions(URL, Track("en-orig", False), tmp_path) is None
    [(argv, _, _)] = runner.calls
    assert argv[argv.index("--sub-langs") + 1] == r"en\-orig"


async def test_audio_download_picks_the_media_file(tmp_path):
    runner = ScriptedRunner(
        ok(), writes={"audio.webm": b"x" * 100, "audio.webm.part": b"y" * 500, "audio.ytdl": b"z"}
    )
    path = await tr.YtDlp(runner).fetch_audio(URL, tmp_path)
    assert path.name == "audio.webm"
    [(argv, _, timeout)] = runner.calls
    assert argv[argv.index("-f") + 1].startswith("bestaudio")
    assert "--max-filesize" in argv and "--skip-download" not in argv
    assert timeout == tr.Limits().audio


async def test_audio_download_without_a_file_is_retried(tmp_path):
    with pytest.raises(JobError) as e:
        await tr.YtDlp(ScriptedRunner(ok())).fetch_audio(URL, tmp_path)
    assert e.value.retryable


async def test_a_tool_that_runs_too_long_is_retried_later(tmp_path):
    with pytest.raises(JobError) as e:
        await tr.YtDlp(ScriptedRunner(tr.ToolTimeout("yt-dlp"))).probe(URL, tmp_path)
    assert (e.value.code, e.value.retryable) == ("too_slow", True)


# What yt-dlp prints, and what the user is told. Lower and upper case are both seen.
STDERR_CASES = [
    ("ERROR: [youtube] abc: Private video. Sign in if you've been granted access", "private", "u"),
    (
        "ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate",
        "age_restricted",
        "u",
    ),
    (
        "ERROR: [youtube] abc: This video is available to this channel's members on level: Fans",
        "members_only",
        "u",
    ),
    (
        "ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser",
        "bot_check",
        "r",
    ),
    ("ERROR: [site] abc: Login required. Use --cookies for the authentication", "sign_in", "u"),
    ("ERROR: [youtube] abc: This live event will begin in 2 hours.", "live", "u"),
    ("ERROR: [site] abc: This video is DRM protected", "drm", "u"),
    (
        "ERROR: [youtube] abc: The uploader has not made this video available in your country",
        "geo_blocked",
        "u",
    ),
    ("ERROR: Unsupported URL: https://example.com/page", "not_a_video", "u"),
    (
        "ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader",
        "unavailable",
        "u",
    ),
    ("ERROR: Unable to download webpage: HTTP Error 404: Not Found", "unavailable", "u"),
    (
        "ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests",
        "rate_limited",
        "r",
    ),
    (
        "ERROR: [site] abc: Unable to download webpage: The read operation timed out",
        "too_slow",
        "r",
    ),
    (
        "ERROR: [site] abc: Unable to download webpage: <urlopen error [Errno 8] nodename>",
        "unreachable",
        "r",
    ),
    (
        "ERROR: unable to download video data: HTTP Error 503: Service Unavailable",
        "unreachable",
        "r",
    ),
    ("ERROR: something nobody has seen before", "unreadable", "r"),
    ("", "unreadable", "r"),
]


@pytest.mark.parametrize(("stderr", "code", "kind"), STDERR_CASES)
async def test_yt_dlp_errors_become_a_reason(tmp_path, stderr, code, kind):
    with pytest.raises(JobError) as e:
        await tr.YtDlp(ScriptedRunner(failed(stderr))).probe(URL, tmp_path)
    err = e.value
    assert err.code == code
    if kind == "u":
        assert (err.outcome, err.retryable) == ("unsupported", False)
    else:
        assert (err.outcome, err.retryable) == (None, True)
    # The message is fixed text: it never repeats yt-dlp output, which holds URLs.
    assert "http" not in err.message.lower() and "abc" not in err.message


def test_every_reason_is_plain_text():
    reasons = [r for r in vars(tr).values() if isinstance(r, tr.Reason)]
    assert len(reasons) >= 20
    for r in reasons:
        assert r.message.endswith(".") and len(r.message) < 100, r.code
        assert r.kind in ("unsupported", "retry", "fail")


@pytest.mark.parametrize(
    ("info", "code"),
    [
        ({"is_live": True}, "live"),
        ({"live_status": "is_upcoming"}, "live"),
        ({"live_status": "post_live"}, "live"),
        ({"availability": "private"}, "private"),
        ({"availability": "subscriber_only"}, "members_only"),
        ({"availability": "premium_only"}, "members_only"),
        ({"availability": "needs_auth"}, "sign_in"),
        ({"age_limit": 18}, "age_restricted"),
        ({"_type": "playlist", "entries": []}, "not_a_video"),
    ],
)
def test_info_that_the_server_cannot_use(info, code):
    with pytest.raises(JobError) as e:
        tr.check_info(info)
    assert (e.value.code, e.value.outcome, e.value.retryable) == (code, "unsupported", False)


def test_ordinary_info_passes():
    tr.check_info({"live_status": "not_live", "availability": "public", "age_limit": 0})
    tr.check_info({})


async def test_decode_command_and_samples(tmp_path):
    pcm = np.linspace(-32768, 32767, 1000).astype("<i2")
    runner = ScriptedRunner(ok(pcm.tobytes() + b"\x01"))  # a partial last sample is dropped
    audio = await tr.decode_audio(runner, tmp_path / "a.webm", 60)
    assert audio.dtype == np.float32 and audio.shape == (1000,)
    assert audio[0] == -1.0 and abs(audio[-1] - 32767 / 32768) < 1e-6
    [(argv, _, timeout)] = runner.calls
    assert argv[0] == "ffmpeg" and timeout == 60
    for pair in (("-ac", "1"), ("-ar", "16000"), ("-f", "s16le")):
        assert argv[argv.index(pair[0]) + 1] == pair[1]
    assert "-vn" in argv


@pytest.mark.parametrize("result", [failed("Invalid data found"), tr.ToolTimeout("ffmpeg")])
async def test_unreadable_audio_is_a_failure_without_retry(tmp_path, result):
    with pytest.raises(JobError) as e:
        await tr.decode_audio(ScriptedRunner(result), tmp_path / "a.webm", 60)
    assert (e.value.code, e.value.retryable, e.value.outcome) == ("bad_audio", False, None)


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")
async def test_real_ffmpeg_gives_16khz_mono(tmp_path):
    path = tmp_path / "stereo.wav"
    rate, seconds = 44100, 2
    t = np.arange(rate * seconds) / rate
    tone = (np.sin(2 * np.pi * 440 * t) * 12000).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(np.column_stack([tone, tone]).tobytes())
    audio = await tr.decode_audio(tr.SubprocessRunner(), path, 60)
    assert abs(audio.size - 16000 * seconds) < 400
    assert 0.2 < float(np.abs(audio).max()) < 0.8


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")
async def test_real_ffmpeg_rejects_a_file_that_is_not_audio(tmp_path):
    path = tmp_path / "bad.webm"
    path.write_bytes(b"this is text")
    with pytest.raises(JobError) as e:
        await tr.decode_audio(tr.SubprocessRunner(), path, 60)
    assert e.value.code == "bad_audio"


@pytest.mark.skipif(shutil.which("ffprobe") is None, reason="ffprobe is not installed")
async def test_real_ffprobe_reads_the_duration(tmp_path):
    path = tmp_path / "tone.wav"
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(np.zeros(16000 * 2, dtype="<i2").tobytes())
    duration = await tr.probe_duration(tr.SubprocessRunner(), path, 60)
    assert duration is not None and abs(duration - 2.0) < 0.01


@pytest.mark.skipif(shutil.which("ffprobe") is None, reason="ffprobe is not installed")
async def test_real_ffprobe_rejects_a_file_that_is_not_media(tmp_path):
    path = tmp_path / "bad.mp4"
    path.write_bytes(b"this is text")
    with pytest.raises(JobError) as e:
        await tr.probe_duration(tr.SubprocessRunner(), path, 60)
    assert e.value.code == "bad_audio"


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


async def test_runner_returns_output_and_the_tail_of_stderr(tmp_path):
    code = (
        "import sys; sys.stdout.buffer.write(b'out'); "
        "sys.stderr.write('e' * 20000 + 'END'); sys.exit(3)"
    )
    result = await tr.SubprocessRunner().run([sys.executable, "-c", code], cwd=tmp_path, timeout=30)
    assert result.returncode == 3 and result.stdout == b"out"
    assert result.stderr.endswith("END") and len(result.stderr) <= 16384


SLEEPER = (
    "import subprocess, sys, time\n"
    "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
    "open(sys.argv[1], 'w').write(str(child.pid))\n"
    "time.sleep(60)\n"
)


async def wait_for_file(path, seconds=10.0) -> int:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if path.exists() and path.read_text():
            return int(path.read_text())
        await asyncio.sleep(0.05)
    raise AssertionError("the child did not start")


async def test_runner_kills_the_whole_process_group_on_timeout(tmp_path):
    pidfile = tmp_path / "pid"
    started = time.monotonic()
    with pytest.raises(tr.ToolTimeout):
        await tr.SubprocessRunner().run(
            [sys.executable, "-c", SLEEPER, str(pidfile)], cwd=tmp_path, timeout=1.0
        )
    assert time.monotonic() - started < 10
    child = int(pidfile.read_text())
    await asyncio.sleep(0.2)
    assert not alive(child)


async def test_runner_kills_the_process_when_the_job_is_cancelled(tmp_path):
    pidfile = tmp_path / "pid"
    task = asyncio.create_task(
        tr.SubprocessRunner().run(
            [sys.executable, "-c", SLEEPER, str(pidfile)], cwd=tmp_path, timeout=60
        )
    )
    child = await wait_for_file(pidfile)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.sleep(0.2)
    assert not alive(child)

"""Transcribe handler: a text version of a saved video, with its source kept (WP-4.3).

One job, one temporary directory (removed at the end, audio included):

1. The fetch policy checks the source URL: deny-listed hosts and private addresses are refused.
2. yt-dlp reads the video information without a download. Live, private, age-restricted and
   members-only videos are `unsupported` with the reason.
3. English captions of the video itself are used when they exist (manual before automatic).
4. Otherwise: audio (at most 3 h) -> ffmpeg 16 kHz mono -> faster-whisper with language detection.
5. The segments JSON (captions.py) goes to derived/{user}/{sha256}. job_complete writes the
   `transcript` asset and the `transcripts` row (state, source, language, segments_asset_id, text).

A stored video (WP-10.60, ADR-0020, migration 0044) has its file as the job's input asset (a
video/* or audio/* `original`). Then steps 1-3 are skipped: the file streams from Storage (sha256
and size checked), ffprobe checks its duration (at most 3 h), and step 4 runs on the file.

Seams for tests: `MediaSource` (yt-dlp), `Runner` (ffmpeg) and `Recognizer` (speech to text).
Settings: TRANSCRIBE_MODEL (default small), TRANSCRIBE_THREADS (default 0: library default) and
TRANSCRIBE_BACKEND (local; hosted is off and has no implementation yet).
User-visible messages are fixed strings: yt-dlp output holds URLs, so it never reaches a message or
a log line.
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import os
import re
import signal
import sys
import tempfile
import threading
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from ..fetch_policy import PolicyError, Resolver, check_url, system_resolver
from ..jobs import ConfigError, Handler, JobContext, JobError, RpcError, log_event
from ..storage import IntegrityError, output_asset
from .captions import Segment, Track, document, parse_captions, pick_track, plain_text

SAMPLE_RATE = 16000
MAX_AUDIO_SECONDS = 3 * 3600
# A little over the limit: audio that fills this much is longer than 3 h.
DECODE_SECONDS = MAX_AUDIO_SECONDS + 10
DEFAULT_MODEL = "small"
BACKENDS = ("local", "hosted")


@dataclass(frozen=True)
class Reason:
    """Why a job stops. `kind`: unsupported (no retry, the item says why), retry (transient) or
    fail (no retry, nothing to say that the user can act on)."""

    code: str
    message: str
    kind: str = "unsupported"

    def error(self) -> JobError:
        if self.kind == "unsupported":
            return JobError(self.message, retryable=False, outcome="unsupported", code=self.code)
        return JobError(self.message, retryable=self.kind == "retry", code=self.code)


PRIVATE = Reason("private", "This video is private.")
AGE_RESTRICTED = Reason(
    "age_restricted", "This video is age-restricted. The server cannot read it."
)
MEMBERS_ONLY = Reason("members_only", "This video is only for members.")
SIGN_IN = Reason("sign_in", "This video needs a sign-in. The server cannot read it.")
LIVE = Reason("live", "This is a live stream. The server cannot make text from a live stream.")
TOO_LONG = Reason("too_long", "This video is longer than 3 hours. The server cannot make text.")
UNAVAILABLE = Reason("unavailable", "This video is not available.")
GEO_BLOCKED = Reason("geo_blocked", "This video is not available in the country of the server.")
NOT_A_VIDEO = Reason("not_a_video", "The server cannot find a video at this address.")
PROTECTED = Reason("drm", "This video is protected. The server cannot read it.")
SITE_REFUSED = Reason("denied_host", "The server does not read this site.")
BAD_ADDRESS = Reason("bad_address", "The server cannot read this address.")
NO_ADDRESS = Reason("no_address", "This item has no web address for the video.")
NO_AUDIO = Reason("no_audio", "This video has no sound.")
NO_SPEECH = Reason("no_speech", "The server found no speech in this video.")
RATE_LIMITED = Reason(
    "rate_limited", "The video site limits requests. The server tries again later.", "retry"
)
BOT_CHECK = Reason(
    "bot_check", "The video site asked for a check. The server tries again later.", "retry"
)
UNREACHABLE = Reason(
    "unreachable", "The server could not reach the video site. It tries again later.", "retry"
)
TOO_SLOW = Reason("too_slow", "The video site was too slow. The server tries again later.", "retry")
UNREADABLE = Reason(
    "unreadable", "The server could not read this video. It tries again later.", "retry"
)
BAD_AUDIO = Reason("bad_audio", "The server could not read the sound of this video.", "fail")
ASR_TIMEOUT = Reason("asr_timeout", "Making text from this video took too long.", "fail")
HOSTED_OFF = Reason("hosted_off", "Hosted speech recognition is not set up.", "fail")
STORED_UNREADABLE = Reason(
    "original_unreadable",
    "The server could not read the saved video. It tries again later.",
    "retry",
)

# yt-dlp reports problems as text only. The first matching rule wins: specific rules come first.
_STDERR_RULES: tuple[tuple[tuple[str, ...], Reason], ...] = (
    (("private video", "video is private"), PRIVATE),
    (
        ("confirm your age", "age-restricted", "age restricted", "inappropriate for some"),
        AGE_RESTRICTED,
    ),
    (("members-only", "members only", "join this channel", "channel's members"), MEMBERS_ONLY),
    (("not a bot",), BOT_CHECK),
    (("sign in", "log in", "login required", "authentication", "--cookies"), SIGN_IN),
    (("live event will begin", "premieres in", "this live event", "is a live stream"), LIVE),
    (("drm",), PROTECTED),
    (("your country", "geo restrict", "geo-restrict"), GEO_BLOCKED),
    (("unsupported url",), NOT_A_VIDEO),
    (
        (
            "http error 404",
            "http error 410",
            "video unavailable",
            "not available",
            "has been removed",
            "been terminated",
            "no longer available",
            "does not exist",
            "copyright",
        ),
        UNAVAILABLE,
    ),
    (("http error 429", "too many requests"), RATE_LIMITED),
    (("timed out", "timeout"), TOO_SLOW),
    (
        (
            "http error 5",
            "connection",
            "name resolution",
            "network is unreachable",
            "ssl",
            "unable to download",
        ),
        UNREACHABLE,
    ),
)


def classify_stderr(stderr: str) -> Reason:
    text = stderr.lower()
    for needles, reason in _STDERR_RULES:
        if any(n in text for n in needles):
            return reason
    return UNREADABLE


def check_info(info: Mapping[str, Any]) -> None:
    """Refuses what yt-dlp can describe but the server cannot turn into text."""
    if info.get("_type") in ("playlist", "multi_video"):
        raise NOT_A_VIDEO.error()
    if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming", "post_live"):
        raise LIVE.error()
    availability = info.get("availability")
    if availability == "private":
        raise PRIVATE.error()
    if availability in ("subscriber_only", "premium_only"):
        raise MEMBERS_ONLY.error()
    if availability == "needs_auth":
        raise SIGN_IN.error()
    if (info.get("age_limit") or 0) >= 18:
        raise AGE_RESTRICTED.error()


@dataclass(frozen=True)
class RunResult:
    returncode: int
    stdout: bytes
    stderr: str


class ToolTimeout(Exception):
    """A tool ran longer than its time limit and was killed."""


class Runner(Protocol):
    async def run(self, argv: Sequence[str], *, cwd: Path, timeout: float) -> RunResult: ...


class SubprocessRunner:
    """Runs a command in its own process group and kills the group on timeout or cancellation."""

    async def run(self, argv: Sequence[str], *, cwd: Path, timeout: float) -> RunResult:
        proc = await asyncio.create_subprocess_exec(
            *argv,
            cwd=cwd,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        try:
            async with asyncio.timeout(timeout):
                out, err = await proc.communicate()
        except BaseException as e:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.wait()
            if isinstance(e, TimeoutError):
                raise ToolTimeout(argv[0]) from None
            raise
        return RunResult(proc.returncode or 0, out, err[-16384:].decode("utf-8", "replace"))


@dataclass(frozen=True)
class Limits:
    """Time limits in seconds."""

    probe: float = 120
    captions: float = 120
    audio: float = 1800
    decode: float = 1200
    recognize: float = 4 * 3600


class MediaSource(Protocol):
    """The yt-dlp boundary. Every method works in `workdir`."""

    async def probe(self, url: str, workdir: Path) -> dict[str, Any]: ...

    async def fetch_captions(self, url: str, track: Track, workdir: Path) -> Path | None: ...

    async def fetch_audio(self, url: str, workdir: Path) -> Path: ...


class YtDlp:
    """yt-dlp from this environment, one process per call, with a time limit for each."""

    def __init__(self, runner: Runner, limits: Limits | None = None) -> None:
        self.runner, self.limits = runner, limits or Limits()

    @staticmethod
    def _argv(*options: str, url: str) -> list[str]:
        return [
            sys.executable,
            "-m",
            "yt_dlp",
            "--ignore-config",
            "--no-cache-dir",
            "--no-playlist",
            "--no-warnings",
            "--no-mtime",
            "--socket-timeout",
            "30",
            "--retries",
            "3",
            *options,
            "--",
            url,
        ]

    async def _run(self, argv: list[str], workdir: Path, timeout: float) -> RunResult:
        try:
            result = await self.runner.run(argv, cwd=workdir, timeout=timeout)
        except ToolTimeout:
            raise TOO_SLOW.error() from None
        if result.returncode != 0:
            raise classify_stderr(result.stderr).error()
        return result

    async def probe(self, url: str, workdir: Path) -> dict[str, Any]:
        argv = self._argv("--skip-download", "--dump-single-json", url=url)
        result = await self._run(argv, workdir, self.limits.probe)
        try:
            info = json.loads(result.stdout)
        except ValueError:
            raise UNREADABLE.error() from None
        if not isinstance(info, dict):
            raise UNREADABLE.error()
        return info

    async def fetch_captions(self, url: str, track: Track, workdir: Path) -> Path | None:
        argv = self._argv(
            "--skip-download",
            "--write-subs",
            "--write-auto-subs",
            "--sub-langs",
            re.escape(track.lang),
            "--sub-format",
            "vtt/best",
            "-o",
            "captions.%(ext)s",
            url=url,
        )
        await self._run(argv, workdir, self.limits.captions)
        return next(iter(sorted(workdir.glob("captions.*"))), None)

    async def fetch_audio(self, url: str, workdir: Path) -> Path:
        argv = self._argv(
            "-f", "bestaudio/worst", "--max-filesize", "1G", "-o", "audio.%(ext)s", url=url
        )
        await self._run(argv, workdir, self.limits.audio)
        files = [p for p in workdir.glob("audio.*") if p.suffix not in (".part", ".ytdl")]
        if not files:
            raise UNREADABLE.error()
        return max(files, key=lambda p: p.stat().st_size)


async def decode_audio(runner: Runner, path: Path, timeout: float) -> np.ndarray:
    """16 kHz mono float32 samples (-1 to 1) of the first DECODE_SECONDS of a file, with ffmpeg.

    ffmpeg writes 16-bit samples, as faster-whisper's own decoder does: float output keeps peaks
    above full scale that 16-bit audio clips, and the text can change."""
    argv = [
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-t",
        str(DECODE_SECONDS),
        "-f",
        "s16le",
        "pipe:1",
    ]
    try:
        result = await runner.run(argv, cwd=path.parent, timeout=timeout)
    except ToolTimeout:
        raise BAD_AUDIO.error() from None
    if result.returncode != 0:
        raise BAD_AUDIO.error()
    count = len(result.stdout) // 2
    return np.frombuffer(result.stdout, dtype="<i2", count=count).astype(np.float32) / 32768.0


async def probe_duration(runner: Runner, path: Path, timeout: float) -> float | None:
    """The file's duration in seconds from ffprobe, or None when the container does not say
    (a MediaRecorder WebM, for one). A file ffprobe cannot open has no usable sound."""
    argv = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]
    try:
        result = await runner.run(argv, cwd=path.parent, timeout=timeout)
    except ToolTimeout:
        raise BAD_AUDIO.error() from None
    if result.returncode != 0:
        raise BAD_AUDIO.error()
    try:
        return float(result.stdout.decode("ascii", "replace").strip())
    except ValueError:
        return None


def stored_file(inputs: Mapping[str, Any]) -> dict[str, Any] | None:
    """The job's input asset when it is a stored video or audio file (0044), else None."""
    for asset in inputs.get("assets") or []:
        mime = str(asset.get("mime") or "")
        if asset.get("role") == "original" and mime.startswith(("video/", "audio/")):
            return asset
    return None


class Stopped(Exception):
    """A recognizer stopped early because the job was superseded, cancelled or shut down."""


@dataclass(frozen=True)
class Recognized:
    language: str
    segments: list[Segment]


class Recognizer(Protocol):
    """Speech to text. `recognize` is blocking: the handler runs it in a thread and `should_stop`
    tells it to give up."""

    def recognize(self, audio: np.ndarray, should_stop: Callable[[], bool]) -> Recognized: ...


class LocalWhisper:
    """faster-whisper on the CPU, int8. The model loads on first use and stays for the process."""

    def __init__(self, model: str = DEFAULT_MODEL, threads: int = 0) -> None:
        self.model_name, self.threads = model, threads
        self._model: Any = None
        self._lock = threading.Lock()

    def _load(self) -> Any:
        with self._lock:
            if self._model is None:
                from faster_whisper import WhisperModel

                self._model = WhisperModel(
                    self.model_name, device="cpu", compute_type="int8", cpu_threads=self.threads
                )
            return self._model

    def recognize(self, audio: np.ndarray, should_stop: Callable[[], bool]) -> Recognized:
        model = self._load()
        # No language: Whisper detects it from the first 30 s. Without previous-text conditioning,
        # a repeated line cannot run on through a long recording.
        segments, info = model.transcribe(
            audio, beam_size=5, vad_filter=True, condition_on_previous_text=False
        )
        out: list[Segment] = []
        for seg in segments:
            if should_stop():
                raise Stopped
            text = seg.text.strip()
            if text:
                out.append(Segment(round(seg.start, 3), round(seg.end, 3), text))
        return Recognized(info.language, out)


class HostedRecognizer:
    """Placeholder for a hosted speech-recognition service. Off by default: no audio leaves the
    home box until an implementation exists and the user turns it on."""

    def recognize(self, audio: np.ndarray, should_stop: Callable[[], bool]) -> Recognized:
        raise HOSTED_OFF.error()


@dataclass(frozen=True)
class TranscribeSettings:
    model: str = DEFAULT_MODEL
    threads: int = 0
    backend: str = "local"

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> TranscribeSettings:
        model = env.get("TRANSCRIBE_MODEL", "").strip() or DEFAULT_MODEL
        raw = env.get("TRANSCRIBE_THREADS", "").strip()
        try:
            threads = int(raw) if raw else 0
        except ValueError:
            raise ConfigError("TRANSCRIBE_THREADS must be a whole number") from None
        if not 0 <= threads <= 256:
            raise ConfigError("TRANSCRIBE_THREADS must be between 0 and 256")
        backend = env.get("TRANSCRIBE_BACKEND", "").strip().lower() or "local"
        if backend not in BACKENDS:
            raise ConfigError(f"TRANSCRIBE_BACKEND must be one of: {', '.join(BACKENDS)}")
        return cls(model, threads, backend)


@dataclass
class Tools:
    media: MediaSource
    runner: Runner
    recognizer: Recognizer
    resolve: Resolver = system_resolver
    limits: Limits = field(default_factory=Limits)

    @classmethod
    def from_settings(cls, settings: TranscribeSettings) -> Tools:
        runner, limits = SubprocessRunner(), Limits()
        recognizer: Recognizer = (
            HostedRecognizer()
            if settings.backend == "hosted"
            else LocalWhisper(settings.model, settings.threads)
        )
        return cls(YtDlp(runner, limits), runner, recognizer, limits=limits)


_POLICY_REASONS = {"denied_host": SITE_REFUSED, "dns_failed": UNREACHABLE}


async def check_source(url: object, resolve: Resolver) -> str:
    if not isinstance(url, str) or not url.strip():
        raise NO_ADDRESS.error()
    try:
        await check_url(url, resolve)
    except PolicyError as e:
        raise _POLICY_REASONS.get(e.reason, BAD_ADDRESS).error() from None
    return url.strip()


def make_handler(settings: TranscribeSettings | None = None, tools: Tools | None = None) -> Handler:
    """The `transcribe` handler. Tests pass `tools`; otherwise the tools are built on first use."""
    settings = settings or TranscribeSettings()
    built: list[Tools] = [tools] if tools else []

    async def transcribe(ctx: JobContext) -> list[dict[str, Any]]:
        if not built:
            built.append(Tools.from_settings(settings))
        t = built[0]
        stored = stored_file(ctx.job.inputs)
        if stored is None:
            url = await check_source(ctx.job.inputs.get("source_url"), t.resolve)
            read = functools.partial(_read, ctx, t, url)
        else:
            read = functools.partial(_read_stored, ctx, t, stored)
        with tempfile.TemporaryDirectory(prefix="transcribe-") as tmp:
            source, language, segments = await read(Path(tmp))
        if not segments:
            raise NO_SPEECH.error()
        return await _outputs(ctx, source, language, segments)

    return transcribe


async def _read(
    ctx: JobContext, t: Tools, url: str, workdir: Path
) -> tuple[str, str, list[Segment]]:
    """(source, language, segments): captions when the video has English ones, else speech."""
    info = await t.media.probe(url, workdir)
    check_info(info)
    track = pick_track(info)
    if track is not None:
        path = await t.media.fetch_captions(url, track, workdir)
        text = path.read_text("utf-8", "replace") if path else ""
        segments = parse_captions(text, rolling=not track.manual)
        if segments:
            return "captions", track.language, segments
        log_event(logging.INFO, "captions_unusable", **ctx.job.ids)
    duration = info.get("duration")
    if isinstance(duration, int | float) and duration > MAX_AUDIO_SECONDS:
        raise TOO_LONG.error()
    audio_file = await t.media.fetch_audio(url, workdir)
    return await _speech(ctx, t, audio_file)


async def _read_stored(
    ctx: JobContext, t: Tools, asset: Mapping[str, Any], workdir: Path
) -> tuple[str, str, list[Segment]]:
    """Speech from the stored file: no captions and no yt-dlp. The file streams to disk."""
    path = workdir / "original"
    try:
        await ctx.storage.download_to(
            asset["bucket"],
            asset["path"],
            path,
            sha256=asset.get("sha256"),
            expected_bytes=asset.get("bytes"),
        )
    except (RpcError, IntegrityError) as e:
        raise STORED_UNREADABLE.error() from e
    duration = await probe_duration(t.runner, path, t.limits.probe)
    if duration is not None and duration > MAX_AUDIO_SECONDS:
        raise TOO_LONG.error()
    return await _speech(ctx, t, path)


async def _speech(ctx: JobContext, t: Tools, audio_file: Path) -> tuple[str, str, list[Segment]]:
    """ffmpeg to 16 kHz mono, then speech to text. The file is removed once decoded."""
    audio = await decode_audio(t.runner, audio_file, t.limits.decode)
    audio_file.unlink(missing_ok=True)
    if audio.size == 0:
        raise NO_AUDIO.error()
    if audio.size > MAX_AUDIO_SECONDS * SAMPLE_RATE + 5 * SAMPLE_RATE:
        raise TOO_LONG.error()
    # The thread cannot be cancelled: it stops at the next segment when this flag is set.
    abandon = threading.Event()

    def should_stop() -> bool:
        return abandon.is_set() or ctx.stopping.is_set()

    try:
        async with asyncio.timeout(t.limits.recognize):
            result = await asyncio.to_thread(t.recognizer.recognize, audio, should_stop)
    except TimeoutError:
        raise ASR_TIMEOUT.error() from None
    finally:
        abandon.set()
    return "asr", result.language, result.segments


async def _outputs(
    ctx: JobContext, source: str, language: str, segments: list[Segment]
) -> list[dict[str, Any]]:
    """The asset first, then the transcripts row that refers to it."""
    stored = await ctx.storage.upload_derived(
        ctx.job.user_id, document(source, language, segments), "application/json"
    )
    asset_id = str(uuid.uuid4())
    log_event(
        logging.INFO,
        "transcribe_done",
        **ctx.job.ids,
        source=source,
        language=language,
        segments=len(segments),
    )
    return [
        output_asset(stored, "transcript", "application/json", asset_id=asset_id),
        {
            "entity": "transcripts",
            "fields": {
                "state": "available",
                "source": source,
                "language": language,
                "segments_asset_id": asset_id,
                "text": plain_text(segments),
                "error": None,
            },
        },
    ]

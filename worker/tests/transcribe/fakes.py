"""Fakes for the transcribe tests: yt-dlp, ffmpeg and speech recognition are replaced at the seams
of saver_worker.handlers.transcribe. Fixtures hold real yt-dlp shapes (see fixtures/)."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import numpy as np
from saver_worker.handlers.captions import Segment, Track
from saver_worker.handlers.transcribe import (
    Limits,
    Recognized,
    RunResult,
    Tools,
)
from saver_worker.jobs import Job, JobContext, RpcError
from saver_worker.storage import IntegrityError, StoredObject

FIXTURES = Path(__file__).parent / "fixtures"
URL = "https://video.example.com/watch?v=abc"


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text("utf-8")


def info(name: str) -> dict[str, Any]:
    return json.loads(fixture(name))


async def resolve_public(host: str) -> list[str]:
    return ["93.184.216.34"]


class FakeMedia:
    """yt-dlp: answers with an info dict and writes files into the job's directory."""

    def __init__(
        self,
        info: dict[str, Any],
        *,
        captions: str | None = None,
        audio: bytes = b"audio",
        probe_error: Exception | None = None,
    ) -> None:
        self.info, self.captions, self.audio, self.probe_error = info, captions, audio, probe_error
        self.calls: list[tuple[str, ...]] = []
        self.workdirs: list[Path] = []
        self.audio_file: Path | None = None

    async def probe(self, url: str, workdir: Path) -> dict[str, Any]:
        self.calls.append(("probe", url))
        self.workdirs.append(workdir)
        if self.probe_error:
            raise self.probe_error
        return self.info

    async def fetch_captions(self, url: str, track: Track, workdir: Path) -> Path | None:
        self.calls.append(("captions", track.lang))
        if self.captions is None:
            return None
        path = workdir / f"captions.{track.lang}.vtt"
        path.write_text(self.captions, "utf-8")
        return path

    async def fetch_audio(self, url: str, workdir: Path) -> Path:
        self.calls.append(("audio",))
        self.audio_file = workdir / "audio.webm"
        self.audio_file.write_bytes(self.audio)
        return self.audio_file

    @property
    def kinds(self) -> list[str]:
        return [c[0] for c in self.calls]


class FakeFfmpeg:
    """ffmpeg: returns the given samples (-1 to 1) as s16le on stdout. ffprobe prints `duration`."""

    def __init__(
        self,
        samples: np.ndarray | None = None,
        returncode: int = 0,
        *,
        duration: str = "3.000000",
        probe_returncode: int = 0,
    ) -> None:
        self.samples = np.zeros(16000, dtype=np.float32) if samples is None else samples
        self.returncode = returncode
        self.duration, self.probe_returncode = duration, probe_returncode
        self.calls: list[list[str]] = []

    async def run(self, argv: Sequence[str], *, cwd: Path, timeout: float) -> RunResult:
        self.calls.append(list(argv))
        if argv[0] == "ffprobe":
            return RunResult(self.probe_returncode, f"{self.duration}\n".encode(), "")
        pcm = (np.clip(self.samples, -1, 1) * 32767).astype("<i2")
        return RunResult(self.returncode, pcm.tobytes(), "")


class FakeRecognizer:
    def __init__(
        self,
        language: str = "en",
        segments: list[Segment] | None = None,
        *,
        until_stopped: bool = False,
    ) -> None:
        self.language = language
        self.segments = [Segment(0.0, 1.5, "Hello.")] if segments is None else segments
        self.until_stopped = until_stopped
        self.audio: np.ndarray | None = None
        self.stopped = False
        self.thread_ids: list[int] = []

    def recognize(self, audio: np.ndarray, should_stop: Callable[[], bool]) -> Recognized:
        self.audio = audio
        self.thread_ids.append(threading.get_ident())
        while self.until_stopped:
            if should_stop():
                self.stopped = True
                return Recognized(self.language, [])
            time.sleep(0.01)
        return Recognized(self.language, self.segments)


def tools(
    media: FakeMedia,
    recognizer: FakeRecognizer | None = None,
    ffmpeg: FakeFfmpeg | None = None,
    limits: Limits | None = None,
) -> Tools:
    return Tools(
        media=media,
        runner=ffmpeg or FakeFfmpeg(),
        recognizer=recognizer or FakeRecognizer(),
        resolve=resolve_public,
        limits=limits or Limits(),
    )


def job(
    url: str | None = URL,
    user_id: str = "11111111-1111-4111-8111-111111111111",
    assets: list[dict[str, Any]] | None = None,
) -> Job:
    inputs: dict[str, Any] = {"user_id": user_id}
    if url is not None:
        inputs["source_url"] = url
    if assets:
        inputs["assets"] = assets
    return Job(
        job_id="22222222-2222-4222-8222-222222222222",
        claim_token="33333333-3333-4333-8333-333333333333",
        kind="transcribe",
        user_id=user_id,
        item_id="44444444-4444-4444-8444-444444444444",
        input_key=f"asset:{assets[0]['asset_id']}" if assets else f"url:{url}",
        params={},
        attempts=1,
        inputs=inputs,
        queue="transcribe",
    )


def original(
    data: bytes = b"video bytes", mime: str = "video/mp4", sha256: str | None = None
) -> dict[str, Any]:
    """A stored video as job_inputs hands it over (0044: the transcribe job's input asset)."""
    sha = sha256 or hashlib.sha256(data).hexdigest()
    return {
        "asset_id": "55555555-5555-4555-8555-555555555555",
        "role": "original",
        "bucket": "originals",
        "path": f"11111111-1111-4111-8111-111111111111/{sha}",
        "mime": mime,
        "bytes": len(data),
        "sha256": sha,
    }


class FakeStorage:
    def __init__(self, objects: dict[tuple[str, str], bytes] | None = None) -> None:
        self.uploads: list[tuple[str, bytes, str]] = []
        self.objects = objects or {}
        self.downloads: list[tuple[str, str, Path]] = []

    async def download_to(
        self,
        bucket: str,
        path: str,
        dest: Path,
        *,
        sha256: str | None = None,
        expected_bytes: int | None = None,
    ) -> int:
        self.downloads.append((bucket, path, dest))
        if (bucket, path) not in self.objects:
            raise RpcError("storage_download", 404, "not_found", "Object not found")
        data = self.objects[(bucket, path)]
        dest.write_bytes(data)
        if sha256 is not None and hashlib.sha256(data).hexdigest() != sha256:
            raise IntegrityError(f"{bucket}/{path}: sha256 differs")
        return len(data)

    async def upload_derived(self, user_id: str, data: bytes, mime: str) -> StoredObject:
        self.uploads.append((user_id, data, mime))
        sha = hashlib.sha256(data).hexdigest()
        return StoredObject("derived", f"{user_id}/{sha}", sha, len(data), True)


def context(
    url: str | None = URL,
    assets: list[dict[str, Any]] | None = None,
    objects: dict[tuple[str, str], bytes] | None = None,
) -> tuple[JobContext, FakeStorage]:
    storage = FakeStorage(objects)
    return JobContext(job(url, assets=assets), None, storage), storage  # type: ignore[arg-type]

"""pytest:worker/transcribe: the handler with yt-dlp, ffmpeg and speech recognition faked.

The captions path, the speech path on a short clip, the unsupported cases (the saved link stays and
the reason is recorded) and the clean-up of the job's directory."""

import asyncio
import json

import numpy as np
import pytest
from saver_worker.handlers import default_registry
from saver_worker.handlers import transcribe as tr
from saver_worker.handlers.captions import Segment
from saver_worker.jobs import ConfigError, JobError
from tests.transcribe.fakes import (
    FakeFfmpeg,
    FakeMedia,
    FakeRecognizer,
    context,
    fixture,
    info,
    tools,
)

pytestmark = pytest.mark.anyio

SPEECH = np.sin(np.linspace(0, 440, 16000 * 3)).astype(np.float32)


async def run(media, *, recognizer=None, ffmpeg=None, limits=None, url=None):
    ctx, storage = context() if url is None else context(url)
    handler = tr.make_handler(tools=tools(media, recognizer, ffmpeg, limits))
    outputs = await handler(ctx)
    return outputs, storage


def uploaded(storage) -> dict:
    [(user_id, data, mime)] = storage.uploads
    assert mime == "application/json"
    return json.loads(data)


async def test_manual_captions_become_the_transcript():
    media = FakeMedia(info("info-manual-en.json"), captions=fixture("manual.vtt"))
    recognizer, ffmpeg = FakeRecognizer(), FakeFfmpeg()
    outputs, storage = await run(media, recognizer=recognizer, ffmpeg=ffmpeg)

    assert media.kinds == ["probe", "captions"]  # no audio download
    assert media.calls[1] == ("captions", "en")
    assert recognizer.audio is None and ffmpeg.calls == []
    body = uploaded(storage)
    assert (body["version"], body["source"], body["language"]) == (1, "captions", "en")
    assert body["segments"][0] == {"start": 1.0, "end": 3.5, "text": "Fish & chips, please."}

    asset, row = outputs
    assert asset["entity"] == "assets" and asset["id"]
    assert (asset["fields"]["role"], asset["fields"]["mime"]) == ("transcript", "application/json")
    assert asset["fields"]["bytes"] == len(storage.uploads[0][1])
    assert row["entity"] == "transcripts"
    assert row["fields"] == {
        "state": "available",
        "source": "captions",
        "language": "en",
        "segments_asset_id": asset["id"],
        "text": "Fish & chips, please. No. No. An hour later. Still here.",
        "error": None,
    }


async def test_automatic_captions_are_cleaned_of_rolling_repeats():
    media = FakeMedia(info("info-auto-orig.json"), captions=fixture("rolling-auto.vtt"))
    outputs, storage = await run(media)
    assert media.calls[1] == ("captions", "en-orig")
    assert [s["text"] for s in uploaded(storage)["segments"]] == [
        "[Music]",
        "Welcome to the test",
        "of the caption parser and",
        "its rolling lines",
        ">> Thank you",
    ]
    assert outputs[1]["fields"]["source"] == "captions"


async def test_speech_path_for_a_video_without_english_captions():
    media = FakeMedia(info("info-translated-only.json"), audio=b"opus bytes")
    recognizer = FakeRecognizer(
        language="ko", segments=[Segment(0.5, 2.0, "안녕하세요"), Segment(2.5, 4.0, "Two")]
    )
    ffmpeg = FakeFfmpeg(SPEECH)
    outputs, storage = await run(media, recognizer=recognizer, ffmpeg=ffmpeg)

    assert media.kinds == ["probe", "audio"]
    # The recognizer gets the 16 kHz mono samples (16-bit steps).
    assert np.allclose(recognizer.audio, SPEECH, atol=1e-3)
    assert ffmpeg.calls[0][ffmpeg.calls[0].index("-i") + 1].endswith("audio.webm")
    body = uploaded(storage)
    assert (body["source"], body["language"]) == ("asr", "ko")  # other languages are labeled
    assert body["segments"] == [
        {"start": 0.5, "end": 2.0, "text": "안녕하세요"},
        {"start": 2.5, "end": 4.0, "text": "Two"},
    ]
    assert outputs[1]["fields"]["source"] == "asr"
    assert outputs[1]["fields"]["text"] == "안녕하세요 Two"


async def test_speech_runs_in_a_thread_so_that_heartbeats_continue():
    import threading

    media = FakeMedia(info("info-translated-only.json"))
    recognizer = FakeRecognizer()
    await run(media, recognizer=recognizer, ffmpeg=FakeFfmpeg(SPEECH))
    assert recognizer.thread_ids and recognizer.thread_ids[0] != threading.get_ident()


async def test_audio_is_gone_after_the_job():
    media = FakeMedia(info("info-translated-only.json"))
    await run(media, ffmpeg=FakeFfmpeg(SPEECH))
    assert media.audio_file is not None and not media.audio_file.exists()
    assert not media.workdirs[0].exists()


async def test_the_job_directory_is_removed_when_the_job_fails():
    media = FakeMedia(info("info-translated-only.json"))
    with pytest.raises(JobError):
        await run(media, ffmpeg=FakeFfmpeg(SPEECH), recognizer=FakeRecognizer(segments=[]))
    assert not media.workdirs[0].exists()


async def test_captions_that_cannot_be_read_fall_back_to_speech():
    media = FakeMedia(info("info-manual-en.json"), captions="<html>no captions</html>")
    outputs, _ = await run(media, ffmpeg=FakeFfmpeg(SPEECH))
    assert media.kinds == ["probe", "captions", "audio"]
    assert outputs[1]["fields"]["source"] == "asr"


async def test_missing_caption_file_falls_back_to_speech():
    media = FakeMedia(info("info-manual-en.json"), captions=None)
    outputs, _ = await run(media, ffmpeg=FakeFfmpeg(SPEECH))
    assert media.kinds == ["probe", "captions", "audio"]


async def test_a_long_video_with_captions_needs_no_audio():
    long = info("info-manual-en.json") | {"duration": 5 * 3600}
    media = FakeMedia(long, captions=fixture("manual.vtt"))
    outputs, _ = await run(media)
    assert outputs[1]["fields"]["source"] == "captions"


# Cases where the saved video link stays and the item says why (TEST-11).
def unsupported(info_patch=None, **kw):
    return (info("info-translated-only.json") | (info_patch or {}), kw)


UNSUPPORTED = {
    "live": unsupported({"live_status": "is_live"}),
    "private": unsupported({"availability": "private"}),
    "age": unsupported({"age_limit": 18}),
    "members": unsupported({"availability": "subscriber_only"}),
    "sign-in": unsupported({"availability": "needs_auth"}),
    "longer than 3 h": unsupported({"duration": 3 * 3600 + 1}),
    "no sound": unsupported(ffmpeg=FakeFfmpeg(np.zeros(0, dtype=np.float32))),
    "no speech": unsupported(recognizer=FakeRecognizer(segments=[])),
}


@pytest.mark.parametrize("name", UNSUPPORTED)
async def test_unsupported_video_keeps_the_link_and_gives_the_reason(name):
    data, kw = UNSUPPORTED[name]
    kw.setdefault("ffmpeg", FakeFfmpeg(SPEECH))
    with pytest.raises(JobError) as e:
        await run(FakeMedia(data), **kw)
    assert (e.value.outcome, e.value.retryable) == ("unsupported", False)
    assert e.value.message.endswith(".") and len(e.value.message) < 100


async def test_audio_longer_than_the_limit_is_unsupported_when_the_duration_was_unknown(
    monkeypatch,
):
    monkeypatch.setattr(tr, "MAX_AUDIO_SECONDS", 2)
    data = info("info-translated-only.json") | {"duration": None}
    too_long = np.zeros(16000 * 8, dtype=np.float32)
    recognizer = FakeRecognizer()
    with pytest.raises(JobError) as e:
        await run(FakeMedia(data), recognizer=recognizer, ffmpeg=FakeFfmpeg(too_long))
    assert e.value.code == "too_long" and e.value.outcome == "unsupported"
    assert recognizer.audio is None  # speech recognition did not start


async def test_unsupported_video_downloads_no_audio():
    media = FakeMedia(info("info-translated-only.json") | {"live_status": "is_live"})
    with pytest.raises(JobError):
        await run(media)
    assert media.kinds == ["probe"]


@pytest.mark.parametrize(
    ("url", "code", "outcome"),
    [
        ("https://www.liveauctioneers.com/item/1", "denied_host", "unsupported"),
        ("https://www.amazon.com/dp/B000", "denied_host", "unsupported"),
        ("http://127.0.0.1/video", "bad_address", "unsupported"),
        ("http://169.254.169.254/latest/meta-data", "bad_address", "unsupported"),
        ("file:///etc/passwd", "bad_address", "unsupported"),
        ("https://video.example.com:8443/watch", "bad_address", "unsupported"),
        ("not a url", "bad_address", "unsupported"),
    ],
)
async def test_the_fetch_policy_refuses_addresses_before_yt_dlp_runs(url, code, outcome):
    media = FakeMedia(info("info-manual-en.json"))
    with pytest.raises(JobError) as e:
        await run(media, url=url)
    assert (e.value.code, e.value.outcome, e.value.retryable) == (code, outcome, False)
    assert media.calls == []


async def test_a_private_address_behind_a_host_name_is_refused():
    media = FakeMedia(info("info-manual-en.json"))
    t = tools(media)

    async def resolve(host):
        return ["10.0.0.5"]

    t.resolve = resolve
    ctx, _ = context()
    with pytest.raises(JobError) as e:
        await tr.make_handler(tools=t)(ctx)
    assert e.value.code == "bad_address" and media.calls == []


async def test_a_host_name_that_does_not_resolve_is_retried_later():
    media = FakeMedia(info("info-manual-en.json"))
    t = tools(media)

    async def resolve(host):
        return []

    t.resolve = resolve
    ctx, _ = context()
    with pytest.raises(JobError) as e:
        await tr.make_handler(tools=t)(ctx)
    assert (e.value.code, e.value.retryable, e.value.outcome) == ("unreachable", True, None)


@pytest.mark.parametrize("missing", [None, "", "   "])
async def test_a_job_without_an_address_is_unsupported(missing):
    ctx, _ = context(missing)
    if missing is not None:
        ctx.job.inputs["source_url"] = missing
    with pytest.raises(JobError) as e:
        await tr.make_handler(tools=tools(FakeMedia({})))(ctx)
    assert (e.value.code, e.value.outcome) == ("no_address", "unsupported")


async def test_errors_from_yt_dlp_pass_through_with_their_retry_rule():
    rate = tr.RATE_LIMITED.error()
    with pytest.raises(JobError) as e:
        await run(FakeMedia({}, probe_error=rate))
    assert e.value is rate and rate.retryable


async def test_unreadable_audio_fails_without_retry_and_without_unsupported():
    media = FakeMedia(info("info-translated-only.json"))
    with pytest.raises(JobError) as e:
        await run(media, ffmpeg=FakeFfmpeg(returncode=1))
    assert (e.value.code, e.value.retryable, e.value.outcome) == ("bad_audio", False, None)


async def test_cancelled_job_stops_the_recognizer_thread():
    media = FakeMedia(info("info-translated-only.json"))
    recognizer = FakeRecognizer(until_stopped=True)
    ctx, _ = context()
    task = asyncio.create_task(
        tr.make_handler(tools=tools(media, recognizer, FakeFfmpeg(SPEECH)))(ctx)
    )
    for _ in range(100):
        if recognizer.audio is not None:
            break
        await asyncio.sleep(0.05)
    assert recognizer.audio is not None
    ctx.stopping.set()  # run_job sets this together with the cancellation
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    for _ in range(100):
        if recognizer.stopped:
            break
        await asyncio.sleep(0.05)
    assert recognizer.stopped


async def test_speech_that_takes_too_long_is_a_failure_and_the_thread_is_told_to_stop():
    media = FakeMedia(info("info-translated-only.json"))
    recognizer = FakeRecognizer(until_stopped=True)
    limits = tr.Limits(recognize=0.3)
    with pytest.raises(JobError) as e:
        await run(media, recognizer=recognizer, ffmpeg=FakeFfmpeg(SPEECH), limits=limits)
    assert (e.value.code, e.value.retryable, e.value.outcome) == ("asr_timeout", False, None)
    for _ in range(100):
        if recognizer.stopped:
            break
        await asyncio.sleep(0.05)
    assert recognizer.stopped


def test_hosted_recognition_is_off():
    settings = tr.TranscribeSettings.from_env({"TRANSCRIBE_BACKEND": "hosted"})
    recognizer = tr.Tools.from_settings(settings).recognizer
    assert isinstance(recognizer, tr.HostedRecognizer)
    with pytest.raises(JobError) as e:
        recognizer.recognize(SPEECH, lambda: False)
    assert (e.value.code, e.value.retryable) == ("hosted_off", False)
    default = tr.Tools.from_settings(tr.TranscribeSettings())
    assert isinstance(default.recognizer, tr.LocalWhisper)
    assert default.recognizer.model_name == "small"


def test_settings_from_env():
    assert tr.TranscribeSettings.from_env({}) == tr.TranscribeSettings("small", 0, "local")
    env = {"TRANSCRIBE_MODEL": "base", "TRANSCRIBE_THREADS": "8", "TRANSCRIBE_BACKEND": "Local"}
    assert tr.TranscribeSettings.from_env(env) == tr.TranscribeSettings("base", 8, "local")
    for bad in (
        {"TRANSCRIBE_THREADS": "many"},
        {"TRANSCRIBE_THREADS": "-1"},
        {"TRANSCRIBE_BACKEND": "cloud"},
    ):
        with pytest.raises(ConfigError):
            tr.TranscribeSettings.from_env(bad)


def test_default_registry_has_the_transcribe_handler():
    assert "transcribe" in default_registry({}).kinds()
    with pytest.raises(ConfigError):
        default_registry({"TRANSCRIBE_BACKEND": "cloud"})


def test_local_whisper_reads_segments_from_the_model(monkeypatch):
    """faster-whisper is replaced by a stub model: the adapter keeps the text, trims it, skips empty
    segments and stops when asked."""
    from types import SimpleNamespace as NS

    class Model:
        def __init__(self, name, **kw):
            self.name, self.kw = name, kw

        def transcribe(self, audio, **kw):
            self.kw_transcribe = kw
            segs = [
                NS(start=0.0, end=1.234567, text=" Hi. "),
                NS(start=2, end=3, text="  "),
                NS(start=4, end=5, text="Bye."),
            ]
            return iter(segs), NS(language="de")

    models = []

    class Fake:
        def __init__(self, name, **kw):
            models.append(Model(name, **kw))

        def transcribe(self, audio, **kw):
            return models[-1].transcribe(audio, **kw)

    import faster_whisper

    monkeypatch.setattr(faster_whisper, "WhisperModel", Fake)
    whisper = tr.LocalWhisper("small", threads=3)
    result = whisper.recognize(SPEECH, lambda: False)
    assert result == tr.Recognized("de", [Segment(0.0, 1.235, "Hi."), Segment(4.0, 5.0, "Bye.")])
    assert models[0].name == "small"
    assert models[0].kw == {"device": "cpu", "compute_type": "int8", "cpu_threads": 3}
    assert models[0].kw_transcribe["vad_filter"] is True
    whisper.recognize(SPEECH, lambda: False)
    assert len(models) == 1  # the model loads once
    with pytest.raises(tr.Stopped):
        whisper.recognize(SPEECH, lambda: True)

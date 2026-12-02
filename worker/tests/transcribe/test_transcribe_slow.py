"""pytest:worker/transcribe, opt-in: real yt-dlp, ffmpeg and faster-whisper on small public media.

Needs network access, ffmpeg, and (first run) a download of the Whisper model, about 500 MB. Run:

    make test-worker-slow

The speech test uses a public-domain NASA clip on Wikimedia Commons (24 s, no captions). The
captions test uses the first YouTube video (19 s, manual English captions); it is skipped when
YouTube asks for a check or limits requests, which depends on the network and not on the code.
"""

import asyncio
import json
import os
import shutil

import pytest
from saver_worker.handlers import transcribe as tr
from saver_worker.jobs import JobError
from tests.transcribe.fakes import context

pytestmark = [
    pytest.mark.slow,
    pytest.mark.anyio,
    pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed"),
]

SPEECH_URL = "https://upload.wikimedia.org/wikipedia/commons/d/dd/Armstrong_Small_Step.ogg"
CAPTIONS_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"


async def transcribe(url: str) -> dict:
    ctx, storage = context(url)
    handler = tr.make_handler(tr.TranscribeSettings.from_env(os.environ))
    try:
        outputs = await asyncio.wait_for(handler(ctx), 1800)
    except JobError as e:
        if e.retryable:
            pytest.skip(f"the video site did not answer: {e.code}")
        raise
    [(_, data, _)] = storage.uploads
    body = json.loads(data)
    assert outputs[1]["fields"]["text"] == " ".join(s["text"] for s in body["segments"])
    return body


async def test_speech_to_text_on_a_public_domain_clip():
    body = await transcribe(SPEECH_URL)
    text = " ".join(s["text"] for s in body["segments"]).lower()
    assert (body["source"], body["language"]) == ("asr", "en")
    assert "small step" in text and "mankind" in text
    segments = body["segments"]
    assert all(a["end"] <= b["start"] for a, b in zip(segments, segments[1:], strict=False))
    assert 0 <= segments[0]["start"] and segments[-1]["end"] <= 30


async def test_manual_captions_of_a_youtube_video():
    body = await transcribe(CAPTIONS_URL)
    text = " ".join(s["text"] for s in body["segments"]).lower()
    assert (body["source"], body["language"]) == ("captions", "en")
    assert "elephants" in text

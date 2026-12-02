"""pytest:worker/transcribe: caption parsing, track choice and the transcript document."""

import json

import pytest
from saver_worker.handlers.captions import (
    Segment,
    Track,
    document,
    parse_captions,
    pick_track,
    plain_text,
)
from tests.transcribe.fakes import fixture, info


def texts(segments):
    return [s.text for s in segments]


def test_rolling_auto_captions_repeat_no_line():
    segments = parse_captions(fixture("rolling-auto.vtt"), rolling=True)
    assert segments == [
        Segment(0.32, 4.79, "[Music]"),
        Segment(4.8, 7.8, "Welcome to the test"),
        Segment(7.8, 11.96, "of the caption parser and"),
        Segment(11.96, 14.119, "its rolling lines"),
        Segment(14.119, 16.0, ">> Thank you"),
    ]
    assert plain_text(segments) == (
        "[Music] Welcome to the test of the caption parser and its rolling lines >> Thank you"
    )


def test_rolling_parse_keeps_a_line_that_comes_back_after_other_lines():
    vtt = (
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n[Music]\n\n"
        "00:00:02.000 --> 00:00:03.000\nHello\n\n"
        "00:00:09.000 --> 00:00:10.000\n[Music]\n"
    )
    assert texts(parse_captions(vtt, rolling=True)) == ["[Music]", "Hello", "[Music]"]


def test_manual_captions_are_cleaned_and_kept_as_they_are():
    segments = parse_captions(fixture("manual.vtt"), rolling=False)
    assert segments == [
        Segment(1.0, 3.5, "Fish & chips, please."),
        Segment(4.0, 5.0, "No."),
        Segment(5.0, 6.0, "No."),
        Segment(3601.25, 3603.0, "An hour later. Still here."),
    ]


def test_srt_with_commas_and_numbers():
    segments = parse_captions(fixture("captions.srt"), rolling=False)
    assert segments == [
        Segment(1.0, 2.5, "Hello there."),
        Segment(2.5, 4.0, "Second line wraps here."),
    ]


@pytest.mark.parametrize(
    "text", ["", "WEBVTT\n\n", "not captions at all\n", "<html>blocked</html>"]
)
def test_text_without_cues_gives_no_segments(text):
    assert parse_captions(text, rolling=False) == []
    assert parse_captions(text, rolling=True) == []


def test_overlapping_cues_are_cut_at_the_next_start():
    vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nA\n\n00:00:03.000 --> 00:00:06.000\nB\n"
    assert parse_captions(vtt, rolling=False) == [Segment(1.0, 3.0, "A"), Segment(3.0, 6.0, "B")]


def test_manual_english_track_comes_first():
    track = pick_track(info("info-manual-en.json"))
    assert track == Track("en", manual=True)
    assert track.language == "en"


def test_original_automatic_track_is_the_second_choice():
    assert pick_track(info("info-auto-orig.json")) == Track("en-orig", manual=False)


def test_plain_automatic_en_counts_when_it_is_not_a_translation():
    data = info("info-auto-orig.json")
    del data["automatic_captions"]["en-orig"]
    assert pick_track(data) == Track("en", manual=False)


def test_machine_translations_are_not_captions_of_the_video():
    # A Korean video: its automatic `en` track has tlang=en, and keys such as `en-de` are
    # translations too.
    assert pick_track(info("info-translated-only.json")) is None
    data = info("info-manual-en.json")
    data["subtitles"] = {"de": data["subtitles"]["de"]}
    del data["automatic_captions"]["en"]
    assert pick_track(data) is None


@pytest.mark.parametrize("empty", [{}, {"subtitles": None, "automatic_captions": None}])
def test_no_captions(empty):
    assert pick_track(empty) is None


def test_regional_manual_english_and_live_chat():
    data = {"subtitles": {"live_chat": [{"ext": "json"}], "en-GB": [{"ext": "vtt", "url": "u"}]}}
    track = pick_track(data)
    assert track == Track("en-GB", manual=True)
    assert track.language == "en"
    assert Track("pt-BR", True).language == "pt"


def test_document_format():
    body = document("captions", "en", [Segment(1.2, 3.36, "Hi — ü")])
    assert json.loads(body) == {
        "version": 1,
        "source": "captions",
        "language": "en",
        "segments": [{"start": 1.2, "end": 3.36, "text": "Hi — ü"}],
    }
    assert "ü".encode() in body  # UTF-8, not \u escapes
    with pytest.raises(ValueError):
        document("guess", "en", [])

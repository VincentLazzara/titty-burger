"""Captions to a transcript (docs/dev-plan/03, "Transcribe output"; WP-4.3).

Pure functions: choose the caption track from the yt-dlp info, parse WebVTT and SRT into segments
(also the rolling auto-captions of YouTube), and write the `transcript` asset JSON (ADR-0008):
`{"version": 1, "source": "captions" | "asr", "language": "en", "segments": [{start, end, text}]}`.
"""

from __future__ import annotations

import html
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

FORMAT_VERSION = 1
SOURCES = ("captions", "asr")


@dataclass(frozen=True)
class Segment:
    start: float
    end: float
    text: str


@dataclass(frozen=True)
class Track:
    """A caption track that yt-dlp can download: `lang` is the key in the info JSON."""

    lang: str
    manual: bool

    @property
    def language(self) -> str:
        """The language label of the transcript: `en-US` and `en-orig` give `en`."""
        return re.split(r"[-_]", self.lang, maxsplit=1)[0].lower()


def _is_english(lang: str) -> bool:
    return lang == "en" or lang.startswith(("en-", "en_"))


def _has_files(entries: Any) -> bool:
    return isinstance(entries, list) and any(isinstance(e, Mapping) for e in entries)


def pick_track(info: Mapping[str, Any]) -> Track | None:
    """English captions of the video itself, or None (then the speech path runs).

    Order: a manual English track; the original automatic English track (`en-orig`); the plain `en`
    automatic track when it is not a machine translation. yt-dlp lists translations next to the
    original (`en-de`, or `en` with `tlang=` for a video in another language), and a glob such as
    `en.*` would download them, so the choice comes from the track list and not from the glob.
    """
    manual = info.get("subtitles") or {}
    names = sorted(k for k, v in manual.items() if _is_english(k) and _has_files(v))
    if names:
        return Track("en" if "en" in names else names[0], manual=True)
    auto = info.get("automatic_captions") or {}
    if _has_files(auto.get("en-orig")):
        return Track("en-orig", manual=False)
    plain = auto.get("en")
    if _has_files(plain) and not any("tlang=" in str(e.get("url", "")) for e in plain):
        return Track("en", manual=False)
    return None


_TIME = r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})"
_TIMING = re.compile(rf"^\s*{_TIME}\s*-->\s*{_TIME}(?:\s.*)?$")
_TAG = re.compile(r"<[^>]*>")
_SPACE = re.compile(r"\s+")


def _seconds(h: str | None, m: str, s: str, ms: str) -> float:
    return int(h or 0) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000


def _clean(line: str) -> str:
    return _SPACE.sub(" ", html.unescape(_TAG.sub("", line)).replace("\xa0", " ")).strip()


def _cues(text: str) -> list[tuple[float, float, list[str]]]:
    """(start, end, cleaned non-empty lines) for each cue of a WebVTT or SRT file."""
    cues: list[tuple[float, float, list[str]]] = []
    current: tuple[float, float, list[str]] | None = None
    for raw in text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        timing = _TIMING.match(raw)
        if timing:
            g = timing.groups()
            current = (_seconds(*g[0:4]), _seconds(*g[4:8]), [])
            cues.append(current)
        elif raw == "":
            current = None
        elif current is not None:
            line = _clean(raw)
            if line:
                current[2].append(line)
    return cues


def parse_captions(text: str, *, rolling: bool) -> list[Segment]:
    """Segments of a WebVTT or SRT file.

    `rolling`: automatic captions that repeat the lines of the last cue in the next one (YouTube
    shows two lines and moves the new one up). A line that the previous cue showed extends its
    segment and is not repeated."""
    raw: list[list[Any]] = []
    previous: list[str] = []
    for start, end, lines in _cues(text):
        if not rolling:
            if lines:
                raw.append([start, end, " ".join(lines)])
            continue
        fresh = []
        for line in lines:
            seen = (
                next((r for r in reversed(raw) if r[2] == line), None) if line in previous else None
            )
            if seen is not None:
                seen[1] = max(seen[1], end)
            else:
                fresh.append(line)
        if fresh:
            raw.append([start, end, " ".join(fresh)])
        previous = lines
    raw.sort(key=lambda r: r[0])
    segments: list[Segment] = []
    for i, (start, end, line) in enumerate(raw):
        if i + 1 < len(raw) and raw[i + 1][0] < end:
            end = raw[i + 1][0]
        segments.append(Segment(start, max(end, start), line))
    return segments


def plain_text(segments: list[Segment]) -> str:
    return " ".join(s.text for s in segments)


def document(source: str, language: str, segments: list[Segment]) -> bytes:
    """The `transcript` asset: UTF-8 JSON."""
    if source not in SOURCES:
        raise ValueError(f"source is one of {', '.join(SOURCES)}")
    body = {
        "version": FORMAT_VERSION,
        "source": source,
        "language": language,
        "segments": [
            {"start": round(s.start, 3), "end": round(s.end, 3), "text": s.text} for s in segments
        ],
    }
    return json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()

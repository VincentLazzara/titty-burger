"""Hybrid logical clock (02 §6), UUIDv7 ids and small time helpers."""

from __future__ import annotations

import os
import threading
import time
import uuid
from datetime import UTC, datetime


def fmt(ms: int, counter: int, device: str) -> str:
    return f"{ms:015d}:{counter:05d}:{device}"


def parse(version: str) -> tuple[int, int, str]:
    ms, counter, device = version.split(":", 2)
    return int(ms), int(counter), device


def newer(a: str | None, b: str | None) -> bool:
    """a wins against b. Versions compare as strings (COLLATE "C"); a missing version loses."""
    if a is None:
        return False
    return b is None or a > b


def iso(ms: int) -> str:
    return (
        datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"
    )


def parse_iso_ms(value: str) -> int:
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)


class HLC:
    """One device's clock. tick() makes a version; receive() is the HLC receive rule."""

    def __init__(self, device_id: str, last_ms: int = 0, counter: int = 0):
        self.device_id = device_id
        self.last_ms = last_ms
        self.counter = counter

    def tick(self, now_ms: int) -> str:
        if now_ms > self.last_ms:
            self.last_ms, self.counter = now_ms, 0
        else:
            self.counter += 1
            if self.counter > 99999:
                self.last_ms, self.counter = self.last_ms + 1, 0
        return fmt(self.last_ms, self.counter, self.device_id)

    def receive(self, ms: int, counter: int = 0) -> None:
        if (ms, counter) > (self.last_ms, self.counter):
            self.last_ms, self.counter = ms, counter

    def receive_version(self, version: str) -> None:
        ms, counter, _ = parse(version)
        self.receive(ms, counter)


_lock = threading.Lock()
_last = [0, 0]


def uuid7() -> str:
    """A UUIDv7 (RFC 9562). Ids from one process increase: rand_a holds a counter within one ms."""
    with _lock:
        ms = time.time_ns() // 1_000_000
        if ms <= _last[0]:
            ms, seq = _last[0], _last[1] + 1
            if seq > 0xFFF:
                ms, seq = ms + 1, 0
        else:
            seq = 0
        _last[0], _last[1] = ms, seq
    rand_b = int.from_bytes(os.urandom(8)) & ((1 << 62) - 1)
    value = (ms << 80) | (0x7 << 76) | (seq << 64) | (0b10 << 62) | rand_b
    return str(uuid.UUID(int=value))

"""Helpers shared by the polish tests."""

import asyncio
import math
import time

import numpy as np
from saver_worker.main import Config


def config(stack, *queues: str, **kw) -> Config:
    defaults = dict(
        supabase_url=stack.url,
        service_role_key=stack.service_key,
        queues=queues,
        concurrency=2,
        vt_seconds=60,
        heartbeat_seconds=1.0,
        poll_seconds=0.2,
        poll_max_seconds=0.5,
        metrics_seconds=60,
        shutdown_grace_seconds=5,
    )
    return Config(**{**defaults, **kw})


async def eventually(check, timeout: float = 20.0):
    deadline = time.monotonic() + timeout
    while True:
        value = check()
        if value:
            return value
        if time.monotonic() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.2)


def expected_side(truth: np.ndarray, padding_pct: float) -> int:
    """The canvas side for a subject: its longer edge plus `padding_pct` on each side."""
    extent = np.argwhere(truth).max(axis=0) - np.argwhere(truth).min(axis=0) + 1
    return math.ceil(int(extent.max()) / (1 - 2 * padding_pct / 100) - 1e-9)

"""Handler registry: job kind -> handler.

Handlers: polish (WP-3.5), archive (WP-4.1), transcribe (WP-4.3) and the maintenance kinds mirror,
storage_gc and purge_account (WP-5.3) are registered in `default_registry`.
"""

from __future__ import annotations

import os
from collections.abc import Mapping

from ..jobs import QUEUE_KINDS, Handler


class Registry:
    def __init__(self) -> None:
        self._handlers: dict[str, Handler] = {}

    def register(self, kind: str, handler: Handler) -> None:
        if not any(kind in kinds for kinds in QUEUE_KINDS.values()):
            raise ValueError(f"unknown job kind {kind!r}")
        if kind in self._handlers:
            raise ValueError(f"a handler for {kind!r} is already registered")
        self._handlers[kind] = handler

    def get(self, kind: str) -> Handler | None:
        return self._handlers.get(kind)

    def kinds(self) -> list[str]:
        return sorted(self._handlers)

    def queues(self) -> list[str]:
        """The queues that carry at least one registered kind."""
        return [q for q, kinds in QUEUE_KINDS.items() if any(k in self._handlers for k in kinds)]


def default_registry(env: Mapping[str, str] | None = None) -> Registry:
    """The handlers of this worker. `env` carries the handlers' settings (default: os.environ)."""
    from .archive import make_handler as archive_handler
    from .maintenance import (
        MirrorSettings,
        make_mirror_handler,
        make_purge_handler,
        make_storage_gc_handler,
    )
    from .polish import PolishSettings
    from .polish import make_handler as polish_handler
    from .transcribe import TranscribeSettings
    from .transcribe import make_handler as transcribe_handler

    registry = Registry()
    settings = PolishSettings.from_env(os.environ if env is None else env)
    registry.register("polish", polish_handler(settings))
    registry.register("archive", archive_handler())
    registry.register(
        "transcribe",
        transcribe_handler(TranscribeSettings.from_env(os.environ if env is None else env)),
    )
    registry.register(
        "mirror", make_mirror_handler(MirrorSettings.from_env(os.environ if env is None else env))
    )
    registry.register("storage_gc", make_storage_gc_handler())
    registry.register("purge_account", make_purge_handler())
    return registry

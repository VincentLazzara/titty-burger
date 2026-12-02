"""Realtime listener (02 §4): joins the private topic 'user:<uid>' and collects 'changes'
broadcasts.

The wire message is a Phoenix 'broadcast' whose payload is {event: 'changes', payload: {seq, id}}.
realtime.send adds 'id'; clients read only seq.
"""

from __future__ import annotations

import json
import threading
import time

from websockets.sync.client import connect

from .stack import Stack


class JoinRefused(Exception):
    pass


class Listener:
    def __init__(self, stack: Stack, user_id: str, access_token: str, topic: str | None = None):
        self.topic = topic or f"user:{user_id}"
        self.seqs: list[int] = []
        self._cond = threading.Condition()
        url = stack.url.replace("http", "ws", 1)
        self._ws = connect(
            f"{url}/realtime/v1/websocket?apikey={stack.anon_key}&vsn=1.0.0", legacy=True
        )
        self._ws.send(
            json.dumps(
                {
                    "topic": f"realtime:{self.topic}",
                    "event": "phx_join",
                    "payload": {
                        "config": {
                            "broadcast": {"self": False, "ack": False},
                            "presence": {"key": ""},
                            "postgres_changes": [],
                            "private": True,
                        },
                        "access_token": access_token,
                    },
                    "ref": "1",
                    "join_ref": "1",
                }
            )
        )
        reply = self._next(timeout=10)
        while reply.get("event") != "phx_reply" or reply.get("ref") != "1":
            reply = self._next(timeout=10)
        if reply["payload"]["status"] != "ok":
            self._ws.close()
            raise JoinRefused(reply["payload"].get("response"))
        self._stop = False
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _next(self, timeout: float) -> dict:
        return json.loads(self._ws.recv(timeout=timeout))

    def _run(self) -> None:
        last_beat = time.monotonic()
        while not self._stop:
            if time.monotonic() - last_beat > 20:
                self._ws.send(
                    json.dumps(
                        {"topic": "phoenix", "event": "heartbeat", "payload": {}, "ref": "hb"}
                    )
                )
                last_beat = time.monotonic()
            try:
                msg = self._next(timeout=0.2)
            except TimeoutError:
                continue
            except Exception:
                return
            payload = msg.get("payload") or {}
            if msg.get("event") == "broadcast" and payload.get("event") == "changes":
                with self._cond:
                    self.seqs.append(int(payload["payload"]["seq"]))
                    self._cond.notify_all()

    def wait_for(self, predicate, timeout: float) -> bool:
        """Waits until predicate(seqs) is true. Returns False on timeout."""
        with self._cond:
            return self._cond.wait_for(lambda: predicate(self.seqs), timeout=timeout)

    def close(self) -> None:
        self._stop = True
        self._thread.join(timeout=2)
        self._ws.close()

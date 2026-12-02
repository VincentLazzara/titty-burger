#!/usr/bin/env python3
"""Spike S3 upload receiver. Accepts PUT /<asset id>, streams the body to received/ and checks X-Sha256.

  python3 put_receiver.py [--port 8099] [--throttle-kbps 200]

Use --throttle-kbps to make a large upload last long enough to kill the extension or the app during it.
Prints one line per finished upload: id, bytes, sha256 check, seconds. A broken connection prints "aborted".
"""

from __future__ import annotations

import argparse
import hashlib
import socket
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

OUT = Path(__file__).resolve().parent / "received"
CHUNK = 64 * 1024


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    throttle_kbps = 0

    def do_PUT(self) -> None:
        name = self.path.strip("/").split("/")[-1] or "unnamed"
        want = self.headers.get("X-Sha256", "")
        length = int(self.headers.get("Content-Length", "0"))
        OUT.mkdir(exist_ok=True)
        digest = hashlib.sha256()
        got = 0
        started = time.time()
        try:
            with (OUT / name).open("wb") as f:
                while got < length:
                    data = self.rfile.read(min(CHUNK, length - got))
                    if not data:
                        raise ConnectionError("client closed the connection")
                    f.write(data)
                    digest.update(data)
                    got += len(data)
                    if self.throttle_kbps:
                        time.sleep(len(data) / (self.throttle_kbps * 1024))
        except (TimeoutError, ConnectionError) as e:
            print(
                f"{name[:8]}  aborted at {got}/{length} bytes after {time.time() - started:.1f}s ({e})",
                flush=True,
            )
            self.close_connection = True
            return
        ok = "MATCH" if digest.hexdigest() == want else "MISMATCH"
        print(f"{name[:8]}  {got} bytes  sha256 {ok}  {time.time() - started:.1f}s", flush=True)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        print("ping from", self.client_address[0], flush=True)
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"ok")

    def log_message(self, *args) -> None:
        pass


def main() -> None:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--port", type=int, default=8099)
    p.add_argument("--throttle-kbps", type=int, default=0)
    args = p.parse_args()
    Handler.throttle_kbps = args.throttle_kbps
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))
        ip = probe.getsockname()[0]
    except OSError:
        ip = "<mac ip>"
    finally:
        probe.close()
    print(
        f"Listening on 0.0.0.0:{args.port}. Receiver base URL for the app: http://{ip}:{args.port}",
        flush=True,
    )
    ThreadingHTTPServer(("0.0.0.0", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()

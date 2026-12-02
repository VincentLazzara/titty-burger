#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==12.3.0"]
# ///
"""Fixture page for the M1 acceptance run (docs/ops/m1-acceptance.md).

  uv run --script scripts/m1_fixture_server.py [--page-port 8100] [--image-port 8101]

Two servers on all interfaces. The page server (8100) serves the page. The image server (8101) serves the
images with no CORS headers, so the images are cross-origin for the page and for the extension. Images are
made once into ~/.cache/saver-m1/ and keep the same bytes between runs, so the printed SHA-256 values stay
valid. --salt N makes new bytes for a repeat run. Open the page from the Mac that runs Firefox at http://localhost:8100/ (images then come from
http://127.0.0.1:8101/). Other devices use the LAN address printed at start.
"""

from __future__ import annotations

import argparse
import hashlib
import random
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

CACHE_ROOT = Path.home() / ".cache" / "saver-m1"
CACHE = CACHE_ROOT
# Distinct bytes per image: the same bytes saved twice in one account share one Storage object,
# and the second upload would end at once.
NAMES = ["small-1.jpg", "small-2.jpg", "large-1.png", "large-2.png", "large-3.png", "large-4.png"]
TYPES = {"jpg": "image/jpeg", "png": "image/png"}
FILES = {n: n for n in NAMES}


def make_images(salt: int) -> dict[str, dict]:
    global CACHE
    CACHE = CACHE_ROOT / f"salt-{salt}"
    CACHE.mkdir(parents=True, exist_ok=True)
    font = ImageFont.load_default(size=160)
    for name in NAMES:
        path = CACHE / name
        number = int(name.split("-")[1].split(".")[0])
        label = f"M1 {name.split('-')[0].upper()} {number + 10 * salt}"
        if path.exists():
            continue
        if name.startswith("small"):
            img = Image.new("RGB", (1600, 1000))
            d = ImageDraw.Draw(img)
            for y in range(1000):
                d.line(
                    [(0, y), (1600, y)],
                    fill=(40 + y // 8 + 30 * number, 90 + 40 * salt % 120, 200 - y // 8),
                )
            d.text((80, 360), label, fill="white", font=font)
            img.save(path, quality=90)
        else:
            side = 3000
            rng = random.Random(20261005 + number + 1000 * salt)
            img = Image.frombytes("RGB", (side, side), rng.randbytes(side * side * 3))
            d = ImageDraw.Draw(img)
            d.rectangle([0, 1100, side, 1900], fill=(20, 20, 20))
            d.text((200, 1200), label, fill="white", font=font)
            img.save(path, compress_level=1)
    info = {}
    for name in NAMES:
        data = (CACHE / name).read_bytes()
        with Image.open(CACHE / name) as im:
            size = im.size
        info[name] = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "size": size}
    return info


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))
        return s.getsockname()[0]
    except OSError:
        return "<mac ip>"
    finally:
        s.close()


def page_html(host: str, image_port: int, info: dict[str, dict]) -> bytes:
    image_host = {"localhost": "127.0.0.1", "127.0.0.1": "localhost"}.get(host, host)
    base = f"http://{image_host}:{image_port}"
    rows = "".join(
        f"<h2>{name}</h2><p>{i['size'][0]} x {i['size'][1]}, {i['bytes']} bytes, sha256 {i['sha256'][:16]}...</p>"
        f'<img src="{base}/{name}" alt="{name}" style="max-width:320px">'
        for name, i in info.items()
    )
    return (
        "<!doctype html><html lang=en><head><meta charset=utf-8><title>M1 fixture page</title></head>"
        f"<body><h1>M1 fixture page</h1><p>Images come from {base} (another origin, no CORS headers).</p>{rows}</body></html>"
    ).encode()


def serve(port: int, handler: type[BaseHTTPRequestHandler]) -> None:
    ThreadingHTTPServer(("0.0.0.0", port), handler).serve_forever()


def main() -> None:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--page-port", type=int, default=8100)
    p.add_argument("--image-port", type=int, default=8101)
    p.add_argument("--salt", type=int, default=0, help="new image bytes for a repeat run")
    args = p.parse_args()
    info = make_images(args.salt)

    class Page(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            host = (self.headers.get("Host") or "localhost").split(":")[0]
            body = page_html(host, args.image_port, info)
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a) -> None:
            pass

    class Images(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            name = self.path.strip("/").split("?")[0]
            if name not in FILES:
                self.send_error(404)
                return
            data = (CACHE / name).read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", TYPES[name.rsplit(".", 1)[1]])
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            print(f"served {name} to {self.client_address[0]}", flush=True)

        def log_message(self, *a) -> None:
            pass

    ip = lan_ip()
    print("Fixture images (record these for the run):", flush=True)
    for name, i in info.items():
        print(
            f"  {name}: {i['size'][0]}x{i['size'][1]}  {i['bytes']} bytes  sha256 {i['sha256']}",
            flush=True,
        )
    print(f"\nMac running Firefox: http://localhost:{args.page_port}/", flush=True)
    print(f"Other devices:        http://{ip}:{args.page_port}/", flush=True)
    threading.Thread(target=serve, args=(args.image_port, Images), daemon=True).start()
    serve(args.page_port, Page)


if __name__ == "__main__":
    main()

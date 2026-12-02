"""Download the S6 benchmark images from Wikimedia Commons and record licence data.

Every image in manifest.json must be CC0 or public domain on its Commons page. The script
checks that, downloads the file (a 1920 px Commons thumbnail when the original is wider),
scales it to the manifest long edge and writes images/<id>.jpg and sources.json. Uses curl
because the sandbox TLS chain breaks urllib. Commons returns HTTP 429 for bursts of full-size
downloads, so the script paces its requests and retries throttled files in later rounds.
"""

import hashlib
import html
import io
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).parent
API = "https://commons.wikimedia.org/w/api.php"
CACHE = ROOT / ".cache"
PACE_S = 30
THUMB_PX = 1920
UA = "saver-spike-s6/0.1 (cutout benchmark; not shipped)"


def curl(url: str, attempts: int = 12) -> bytes:
    """GET with retries. Honors Retry-After on HTTP 429."""
    with tempfile.NamedTemporaryFile() as body:
        for attempt in range(attempts):
            run = subprocess.run(
                ["curl", "-sS", "-g", "-L", "-m", "180", "-A", UA, "-o", body.name,
                 "-w", "%{http_code} %header{retry-after}", url],
                capture_output=True,
                text=True,
            )
            status, _, retry_after = run.stdout.partition(" ")
            if run.returncode == 0 and status == "200":
                return Path(body.name).read_bytes()
            if attempt == attempts - 1:
                break
            floor = 60 * (attempt + 1) if status == "429" else 5 * (attempt + 1)
            time.sleep(max(floor, int(retry_after) + 1 if retry_after.strip().isdigit() else 0))
    raise RuntimeError(f"download failed: {url}")


def strip_tags(value: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", value)).strip()


def image_info(title: str) -> dict:
    query = {
        "action": "query",
        "titles": title,
        "prop": "imageinfo",
        "iiprop": "url|size|sha1|extmetadata|mime",
        "iiurlwidth": THUMB_PX,
        "format": "json",
    }
    data = json.loads(curl(API + "?" + urllib.parse.urlencode(query)))
    page = next(iter(data["query"]["pages"].values()))
    if "imageinfo" not in page:
        raise SystemExit(f"missing on Commons: {title}")
    return page["imageinfo"][0] | {"pageurl_title": page["title"]}


def fetch_source(info: dict) -> bytes | None:
    """Return the file bytes, or None while Commons throttles the request.

    Commons throttles full-size downloads hard. Files wider than THUMB_PX come from a Commons
    thumbnail of that width; smaller files come as the original.
    """
    big = info["width"] > THUMB_PX
    url = info["thumburl"] if big else info["url"]
    cached = CACHE / (info["sha1"] + (f"-{THUMB_PX}" if big else ""))
    if not cached.exists():
        try:
            cached.write_bytes(curl(url, attempts=1))
        except RuntimeError:
            time.sleep(PACE_S)
            return None
        time.sleep(PACE_S)
    return cached.read_bytes()


def main() -> None:
    manifest = json.loads((ROOT / "manifest.json").read_text())
    long_edge = manifest["long_edge_px"]
    out_dir = ROOT / "images"
    out_dir.mkdir(exist_ok=True)
    CACHE.mkdir(exist_ok=True)
    done = {}
    for round_number in range(12):
        pending = [e for e in manifest["images"] if e["id"] not in done]
        if not pending:
            break
        if round_number:
            print(f"{len(pending)} throttled, waiting 180 s", flush=True)
            time.sleep(180)
        for entry in pending:
            info = image_info(entry["title"])
            meta = info["extmetadata"]
            licence = meta.get("LicenseShortName", {}).get("value", "")
            if licence not in manifest["allowed_licenses"]:
                raise SystemExit(f"licence not allowed for {entry['title']}: {licence!r}")
            original = fetch_source(info)
            if original is None:
                continue
            if info["width"] <= THUMB_PX and hashlib.sha1(original).hexdigest() != info["sha1"]:
                raise SystemExit(f"sha1 mismatch for {entry['title']}")
            image = ImageOps.exif_transpose(Image.open(io.BytesIO(original))).convert("RGB")
            scale = long_edge / max(image.size)
            if scale < 1:
                image = image.resize(
                    (round(image.width * scale), round(image.height * scale)),
                    Image.Resampling.LANCZOS,
                )
            image.save(out_dir / f"{entry['id']}.jpg", quality=92)
            done[entry["id"]] = (entry, info, licence, image.size)
            print(entry["id"], licence, image.size, flush=True)
    missing = [e["id"] for e in manifest["images"] if e["id"] not in done]
    if missing:
        raise SystemExit(f"not downloaded: {missing}")
    sources = []
    for entry in manifest["images"]:
        entry, info, licence, size = done[entry["id"]]
        meta = info["extmetadata"]
        sources.append(
            entry
            | {
                "page_url": "https://commons.wikimedia.org/wiki/"
                + urllib.parse.quote(info["pageurl_title"].replace(" ", "_")),
                "licence": licence,
                "author": strip_tags(meta.get("Artist", {}).get("value", "")),
                "credit": strip_tags(meta.get("Credit", {}).get("value", "")),
                "original_px": [info["width"], info["height"]],
                "original_sha1": info["sha1"],
                "fetched": f"thumbnail {THUMB_PX}px" if info["width"] > THUMB_PX else "original",
                "benchmark_px": list(size),
            }
        )
    (ROOT / "sources.json").write_text(json.dumps(sources, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    sys.exit(main())

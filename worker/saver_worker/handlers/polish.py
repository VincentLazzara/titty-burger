"""The polish handler: a catalog cut-out of the cover original (docs/dev-plan/13, WP-3.5).

Steps: download the cover, decode, flat-image check, segment with rembg (explicit model), area
check, matte cleanup, crop to the subject, place on a light backdrop with a grounded shadow, encode
PNG, upload to `derived`. The original is never written. Subject pixels are copied unchanged; only
the alpha along the edge is feathered. The canvas is square and sized from the subject, so the
subject is not resampled unless the canvas would pass MAX_SIDE.

Settings (environment): POLISH_MODEL, POLISH_THREADS, POLISH_LEAN. Per-item values come from
`job.params` (`padding_pct`, `shadow`). Run `python -m saver_worker.handlers.polish IMAGE...` to
time the pipeline and read its memory on a machine.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import logging
import math
import os
import resource
import sys
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageOps
from scipy import ndimage

from ..jobs import ConfigError, JobContext, JobError, RpcError, log_event
from ..storage import IntegrityError, output_asset

DEFAULT_MODEL = "birefnet-general-lite"
# Measured models and the container RAM (GiB) that they need with the default session options (S6).
# `bria-rmbg` is not listed: its weights are for non-commercial use only.
MODELS = {"birefnet-general-lite": 16, "isnet-general-use": 4}
DEFAULT_THREADS = 4

BACKDROP = (244, 244, 244)
DEFAULT_PADDING_PCT = 12.0
MAX_PADDING_PCT = 30.0
# Opacity of the tight and the wide shadow ellipse.
SHADOWS = {"none": (0.0, 0.0), "soft": (0.35, 0.15), "strong": (0.55, 0.25)}
MAX_SIDE = 3072
MAX_SOURCE_BYTES = 40 * 2**20
MAX_SOURCE_PIXELS = 64_000_000
MAX_ICC_BYTES = 256 * 2**10

SUBJECT_ALPHA = 127
MIN_STD = 3.0  # luminance spread (0 to 255) under which the source counts as blank
MIN_AREA, MAX_AREA = 0.05, 0.95
HOLE_FRACTION = 0.003  # a hole inside the subject, as a share of the subject, that is filled
PART_FRACTION = 0.02  # a part, as a share of the largest part, under which it is dropped
FEATHER_PX = 2.0
FEATHER_SIGMA = FEATHER_PX / 2.563  # 10% to 90% edge width of a Gaussian is 2.563 sigma
FOOTPRINT_ROWS = 0.06  # the lowest rows of the subject (share of its height) that touch the ground
# Width (share of the footprint), half height and blur (share of the canvas) of each shadow ellipse.
SHADOW_SHAPES = ((0.9, 0.012, 0.008), (1.0, 0.03, 0.02))

MASK_MESSAGE = "Couldn't isolate the item"
READ_MESSAGE = "The cover image could not be read."
LOAD_MESSAGE = "The cut-out model could not be loaded."
DOWNLOAD_MESSAGE = "The cover image could not be downloaded."

Segmenter = Callable[[Image.Image], np.ndarray]


@dataclass(frozen=True)
class PolishSettings:
    model: str = DEFAULT_MODEL
    threads: int = DEFAULT_THREADS  # 0: the ONNX Runtime default (all cores)
    lean: str = "auto"  # auto: lean when the container has less RAM than the model needs

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> PolishSettings:
        model = env.get("POLISH_MODEL", "").strip() or DEFAULT_MODEL
        if model not in MODELS:
            raise ConfigError(f"POLISH_MODEL must be one of: {', '.join(MODELS)}")
        raw = env.get("POLISH_THREADS", "").strip()
        try:
            threads = int(raw) if raw else DEFAULT_THREADS
        except ValueError:
            raise ConfigError("POLISH_THREADS must be a whole number") from None
        if not 0 <= threads <= 256:
            raise ConfigError("POLISH_THREADS must be between 0 and 256")
        lean = env.get("POLISH_LEAN", "").strip().lower() or "auto"
        if lean not in ("auto", "on", "off"):
            raise ConfigError("POLISH_LEAN is auto, on or off")
        return cls(model, threads, lean)


@dataclass(frozen=True)
class PolishParams:
    """Per-item values from `product_details.polish_params` (`use_original` never reaches a job)."""

    padding_pct: float = DEFAULT_PADDING_PCT  # margin on each side, as a percent of the canvas
    shadow: str = "soft"

    @classmethod
    def from_job(cls, params: Mapping[str, Any]) -> PolishParams:
        padding = params.get("padding_pct")
        if isinstance(padding, bool) or not isinstance(padding, int | float):
            padding = DEFAULT_PADDING_PCT
        padding = float(padding) if math.isfinite(padding) else DEFAULT_PADDING_PCT
        shadow = params.get("shadow")
        if shadow is False:
            shadow = "none"
        if shadow not in SHADOWS:
            shadow = "soft"
        return cls(min(max(padding, 0.0), MAX_PADDING_PCT), shadow)


def container_memory_limit() -> int | None:
    """The cgroup memory limit in bytes, or None when there is none (or this is not Linux)."""
    for path in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            raw = Path(path).read_text().strip()
        except OSError:
            continue
        if raw.isdigit() and int(raw) < 1 << 60:
            return int(raw)
    return None


def use_lean(settings: PolishSettings, memory_limit: int | None) -> bool:
    """Arena and memory pattern off (S6: about 20% less memory, up to 21% more time)."""
    if settings.lean != "auto":
        return settings.lean == "on"
    return memory_limit is not None and memory_limit < MODELS[settings.model] * 2**30


class RembgSegmenter:
    """One rembg session per process, loaded on first use. Returns the model mask as uint8."""

    def __init__(self, settings: PolishSettings, memory_limit: int | None = None) -> None:
        self.settings = settings
        self.lean = use_lean(settings, memory_limit)
        self._session: Any = None

    def _load(self) -> Any:
        import onnxruntime
        import rembg

        started = time.monotonic()
        onnxruntime.set_default_logger_severity(3)
        options = onnxruntime.SessionOptions()
        options.log_severity_level = 3
        options.intra_op_num_threads = self.settings.threads
        if self.lean:
            options.enable_cpu_mem_arena = False
            options.enable_mem_pattern = False
        session = rembg.new_session(
            self.settings.model, sess_opts=options, providers=["CPUExecutionProvider"]
        )
        log_event(
            logging.INFO,
            "polish_model_loaded",
            model=self.settings.model,
            threads=self.settings.threads,
            lean=self.lean,
            seconds=round(time.monotonic() - started, 2),
        )
        return session

    def __call__(self, image: Image.Image) -> np.ndarray:
        import rembg

        if self._session is None:
            try:
                self._session = self._load()
            except Exception as e:
                log_event(logging.ERROR, "polish_model_load_failed", error_type=type(e).__name__)
                raise JobError(LOAD_MESSAGE, retryable=True, code="model_load") from e
        mask = rembg.remove(image, session=self._session, only_mask=True)
        return np.asarray(mask.convert("L"))


def decode(data: bytes) -> tuple[Image.Image, bytes | None]:
    """The cover as an upright RGB image (transparency flattened on white) and its ICC profile."""
    try:
        with Image.open(io.BytesIO(data)) as source:
            if source.width * source.height > MAX_SOURCE_PIXELS:
                raise JobError("The cover image is too large.", retryable=False, code="too_large")
            source.load()
            icc = source.info.get("icc_profile") if source.mode in ("RGB", "RGBA") else None
            image = ImageOps.exif_transpose(source)
            if image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info:
                flat = Image.new("RGBA", image.size, (255, 255, 255, 255))
                flat.alpha_composite(image.convert("RGBA"))
                image = flat
            rgb = image.convert("RGB")
    except JobError:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as e:
        raise JobError(READ_MESSAGE, retryable=False, code="decode_failed") from e
    return rgb, icc if icc and len(icc) <= MAX_ICC_BYTES else None


def is_flat(image: Image.Image) -> bool:
    """True for a blank or single-color image. The model still returns a mask for one (S6), so
    the area check cannot catch it."""
    small = image.convert("L")
    small.thumbnail((256, 256))
    return float(np.asarray(small).std()) < MIN_STD


def prepare(data: bytes) -> tuple[Image.Image, bytes | None]:
    """decode, then refuse a flat image before the model runs."""
    image, icc = decode(data)
    if is_flat(image):
        raise JobError(MASK_MESSAGE, retryable=False, code="blank_image")
    return image, icc


def clean_mask(alpha: np.ndarray) -> np.ndarray:
    """The subject mask: threshold, fill small holes, drop parts that are small next to the largest.

    Not "keep the largest part": that deletes one shoe of a pair."""
    subject = alpha > SUBJECT_ALPHA
    if not subject.any():
        return subject
    holes = ndimage.binary_fill_holes(subject) & ~subject
    if holes.any():
        labels, _ = ndimage.label(holes)
        sizes = np.bincount(labels.ravel())
        small = sizes <= HOLE_FRACTION * subject.sum()
        small[0] = False
        subject |= small[labels]
    labels, _ = ndimage.label(subject, structure=np.ones((3, 3), bool))
    sizes = np.bincount(labels.ravel())
    sizes[0] = 0
    keep = sizes >= PART_FRACTION * sizes.max()
    keep[0] = False
    return keep[labels]


@dataclass(frozen=True)
class Composite:
    image: Image.Image  # RGB, side x side
    side: int
    box: tuple[int, int, int, int]  # the subject in the canvas: x0, y0, x1, y1 (exclusive)
    scale: float  # 1.0 unless the canvas hit MAX_SIDE


def shadow_layer(
    side: int, box: tuple[int, int, int, int], alpha: np.ndarray, kind: str
) -> np.ndarray | None:
    """Shadow opacity per canvas pixel: a tight and a wide blurred ellipse under the part of the
    subject that touches the ground."""
    x0, _, _, y1 = box
    band = alpha[-max(1, round(FOOTPRINT_ROWS * alpha.shape[0])) :] > 0.5
    columns = np.flatnonzero(band.any(axis=0))
    left, right = (columns[0], columns[-1] + 1) if columns.size else (0, alpha.shape[1])
    shadow = np.zeros((side, side), np.float32)
    for (width, half_height, blur), opacity in zip(SHADOW_SHAPES, SHADOWS[kind], strict=True):
        if opacity == 0.0:
            return None
        half_w, half_h = width * (right - left) / 2, half_height * side
        cx, cy = x0 + (left + right) / 2, y1 - half_h * 0.3
        ellipse = Image.new("L", (side, side), 0)
        box_xy = [cx - half_w, cy - half_h, cx + half_w, cy + half_h]
        ImageDraw.Draw(ellipse).ellipse(box_xy, fill=255)
        layer = ndimage.gaussian_filter(
            np.asarray(ellipse, np.float32) / 255, blur * side, mode="constant"
        )
        shadow = 1 - (1 - shadow) * (1 - layer * opacity)
    return shadow


def compose(rgb: np.ndarray, subject: np.ndarray, params: PolishParams) -> Composite:
    """Crops to the subject and places it on a square backdrop, `padding_pct` from each side of the
    longer axis. Pixels inside the edge band are copied as they are."""
    rows, cols = np.flatnonzero(subject.any(axis=1)), np.flatnonzero(subject.any(axis=0))
    top, bottom, left, right = rows[0], rows[-1] + 1, cols[0], cols[-1] + 1
    crop, mask = rgb[top:bottom, left:right], subject[top:bottom, left:right]
    height, width = mask.shape
    margin = params.padding_pct / 100
    side = math.ceil(max(height, width) / (1 - 2 * margin) - 1e-9)
    scale = 1.0
    if side > MAX_SIDE:
        scale = MAX_SIDE * (1 - 2 * margin) / max(height, width)
        side = MAX_SIDE
        size = (max(1, round(width * scale)), max(1, round(height * scale)))
        crop = np.asarray(Image.fromarray(crop).resize(size, Image.Resampling.LANCZOS))
        mask = np.asarray(
            Image.fromarray(mask.view(np.uint8) * 255).resize(size, Image.Resampling.BILINEAR)
        )
        mask = mask / 255
        height, width = mask.shape
    alpha = ndimage.gaussian_filter(mask.astype(np.float32), FEATHER_SIGMA, mode="constant")
    x0, y0 = (side - width) // 2, (side - height) // 2
    box = (x0, y0, x0 + width, y0 + height)

    canvas = np.empty((side, side, 3), np.float32)
    canvas[:] = BACKDROP
    shadow = shadow_layer(side, box, alpha, params.shadow)
    if shadow is not None:
        canvas *= (1 - shadow)[..., None]
    region = canvas[y0 : y0 + height, x0 : x0 + width]
    a = alpha[..., None]
    region[:] = region * (1 - a) + crop.astype(np.float32) * a
    image = Image.fromarray(np.rint(canvas).astype(np.uint8), "RGB")
    return Composite(image, side, box, scale)


def encode_png(image: Image.Image, icc: bytes | None) -> bytes:
    out = io.BytesIO()
    image.save(out, "PNG", compress_level=6, icc_profile=icc)
    return out.getvalue()


@dataclass(frozen=True)
class Rendered:
    png: bytes
    side: int
    area: float  # the subject's share of the source image


def render(
    rgb: Image.Image, alpha: np.ndarray, params: PolishParams, icc: bytes | None
) -> Rendered:
    """Cleanup, area check, composition and encoding for a segmented source."""
    subject = clean_mask(alpha)
    area = float(subject.mean())
    if not MIN_AREA <= area <= MAX_AREA:
        raise JobError(MASK_MESSAGE, retryable=False, code="mask_guard")
    composite = compose(np.asarray(rgb), subject, params)
    return Rendered(encode_png(composite.image, icc), composite.side, area)


def process_peak_rss_mb() -> int:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(peak / (2**20 if sys.platform == "darwin" else 2**10))


class Polisher:
    """The handler for `polish` jobs."""

    def __init__(self, settings: PolishSettings, segment: Segmenter) -> None:
        self.settings = settings
        self._segment = segment
        self._serial = threading.Lock()  # one inference at a time (S6: memory)

    def _segment_serial(self, image: Image.Image) -> np.ndarray:
        with self._serial:
            return self._segment(image)

    @staticmethod
    def _stop_if_asked(ctx: JobContext) -> None:
        if ctx.stopping.is_set():
            raise asyncio.CancelledError

    async def __call__(self, ctx: JobContext) -> list[dict[str, Any]]:
        job = ctx.job
        params = PolishParams.from_job(job.params)
        assets = job.inputs.get("assets") or []
        if not assets:
            raise JobError("The job has no cover image.", retryable=False, code="no_input")
        cover = assets[0]
        if cover["bytes"] > MAX_SOURCE_BYTES:
            raise JobError("The cover image is too large.", retryable=False, code="too_large")
        try:
            data = await ctx.storage.download(
                cover["bucket"],
                cover["path"],
                sha256=cover["sha256"],
                expected_bytes=cover["bytes"],
            )
        except (RpcError, IntegrityError) as e:
            raise JobError(DOWNLOAD_MESSAGE, retryable=True, code="download_failed") from e

        timings: dict[str, float] = {}
        mark = time.monotonic()

        def lap(name: str) -> None:
            nonlocal mark
            now = time.monotonic()
            timings[name] = round(now - mark, 3)
            mark = now

        image, icc = await asyncio.to_thread(prepare, data)
        lap("decode")
        self._stop_if_asked(ctx)
        alpha = await asyncio.to_thread(self._segment_serial, image)
        lap("segment")
        self._stop_if_asked(ctx)
        rendered = await asyncio.to_thread(render, image, alpha, params, icc)
        lap("render")
        obj = await ctx.storage.upload_derived(job.user_id, rendered.png, "image/png")
        lap("upload")
        log_event(
            logging.INFO,
            "polish_done",
            **job.ids,
            model=self.settings.model,
            source_px=list(image.size),
            side=rendered.side,
            area=round(rendered.area, 3),
            out_bytes=obj.bytes,
            seconds=timings,
            process_peak_rss_mb=process_peak_rss_mb(),
        )
        return [
            output_asset(obj, "polished", "image/png", width=rendered.side, height=rendered.side)
        ]


def make_handler(settings: PolishSettings, memory_limit: int | None = None) -> Polisher:
    return Polisher(settings, RembgSegmenter(settings, memory_limit or container_memory_limit()))


def cli(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    """Times the pipeline on image files and prints one JSON line each (peak RSS is the process
    peak so far)."""
    parser = argparse.ArgumentParser(prog="python -m saver_worker.handlers.polish")
    parser.add_argument("images", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, help="write each result as OUT/<name>.png")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--padding-pct", type=float, default=DEFAULT_PADDING_PCT)
    parser.add_argument("--shadow", choices=sorted(SHADOWS), default="soft")
    args = parser.parse_args(argv)
    settings = PolishSettings.from_env(os.environ if env is None else env)
    segmenter = RembgSegmenter(settings, container_memory_limit())
    params = PolishParams.from_job({"padding_pct": args.padding_pct, "shadow": args.shadow})
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    for path in args.images:
        for _ in range(args.repeats):
            started = time.monotonic()
            line: dict[str, Any] = {"image": path.name, "model": settings.model}
            try:
                image, icc = prepare(path.read_bytes())
                line["source_px"] = list(image.size)
                mid = time.monotonic()
                alpha = segmenter(image)
                line["segment_s"] = round(time.monotonic() - mid, 2)
                rendered = render(image, alpha, params, icc)
                line.update(status="ok", side=rendered.side, area=round(rendered.area, 3))
                line["out_bytes"] = len(rendered.png)
                if args.out:
                    (args.out / f"{path.stem}.png").write_bytes(rendered.png)
            except JobError as e:
                line.update(status="failed", code=e.code)
            line["total_s"] = round(time.monotonic() - started, 2)
            line["lean"] = segmenter.lean
            line["process_peak_rss_mb"] = process_peak_rss_mb()
            print(json.dumps(line), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(cli())

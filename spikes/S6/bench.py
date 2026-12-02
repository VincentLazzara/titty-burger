"""S6 cut-out benchmark: rembg birefnet-general-lite versus isnet-general-use.

    python bench.py run [--threads 0 8 4] [--lean-threads 4] [--repeats 3]
                                                           time and memory, one subprocess per run
    python bench.py analyze                                tables from results/raw
    python bench.py sheets                                 contact sheets for visual grading

The worker loads one model, runs one discarded warm-up inference, then every image `repeats`
times. A sampler thread reads the RSS every 10 ms and keeps the maximum for each image.
`threads` 0 leaves OMP_NUM_THREADS unset (all cores). Variant `lean` turns the ORT CPU memory
arena and memory pattern off.
"""

import argparse
import csv
import json
from importlib import metadata
import os
import platform
import resource
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).parent
IMAGES = Path(os.environ.get("S6_IMAGES", ROOT / "images"))
RESULTS = Path(os.environ.get("S6_RESULTS", ROOT / "results"))
RAW = RESULTS / "raw"
MODELS = ["birefnet-general-lite", "isnet-general-use"]
GUARD_LOW, GUARD_HIGH = 0.05, 0.95
ALPHA_SUBJECT = 127


def percentile(values: list[float], pct: float) -> float:
    ordered = sorted(values)
    index = min(len(ordered) - 1, round(pct / 100 * (len(ordered) - 1)))
    return ordered[index]


class RssSampler(threading.Thread):
    def __init__(self, process) -> None:
        super().__init__(daemon=True)
        self.process = process
        self.peak = 0
        self.stop = False

    def reset(self) -> None:
        self.peak = self.process.memory_info().rss

    def run(self) -> None:
        while not self.stop:
            self.peak = max(self.peak, self.process.memory_info().rss)
            time.sleep(0.01)


def tag(model: str, threads: int, variant: str) -> str:
    return f"{model}-t{threads}" + ("" if variant == "default" else f"-{variant}")


def worker(model: str, threads: int, repeats: int, variant: str, save: bool) -> None:
    import numpy as np
    import onnxruntime
    import psutil
    import rembg
    from PIL import Image

    process = psutil.Process()
    load_start = os.getloadavg()
    sampler = RssSampler(process)
    sampler.reset()
    sampler.start()
    files = sorted(IMAGES.glob("*.jpg"))
    images = {f.stem: Image.open(f).convert("RGB") for f in files}
    rss_base = process.memory_info().rss

    started = time.perf_counter()
    options = onnxruntime.SessionOptions()
    if variant == "lean":
        options.enable_cpu_mem_arena = False
        options.enable_mem_pattern = False
    session = rembg.new_session(model, sess_opts=options)
    load_s = time.perf_counter() - started
    rss_loaded = process.memory_info().rss

    first = images[files[0].stem]
    sampler.reset()
    started = time.perf_counter()
    rembg.remove(first, session=session)
    warmup_s = time.perf_counter() - started
    warmup_peak = sampler.peak

    out_dir = RAW / tag(model, threads, variant)
    out_dir.mkdir(parents=True, exist_ok=True)
    records = []
    for name, image in images.items():
        wall, cpu, peaks = [], [], []
        for repeat in range(repeats):
            sampler.reset()
            cpu_before = sum(process.cpu_times()[:2])
            started = time.perf_counter()
            cutout = rembg.remove(image, session=session)
            wall.append(time.perf_counter() - started)
            cpu.append(sum(process.cpu_times()[:2]) - cpu_before)
            peaks.append(sampler.peak)
            if repeat == 0:
                alpha = np.asarray(cutout.getchannel("A"))
                area = float((alpha > ALPHA_SUBJECT).mean())
                if save:
                    cutout.save(out_dir / f"{name}.png")
                    Image.fromarray(alpha).save(out_dir / f"{name}.alpha.png")
        records.append(
            {
                "image": name,
                "size_px": list(image.size),
                "wall_s": wall,
                "cpu_s": cpu,
                "peak_rss_mb": [p / 2**20 for p in peaks],
                "mask_area": area,
                "guard_trip": area < GUARD_LOW or area > GUARD_HIGH,
            }
        )
        print(f"{model} t{threads} {name} {statistics.median(wall):.2f}s", file=sys.stderr, flush=True)
    sampler.stop = True

    result = {
        "model": model,
        "threads": threads,
        "variant": variant,
        "repeats": repeats,
        "providers": session.inner_session.get_providers(),
        "intra_op_threads": session.inner_session.get_session_options().intra_op_num_threads,
        "model_file_bytes": os.path.getsize(session.__class__.download_models()),
        "loadavg_start": load_start,
        "loadavg_end": os.getloadavg(),
        "load_s": load_s,
        "warmup_s": warmup_s,
        "rss_base_mb": rss_base / 2**20,
        "rss_loaded_mb": rss_loaded / 2**20,
        "warmup_peak_rss_mb": warmup_peak / 2**20,
        "process_peak_rss_mb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 2**20,
        "versions": {
            "rembg": metadata.version("rembg"),
            "onnxruntime": onnxruntime.__version__,
            "numpy": np.__version__,
            "pillow": Image.__version__,
            "psutil": psutil.__version__,
            "python": platform.python_version(),
        },
        "images": records,
    }
    (RAW / f"{tag(model, threads, variant)}.json").write_text(json.dumps(result, indent=1))
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)


def run(thread_counts: list[int], lean_counts: list[int], repeats: int) -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    plan = [(t, "default") for t in thread_counts] + [(t, "lean") for t in lean_counts]
    for threads, variant in plan:
        for model in MODELS:
            env = os.environ | {"U2NET_HOME": str(ROOT / ".models")}
            env.pop("OMP_NUM_THREADS", None)
            if threads:
                env["OMP_NUM_THREADS"] = str(threads)
            command = [sys.executable, __file__, "worker", model, str(threads), str(repeats), variant]
            subprocess.run(command, check=True, env=env)


def load_runs() -> dict[tuple[str, int, str], dict]:
    runs = {}
    for path in sorted(RAW.glob("*.json")):
        data = json.loads(path.read_text())
        runs[(data["model"], data["threads"], data["variant"])] = data
    return runs


def alpha_overlap(a: Path, b: Path) -> dict:
    import numpy as np
    from PIL import Image

    left = np.asarray(Image.open(a)) > ALPHA_SUBJECT
    right = np.asarray(Image.open(b)) > ALPHA_SUBJECT
    union = (left | right).sum()
    return {
        "iou": round(float((left & right).sum() / union) if union else 1.0, 3),
        "only_first_pct_of_image": round(100 * float((left & ~right).mean()), 2),
        "only_second_pct_of_image": round(100 * float((right & ~left).mean()), 2),
    }


def analyze() -> None:
    runs = load_runs()
    summary, rows = [], []
    for (model, threads, variant), data in sorted(
        runs.items(), key=lambda kv: (kv[0][2], kv[0][1], kv[0][0])
    ):
        medians = [statistics.median(r["wall_s"]) for r in data["images"]]
        all_wall = [t for r in data["images"] for t in r["wall_s"]]
        cpu = [statistics.median(r["cpu_s"]) for r in data["images"]]
        peaks = [max(r["peak_rss_mb"]) for r in data["images"]]
        summary.append(
            {
                "model": model,
                "variant": variant,
                "threads": threads or "all",
                "intra_op_threads": data["intra_op_threads"],
                "providers": data["providers"],
                "model_file_mb": round(data["model_file_bytes"] / 2**20, 1),
                "load_s": round(data["load_s"], 2),
                "warmup_s": round(data["warmup_s"], 2),
                "rss_loaded_mb": round(data["rss_loaded_mb"]),
                "wall_median_s": round(statistics.median(medians), 2),
                "wall_p95_s": round(percentile(all_wall, 95), 2),
                "wall_max_s": round(max(all_wall), 2),
                "cpu_median_s": round(statistics.median(cpu), 2),
                "image_peak_rss_median_mb": round(statistics.median(peaks)),
                "image_peak_rss_max_mb": round(max(peaks)),
                "process_peak_rss_mb": round(data["process_peak_rss_mb"]),
                "guard_trips": sum(r["guard_trip"] for r in data["images"]),
                "loadavg_1m_start_end": [
                    round(data["loadavg_start"][0], 1),
                    round(data["loadavg_end"][0], 1),
                ],
            }
        )
        for r in data["images"]:
            rows.append(
                {
                    "model": model,
                    "variant": variant,
                    "threads": threads or "all",
                    "image": r["image"],
                    "width": r["size_px"][0],
                    "height": r["size_px"][1],
                    "wall_median_s": round(statistics.median(r["wall_s"]), 3),
                    "wall_max_s": round(max(r["wall_s"]), 3),
                    "cpu_median_s": round(statistics.median(r["cpu_s"]), 3),
                    "peak_rss_mb": round(max(r["peak_rss_mb"])),
                    "mask_area_pct": round(100 * r["mask_area"], 1),
                    "guard_trip": r["guard_trip"],
                }
            )
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    with (RESULTS / "per_image.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)

    iou_rows = []
    for threads in sorted({t for _, t, v in runs if v == "default"}):
        dirs = [RAW / tag(m, threads, "default") for m in MODELS]
        if not all(d.exists() for d in dirs):
            continue
        for alpha in sorted(dirs[0].glob("*.alpha.png")):
            other = dirs[1] / alpha.name
            if other.exists():
                iou_rows.append(
                    {"threads": threads or "all", "image": alpha.name[:-10]}
                    | alpha_overlap(alpha, other)
                )
    if iou_rows:
        with (RESULTS / "mask_iou.csv").open("w", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(iou_rows[0]))
            writer.writeheader()
            writer.writerows(iou_rows)
    print(json.dumps(summary, indent=1))
    grade_summary()


def grade_summary() -> None:
    path = RESULTS / "grades.json"
    if not path.exists():
        return
    grades = json.loads(path.read_text())["grades"]
    sources = {s["id"]: s for s in json.loads((ROOT / "sources.json").read_text())}
    out = {}
    for model in MODELS:
        values = {name: g[model][0] for name, g in grades.items()}
        by_category: dict[str, list[int]] = {}
        for name, value in values.items():
            by_category.setdefault(sources[name]["category"], []).append(value)
        out[model] = {
            "mean": round(statistics.mean(values.values()), 2),
            "median": statistics.median(values.values()),
            "grade_4_or_5": sum(v >= 4 for v in values.values()),
            "grade_3": sum(v == 3 for v in values.values()),
            "grade_2_or_less": sum(v <= 2 for v in values.values()),
            "by_category_mean": {c: round(statistics.mean(v), 2) for c, v in by_category.items()},
        }
    first, second = MODELS
    out["head_to_head"] = {
        f"{first}_better": sum(g[first][0] > g[second][0] for g in grades.values()),
        f"{second}_better": sum(g[second][0] > g[first][0] for g in grades.values()),
        "tie": sum(g[first][0] == g[second][0] for g in grades.values()),
    }
    (RESULTS / "grades_summary.json").write_text(json.dumps(out, indent=1) + "\n")
    print(json.dumps(out, indent=1))


def sheets(threads: int) -> None:
    from PIL import Image, ImageDraw

    out = RESULTS / "sheets"
    out.mkdir(parents=True, exist_ok=True)
    tile = 400
    light, dark = (237, 237, 235), (48, 48, 52)
    iou: dict[str, str] = {}
    iou_file = RESULTS / "mask_iou.csv"
    if iou_file.exists():
        for row in csv.DictReader(iou_file.open()):
            if row["threads"] == (str(threads) if threads else "all"):
                iou[row["image"]] = row["iou"]

    def fit(img: "Image.Image") -> "Image.Image":
        img = img.copy()
        img.thumbnail((tile, tile), Image.Resampling.LANCZOS)
        cell = Image.new("RGB", (tile, tile), (255, 255, 255))
        cell.paste(img, ((tile - img.width) // 2, (tile - img.height) // 2))
        return cell

    for source in sorted(IMAGES.glob("*.jpg")):
        name = source.stem
        sheet = Image.new("RGB", (3 * tile, 2 * tile + 18), (255, 255, 255))
        draw = ImageDraw.Draw(sheet)
        draw.text((4, 3), f"{name}   original | {MODELS[0]} | {MODELS[1]}   mask IoU {iou.get(name, '?')}", fill=(0, 0, 0))
        sheet.paste(fit(Image.open(source).convert("RGB")), (0, 18))
        sheet.paste(Image.new("RGB", (tile, tile), dark), (0, 18 + tile))
        for col, model in enumerate(MODELS, start=1):
            cutout = Image.open(RAW / tag(model, threads, "default") / f"{name}.png").convert("RGBA")
            for row, color in enumerate((light, dark)):
                composed = Image.new("RGBA", cutout.size, color + (255,))
                composed.alpha_composite(cutout)
                sheet.paste(fit(composed.convert("RGB")), (col * tile, 18 + row * tile))
        sheet.save(out / f"{name}.jpg", quality=80)
    print(f"sheets in {out}")


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    run_cmd = sub.add_parser("run")
    run_cmd.add_argument("--threads", type=int, nargs="+", default=[0, 8, 4])
    run_cmd.add_argument("--lean-threads", type=int, nargs="*", default=[4])
    run_cmd.add_argument("--repeats", type=int, default=3)
    sub.add_parser("analyze")
    sheet_cmd = sub.add_parser("sheets")
    sheet_cmd.add_argument("--threads", type=int, default=0)
    worker_cmd = sub.add_parser("worker")
    worker_cmd.add_argument("model")
    worker_cmd.add_argument("threads", type=int)
    worker_cmd.add_argument("repeats", type=int)
    worker_cmd.add_argument("variant")
    args = parser.parse_args()
    if args.cmd == "run":
        run(args.threads, args.lean_threads, args.repeats)
    elif args.cmd == "analyze":
        analyze()
    elif args.cmd == "sheets":
        sheets(args.threads)
    else:
        worker(args.model, args.threads, args.repeats, args.variant, save=args.threads == 0 and args.variant == "default")


if __name__ == "__main__":
    main()

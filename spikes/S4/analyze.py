#!/usr/bin/env python3
"""Spike S4 analysis. Joins sent.jsonl with one or more s4-log.jsonl files from the devices.

  analyze.py sent.jsonl ios-log.jsonl [mac-log.jsonl ...]

Prints a Markdown table per label: sent, accepted by APNs, seen on the device, rate and latency.
Latency uses the sender clock and the device clock, so it has an error of a second or two.
"""

from __future__ import annotations

import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

SEEN = {"push-background", "alert-presented"}


def read(path: str) -> list[dict]:
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]


def pct(values: list[float], q: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(q * len(ordered)))]


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    sent = read(sys.argv[1])
    seen: dict[int, dict] = {}
    for path in sys.argv[2:]:
        for e in read(path):
            if e.get("event") in SEEN and "seq" in e:
                first = seen.get(e["seq"])
                if first is None or e["t_epoch"] < first["t_epoch"]:
                    seen[e["seq"]] = e
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for s in sent:
        groups[(s["target"], s["env"], s["type"], s["label"])].append(s)

    print(
        "| target | env | type | label | sent | accepted | seen | rate | median s | p90 s | app state when seen |"
    )
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for (target, env, kind, label), rows in sorted(groups.items()):
        accepted = [r for r in rows if r["status"] == 200]
        got = [(r, seen[r["seq"]]) for r in accepted if r["seq"] in seen]
        lat = [e["t_epoch"] - r["sent_at"] for r, e in got]
        states: dict[str, int] = defaultdict(int)
        for _, e in got:
            states[e.get("state", "?")] += 1
        rate = f"{100 * len(got) / len(accepted):.0f}%" if accepted else "-"
        med = f"{statistics.median(lat):.1f}" if lat else "-"
        p90 = f"{pct(lat, 0.9):.1f}" if lat else "-"
        st = ", ".join(f"{k}:{v}" for k, v in sorted(states.items())) or "-"
        print(
            f"| {target} | {env} | {kind} | {label} | {len(rows)} | {len(accepted)} | {len(got)} | {rate} | {med} | {p90} | {st} |"
        )
    refused = [r for r in sent if r["status"] != 200]
    if refused:
        print("\nRefused by APNs:")
        for r in refused:
            print(f"- seq {r['seq']} {r['target']} {r['env']}: HTTP {r['status']} {r['reason']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

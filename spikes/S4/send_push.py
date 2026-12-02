#!/usr/bin/env python3
"""Spike S4 sender. Sends APNs pushes with the .p8 key and records each send in sent.jsonl.

  send_push.py alert      --target ios --token HEX [--collapse-id ID] [--body TEXT]
  send_push.py background --target mac --token HEX
  send_push.py sample     --target ios --token HEX --count 20 --interval 120 --label ios-background-suspended
  send_push.py collapse   --target ios --token HEX       two alerts with one collapse id, 2 s apart

--target ios uses topic <BUNDLE_PREFIX>.ios and the sandbox host (development build); add --env production
for a TestFlight build. --target mac uses <BUNDLE_PREFIX>.mac and the production host (Developer ID build).
Credentials come from .env.local (APNS_KEY_PATH, APNS_KEY_ID, APPLE_TEAM_ID, BUNDLE_PREFIX).
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "scripts"))
import apns_jwt  # noqa: E402

SENT = HERE / "sent.jsonl"
DEFAULT_ENV = {"ios": "sandbox", "mac": "production"}


def next_seq() -> int:
    if not SENT.exists():
        return 1
    seqs = [json.loads(line)["seq"] for line in SENT.read_text().splitlines() if line.strip()]
    return max(seqs, default=0) + 1


def send_one(args, push_type: str, seq: int, label: str, collapse_id: str | None, body: str):
    apns_jwt.load_env()
    topic = f"{os.environ.get('BUNDLE_PREFIX', 'com.saver')}.{args.target}"
    env = args.env or DEFAULT_ENV[args.target]
    sent_at = time.time()
    payload: dict = {"seq": seq, "sent_at": sent_at, "label": label, "kind": push_type}
    if push_type == "alert":
        payload["aps"] = {"alert": {"title": "S4 alert", "body": body}, "sound": "default"}
    else:
        payload["aps"] = {"content-available": 1}
    extra = {"apns-expiration": str(int(sent_at) + args.expire_s)}
    if collapse_id:
        extra["apns-collapse-id"] = collapse_id
    if args.dry_run:
        print(
            json.dumps(
                {
                    "env": env,
                    "topic": topic,
                    "type": push_type,
                    "headers": extra,
                    "payload": payload,
                }
            )
        )
        return 200
    status, apns_id, reason = apns_jwt.post(env, args.token, topic, push_type, payload, extra)
    record = {
        "seq": seq,
        "target": args.target,
        "env": env,
        "type": push_type,
        "label": label,
        "sent_at": sent_at,
        "status": status,
        "apns_id": apns_id,
        "reason": reason,
        "collapse_id": collapse_id,
    }
    with SENT.open("a") as f:
        f.write(json.dumps(record) + "\n")
    print(f"seq={seq} {push_type} {env} -> HTTP {status} {reason or 'accepted'} apns-id={apns_id}")
    return status


def main() -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("mode", choices=["alert", "background", "sample", "collapse"])
    p.add_argument("--target", choices=["ios", "mac"], required=True)
    p.add_argument(
        "--token", default=os.environ.get("S4_TOKEN"), help="device token (hex) or S4_TOKEN"
    )
    p.add_argument("--env", choices=["sandbox", "production"])
    p.add_argument("--label", default="unlabeled", help="device state label, for the analysis")
    p.add_argument("--count", type=int, default=20)
    p.add_argument("--interval", type=int, default=120, help="seconds between samples")
    p.add_argument("--jitter", type=int, default=20, help="random extra seconds between samples")
    p.add_argument("--collapse-id")
    p.add_argument("--body", default="S4 alert")
    p.add_argument("--expire-s", type=int, default=3600, help="apns-expiration, seconds from now")
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args()
    if not args.token and not args.dry_run:
        p.error("--token or S4_TOKEN is required")

    if args.mode in ("alert", "background"):
        return (
            0
            if send_one(args, args.mode, next_seq(), args.label, args.collapse_id, args.body) == 200
            else 1
        )
    if args.mode == "collapse":
        cid = args.collapse_id or f"s4-collapse-{int(time.time())}"
        send_one(args, "alert", next_seq(), args.label, cid, "collapse FIRST")
        time.sleep(2)
        send_one(args, "alert", next_seq(), args.label, cid, "collapse SECOND")
        return 0
    failures = 0
    for i in range(args.count):
        if send_one(args, "background", next_seq(), args.label, None, "") != 200:
            failures += 1
        print(f"  sample {i + 1}/{args.count}")
        if i + 1 < args.count:
            time.sleep(args.interval + random.randint(0, args.jitter))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

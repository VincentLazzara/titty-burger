#!/usr/bin/env python3
"""APNs provider token and a key probe. Standard library plus the `openssl` and `curl` binaries.

  scripts/apns_jwt.py probe --env sandbox --topic com.saver.ios   check .p8, key id, team id, topic
  scripts/apns_jwt.py jwt                                         print a (cached) provider token

Reads APNS_KEY_PATH, APNS_KEY_ID and APPLE_TEAM_ID from the environment or from .env.local in the
repository root. APNs rejects a new provider token when the last one is younger than 20 minutes, so the
token is cached for 50 minutes in ~/.cache/saver/.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import time
from pathlib import Path

HOSTS = {"sandbox": "api.sandbox.push.apple.com", "production": "api.push.apple.com"}
TOKEN_MAX_AGE = 50 * 60
CACHE_DIR = Path.home() / ".cache" / "saver"
ROOT = Path(__file__).resolve().parent.parent

HINTS = {
    "BadDeviceToken": "OK: the key, key id, team id and topic are accepted (the probe token is fake).",
    "InvalidProviderToken": "Key id, team id or .p8 do not match, or the key has no APNs service.",
    "ExpiredProviderToken": "The provider token is too old. Delete the cache in ~/.cache/saver/.",
    "TooManyProviderTokenUpdates": "A new token was made less than 20 minutes ago. Wait, then reuse the cache.",
    "TopicDisallowed": "The key is valid but not allowed for this topic. Check the bundle id and the team.",
    "DeviceTokenNotForTopic": "The key is valid. The probe token belongs to no app with this topic.",
    "MissingTopic": "Pass --topic with the bundle id.",
}


def load_env() -> None:
    path = ROOT / ".env.local"
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip())


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def der_to_raw(der: bytes) -> bytes:
    """Convert an ASN.1 DER ECDSA signature to the 64-byte r||s form that ES256 requires."""
    if der[0] != 0x30:
        raise ValueError("not a DER sequence")
    pos = 2 if der[1] < 0x80 else 2 + (der[1] & 0x7F)
    parts = []
    for _ in range(2):
        if der[pos] != 0x02:
            raise ValueError("not a DER integer")
        length = der[pos + 1]
        parts.append(int.from_bytes(der[pos + 2 : pos + 2 + length], "big"))
        pos += 2 + length
    return b"".join(p.to_bytes(32, "big") for p in parts)


def make_jwt(key_path: str, key_id: str, team_id: str, now: int | None = None) -> str:
    header = b64url(json.dumps({"alg": "ES256", "kid": key_id}, separators=(",", ":")).encode())
    claims = b64url(
        json.dumps({"iss": team_id, "iat": now or int(time.time())}, separators=(",", ":")).encode()
    )
    signing_input = f"{header}.{claims}".encode()
    der = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path],
        input=signing_input,
        capture_output=True,
        check=True,
    ).stdout
    return f"{header}.{claims}.{b64url(der_to_raw(der))}"


def cached_jwt(key_path: str, key_id: str, team_id: str) -> str:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache = CACHE_DIR / f"apns-jwt-{team_id}-{key_id}.json"
    if cache.exists():
        saved = json.loads(cache.read_text())
        if time.time() - saved["iat"] < TOKEN_MAX_AGE:
            return saved["jwt"]
    now = int(time.time())
    token = make_jwt(key_path, key_id, team_id, now)
    cache.write_text(json.dumps({"iat": now, "jwt": token}))
    cache.chmod(0o600)
    return token


def credentials() -> tuple[str, str, str]:
    load_env()
    missing = [
        k for k in ("APNS_KEY_PATH", "APNS_KEY_ID", "APPLE_TEAM_ID") if not os.environ.get(k)
    ]
    if missing:
        sys.exit(f"Missing in the environment or .env.local: {', '.join(missing)}")
    return os.environ["APNS_KEY_PATH"], os.environ["APNS_KEY_ID"], os.environ["APPLE_TEAM_ID"]


def post(
    env: str,
    device_token: str,
    topic: str,
    push_type: str,
    payload: dict,
    extra: dict[str, str] | None = None,
):
    """POST one push over HTTP/2 with curl. Returns (status, apns_id, reason)."""
    key_path, key_id, team_id = credentials()
    headers = {
        "authorization": f"bearer {cached_jwt(key_path, key_id, team_id)}",
        "apns-topic": topic,
        "apns-push-type": push_type,
        "apns-priority": "5" if push_type == "background" else "10",
        **(extra or {}),
    }
    cmd = ["curl", "-sS", "--http2", "-m", "20", "-X", "POST", "-D", "-", "--data-binary", "@-"]
    for name, value in headers.items():
        cmd += ["-H", f"{name}: {value}"]
    cmd.append(f"https://{HOSTS[env]}/3/device/{device_token}")
    out = subprocess.run(cmd, input=json.dumps(payload).encode(), capture_output=True)
    if out.returncode != 0:
        return 0, "", out.stderr.decode().strip()
    head, _, body = out.stdout.decode().rpartition("\r\n\r\n")
    lines = head.split("\r\n")
    status = int(lines[0].split()[1])
    apns_id = next(
        (ln.split(":", 1)[1].strip() for ln in lines if ln.lower().startswith("apns-id:")), ""
    )
    reason = json.loads(body).get("reason", "") if body.strip() else ""
    return status, apns_id, reason


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = parser.add_subparsers(dest="cmd", required=True)
    probe = sub.add_parser("probe")
    probe.add_argument("--env", choices=sorted(HOSTS), default="sandbox")
    probe.add_argument("--topic", required=True)
    sub.add_parser("jwt")
    args = parser.parse_args()
    if args.cmd == "jwt":
        print(cached_jwt(*credentials()))
        return 0
    status, apns_id, reason = post(
        args.env, "0" * 64, args.topic, "alert", {"aps": {"alert": "probe"}}
    )
    print(f"{args.env}: HTTP {status} {reason or '(no reason)'} apns-id={apns_id or '-'}")
    print(HINTS.get(reason, "Unexpected answer. Record it."))
    return 0 if reason == "BadDeviceToken" else 1


if __name__ == "__main__":
    sys.exit(main())

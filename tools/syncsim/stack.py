"""The local Supabase stack: configuration, HTTP calls, Auth admin, PostgREST and Storage.

URL and keys come from SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY. Missing values
are read from `supabase status -o env` in the repository (the same rule as SaverCore's LocalStack).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


class NetworkError(Exception):
    """The request did not complete (connection refused, reset, or a simulated drop)."""


class HttpError(Exception):
    def __init__(self, status: int, body: object, path: str):
        super().__init__(f"HTTP {status} for {path}: {body}")
        self.status = status
        self.body = body
        self.path = path


@dataclass
class Session:
    user_id: str
    email: str
    access_token: str
    refresh_token: str | None


def _status_env() -> dict[str, str]:
    binary = shutil.which("supabase") or str(Path.home() / ".local/bin/supabase")
    out = subprocess.run(
        [binary, "status", "-o", "env"], cwd=REPO, capture_output=True, text=True, check=True
    ).stdout
    values = {}
    for line in out.splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            values[key] = value.strip().strip('"')
    return values


class Stack:
    def __init__(self, url: str, anon_key: str, service_key: str):
        self.url = url.rstrip("/")
        self.anon_key = anon_key
        self.service_key = service_key

    @classmethod
    def load(cls) -> Stack:
        env = {
            "API_URL": os.environ.get("SUPABASE_URL"),
            "ANON_KEY": os.environ.get("SUPABASE_ANON_KEY"),
            "SERVICE_ROLE_KEY": os.environ.get("SUPABASE_SERVICE_ROLE_KEY"),
        }
        if not all(env.values()):
            status = _status_env()
            env = {k: v or status.get(k) for k, v in env.items()}
        if not all(env.values()):
            raise RuntimeError("local stack not found: run `supabase start`")
        return cls(env["API_URL"], env["ANON_KEY"], env["SERVICE_ROLE_KEY"])

    # -- HTTP -------------------------------------------------------------------------------

    def request(
        self,
        method: str,
        path: str,
        body: object = None,
        *,
        token: str | None = None,
        key: str | None = None,
        data: bytes | None = None,
        headers: dict[str, str] | None = None,
        raw: bool = False,
    ) -> object:
        """Sends one request. Returns the decoded JSON body (bytes with raw). Raises HttpError."""
        url = path if path.startswith("http") else self.url + path
        req = urllib.request.Request(url, method=method)
        req.add_header("apikey", key or self.anon_key)
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        if body is not None:
            data = json.dumps(body).encode()
            req.add_header("Content-Type", "application/json")
        for name, value in (headers or {}).items():
            req.add_header(name, value)
        try:
            with urllib.request.urlopen(req, data=data, timeout=30) as resp:
                payload = resp.read()
        except urllib.error.HTTPError as err:
            text = err.read().decode(errors="replace")
            try:
                parsed: object = json.loads(text)
            except ValueError:
                parsed = text
            raise HttpError(err.code, parsed, path) from None
        except (urllib.error.URLError, ConnectionError, TimeoutError) as err:
            raise NetworkError(str(err)) from err
        if raw:
            return payload
        return json.loads(payload) if payload else None

    def rpc(self, name: str, p: dict, token: str) -> dict:
        """Calls public.<name>(p) through PostgREST with a user or service-role token."""
        return self.request("POST", f"/rest/v1/rpc/{name}", {"p": p}, token=token)

    def service_rpc(self, name: str, p: dict) -> dict:
        return self.request(
            "POST", f"/rest/v1/rpc/{name}", {"p": p}, token=self.service_key, key=self.service_key
        )

    # -- Auth -------------------------------------------------------------------------------

    def create_user(self, email: str, password: str) -> str:
        """A confirmed email and password user, created through the Auth admin API."""
        user = self.request(
            "POST",
            "/auth/v1/admin/users",
            {"email": email, "password": password, "email_confirm": True},
            token=self.service_key,
            key=self.service_key,
        )
        return user["id"]

    def delete_user(self, user_id: str) -> None:
        self.request(
            "DELETE",
            f"/auth/v1/admin/users/{user_id}",
            token=self.service_key,
            key=self.service_key,
        )

    def sign_in(self, email: str, password: str) -> Session:
        res = self.request(
            "POST", "/auth/v1/token?grant_type=password", {"email": email, "password": password}
        )
        return Session(res["user"]["id"], email, res["access_token"], res["refresh_token"])

    def sign_out(self, session: Session) -> None:
        """Revokes this session's refresh token (scope local). The access token stays valid until
        exp."""
        try:
            self.request("POST", "/auth/v1/logout?scope=local", token=session.access_token)
        except HttpError as err:
            if err.status not in (401, 403, 404):
                raise

    # -- PostgREST reads with the service role ----------------------------------------------

    def select(self, table: str, filters: dict[str, str], token: str | None = None) -> list[dict]:
        """Rows of public.<table>. filters: column -> PostgREST filter such as 'eq.<value>'."""
        query = urllib.parse.urlencode(filters)
        key = self.anon_key if token else self.service_key
        return self.request(
            "GET", f"/rest/v1/{table}?{query}", token=token or self.service_key, key=key
        )

    # -- Storage ----------------------------------------------------------------------------

    def upload(self, bucket: str, path: str, data: bytes, token: str, mime: str) -> int:
        """Uploads one object. Returns 200, or 409 when the object exists (the path is the hash)."""
        try:
            self.request(
                "POST",
                f"/storage/v1/object/{bucket}/{path}",
                token=token,
                data=data,
                headers={"Content-Type": mime},
            )
            return 200
        except HttpError as err:
            if err.status == 409 or (
                err.status == 400
                and isinstance(err.body, dict)
                and err.body.get("statusCode") == "409"
            ):
                return 409
            raise

    def service_upload(self, bucket: str, path: str, data: bytes, mime: str) -> None:
        self.request(
            "POST",
            f"/storage/v1/object/{bucket}/{path}",
            token=self.service_key,
            key=self.service_key,
            data=data,
            headers={"Content-Type": mime, "x-upsert": "true"},
        )

    def download(self, bucket: str, path: str, token: str, key: str | None = None) -> bytes:
        """Downloads through a signed URL valid for 1 h (03 Storage)."""
        signed = self.request(
            "POST",
            f"/storage/v1/object/sign/{bucket}/{path}",
            {"expiresIn": 3600},
            token=token,
            key=key,
        )
        return self.request("GET", f"/storage/v1{signed['signedURL']}", raw=True, key=key)

    def list_objects(self, bucket: str, prefix: str) -> list[dict]:
        """Objects directly under prefix (service role)."""
        return self.request(
            "POST",
            f"/storage/v1/object/list/{bucket}",
            {"prefix": prefix, "limit": 1000, "offset": 0},
            token=self.service_key,
            key=self.service_key,
        )

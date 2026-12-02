"""Worker simulation (03 Claim and completion) with the service role.

Outputs are deterministic, so every driver writes the same rows: the worker uploads each output
object to derived/{user_id}/{sha256} first, then calls job_complete.
- polish: bytes 'polished:' + the cover's sha256; asset role polished, mime image/png.
- archive: bytes '<html><body>archived ' + input_key + '</body></html>'; asset article_html;
  reading_content {state: available, extracted_by, word_count 2, html_asset_id, content_text
  'archived <input_key>'}.
- transcribe: bytes '{"segments": [{"start": 0, "text": "transcript"}]}'; asset transcript;
  transcripts {state: available, source: captions, language: en, segments_asset_id, text:
  'transcript'}.
- title (WP-10.38): item_attributes {ai_title: 'Scenario Name', ai_facts: {details: ['Signed']},
  ai_basis: the item's title from the claim's inputs, ai_model: 'scenario'}; no object.
- purge_account, storage_gc, mirror: no outputs.
"""

from __future__ import annotations

import hashlib

from .hlc import uuid7
from .stack import Stack

# Reads in a row that hand out no job before a claim finds the queue empty.
EMPTY_READS = 3


class Worker:
    def __init__(self, stack: Stack, users: set[str]):
        self.stack = stack
        self.users = users
        self.claims: dict[str, list[dict]] = {}

    def claim(self, queue: str) -> int:
        """Claims at most one job of this scenario's users, the oldest message first. Every other
        job that job_claim hands out (other users on the shared stack, or a second job of this
        scenario) is handed back with test_release_claim once the search ends, so it is not read
        twice. Returns the number of jobs claimed (0 or 1)."""
        mine: dict | None = None
        others: list[dict] = []
        # A read that hands out nothing may only have met stale messages (job_claim deletes those
        # of jobs no longer queued), with this scenario's job behind them: stop after EMPTY_READS
        # such reads in a row, not the first.
        empty = 0
        for _ in range(30):
            if mine is not None or empty >= EMPTY_READS:
                break
            res = self.stack.service_rpc(
                "job_claim", {"queue": queue, "vt_seconds": 600, "max": 10}
            )
            for job in res["jobs"]:
                if mine is None and job["user_id"] in self.users:
                    mine = job
                else:
                    others.append(job)
            empty = 0 if res["jobs"] else empty + 1
        for job in others:
            self.stack.service_rpc(
                "test_release_claim", {"job_id": job["job_id"], "claim_token": job["claim_token"]}
            )
        if mine is None:
            return 0
        self.claims.setdefault(queue, []).append(mine)
        return 1

    def _take(self, queue: str, item_id: str | None) -> dict:
        jobs = self.claims.get(queue) or []
        for job in jobs:
            if item_id is None or job["item_id"] == item_id:
                jobs.remove(job)
                return job
        raise AssertionError(
            f"no claimed {queue} job" + (f" for item {item_id}" if item_id else "")
        )

    def _object(self, user_id: str, data: bytes, mime: str) -> dict:
        sha = hashlib.sha256(data).hexdigest()
        self.stack.service_upload("derived", f"{user_id}/{sha}", data, mime)
        return {"mime": mime, "bytes": len(data), "sha256": sha, "width": None, "height": None}

    def outputs(self, job: dict) -> list[dict]:
        user, kind = job["user_id"], job["kind"]
        if kind == "polish":
            source = job["inputs"]["assets"][0]
            data = self.stack.download(
                source["bucket"], source["path"], self.stack.service_key, key=self.stack.service_key
            )
            if hashlib.sha256(data).hexdigest() != source["sha256"]:
                raise AssertionError("the polish input object does not match its sha256")
            asset = self._object(user, f"polished:{source['sha256']}".encode(), "image/png")
            return [{"entity": "assets", "id": uuid7(), "fields": {"role": "polished", **asset}}]
        if kind == "archive":
            asset_id = uuid7()
            body = f"<html><body>archived {job['input_key']}</body></html>".encode()
            asset = self._object(user, body, "text/html")
            snapshot = job["input_key"].startswith("asset:")
            return [
                {"entity": "assets", "id": asset_id, "fields": {"role": "article_html", **asset}},
                {
                    "entity": "reading_content",
                    "id": job["item_id"],
                    "fields": {
                        "state": "available",
                        "extracted_by": "extension_dom" if snapshot else "server_fetch",
                        "word_count": 2,
                        "html_asset_id": asset_id,
                        "content_text": f"archived {job['input_key']}",
                    },
                },
            ]
        if kind == "transcribe":
            asset_id = uuid7()
            body = b'{"segments": [{"start": 0, "text": "transcript"}]}'
            asset = self._object(user, body, "application/json")
            return [
                {"entity": "assets", "id": asset_id, "fields": {"role": "transcript", **asset}},
                {
                    "entity": "transcripts",
                    "id": job["item_id"],
                    "fields": {
                        "state": "available",
                        "source": "captions",
                        "language": "en",
                        "segments_asset_id": asset_id,
                        "text": "transcript",
                    },
                },
            ]
        if kind == "title":
            item = (job.get("inputs") or {}).get("item") or {}
            return [
                {
                    "entity": "item_attributes",
                    "id": job["item_id"],
                    "fields": {
                        "ai_title": "Scenario Name",
                        "ai_facts": {"details": ["Signed"]},
                        "ai_basis": item.get("title"),
                        "ai_model": "scenario",
                    },
                }
            ]
        return []

    def complete(self, queue: str, item_id: str | None = None) -> dict:
        job = self._take(queue, item_id)
        return self.stack.service_rpc(
            "job_complete",
            {
                "job_id": job["job_id"],
                "claim_token": job["claim_token"],
                "input_key": job["input_key"],
                "outputs": self.outputs(job),
            },
        )

    def fail(
        self,
        queue: str,
        item_id: str | None = None,
        retryable: bool = True,
        outcome: str | None = None,
        error: str = "simulated failure",
    ) -> dict:
        job = self._take(queue, item_id)
        p = {
            "job_id": job["job_id"],
            "claim_token": job["claim_token"],
            "error": error,
            "retryable": retryable,
        }
        if outcome:
            p["outcome"] = outcome
        return self.stack.service_rpc("job_fail", p)

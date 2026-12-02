"""The scenario drivers' worker (phase-9 integrator): a claim looks past a batch of stale queue
messages. job_claim deletes the message of a job that is no longer queued and hands out nothing for
it, so a read of ten stale messages returns no jobs although this scenario's job waits behind them.
"""

from syncsim.worker import Worker


def job(user: str, job_id: str) -> dict:
    return {
        "job_id": job_id,
        "claim_token": f"t-{job_id}",
        "user_id": user,
        "item_id": f"item-{job_id}",
        "kind": "polish",
        "input_key": "k",
        "inputs": {"assets": []},
    }


class FakeStack:
    """job_claim answers each read with the next batch; test_release_claim is recorded."""

    def __init__(self, batches: list[list[dict]]):
        self.batches = batches
        self.reads = 0
        self.released: list[str] = []

    def service_rpc(self, name: str, p: dict) -> dict:
        if name == "job_claim":
            batch = self.batches[self.reads] if self.reads < len(self.batches) else []
            self.reads += 1
            return {"jobs": batch}
        if name == "test_release_claim":
            self.released.append(p["job_id"])
        return {"status": "released"}


def test_claim_looks_past_reads_of_stale_messages() -> None:
    stack = FakeStack([[], [], [job("other", "o1")], [job("me", "m1")]])
    worker = Worker(stack, {"me"})  # type: ignore[arg-type]
    assert worker.claim("polish") == 1
    assert stack.released == ["o1"]


def test_claim_of_an_empty_queue_stops_after_a_few_reads() -> None:
    stack = FakeStack([])
    worker = Worker(stack, {"me"})  # type: ignore[arg-type]
    assert worker.claim("polish") == 0
    assert stack.reads <= 5

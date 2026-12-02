"""Realtime (02 §4): sync_push, asset_mark_uploaded and a sweep each broadcast {seq} once on
'user:<uid>'. A second device of the same user receives it and pulls; another user receives nothing
and cannot join the topic."""

import tempfile
import uuid
from pathlib import Path

import pytest

from syncsim.client import Device
from syncsim.realtime import JoinRefused, Listener


def make_user(stack):
    email, password = f"syncsim-rt-{uuid.uuid4().hex[:12]}@saver.test", f"pw-{uuid.uuid4().hex}"
    return stack.create_user(email, password), email, password


@pytest.fixture
def users(stack):
    made = [make_user(stack), make_user(stack)]
    yield made
    for uid, _, _ in made:
        stack.delete_user(uid)


def test_broadcast_reaches_the_users_other_device_only(stack, users):
    (a_id, a_email, a_pw), (b_id, b_email, b_pw) = users
    root = Path(tempfile.mkdtemp(prefix="syncsim-rt-"))
    mac = Device(stack, "mac", "mac", root / "mac").sign_in(a_email, a_pw)
    phone = Device(stack, "iphone", "ios", root / "iphone").sign_in(a_email, a_pw)
    other = Device(stack, "other", "mac", root / "other").sign_in(b_email, b_pw)
    for device in (mac, phone, other):
        device.sync()  # registers each device before the listeners join

    with pytest.raises(JoinRefused):
        Listener(stack, a_id, other.session.access_token)

    phone_rt = Listener(stack, a_id, phone.session.access_token)
    other_rt = Listener(stack, b_id, other.session.access_token)

    def broadcast_once(action) -> int:
        """Runs one RPC on the Mac; the phone gets exactly one more broadcast, with the last seq."""
        before = list(phone_rt.seqs)
        action()
        mac.pull()
        seq = mac.store.get("cursor")
        assert phone_rt.wait_for(lambda seqs: seq in seqs, timeout=10), (
            f"{phone_rt.seqs}, not {seq}"
        )
        assert phone_rt.seqs == before + [seq], "one broadcast per RPC"
        return seq

    try:
        item, asset = str(uuid.uuid4()), str(uuid.uuid4())
        mac.write("items", item, {"type": "image", "title": "Broadcast me"})
        seq = broadcast_once(mac.push)
        assert phone.on_broadcast(seq) is True
        assert phone.store.row("items", item)["title"] == "Broadcast me"
        assert phone.on_broadcast(seq) is False, "a broadcast not above the cursor is ignored"

        mac.attach_asset(item, asset, "original", "realtime bytes", {}, cover=False)
        broadcast_once(mac.push)
        seq = broadcast_once(mac.upload)  # asset_mark_uploaded
        phone.on_broadcast(seq)
        assert phone.store.row("assets", asset)["state"] == "uploaded"

        mac.delete("items", item)
        broadcast_once(mac.push)
        sweep = {"name": "sweep_trash", "now": "+31d", "users": [a_id]}
        seq = broadcast_once(lambda: stack.service_rpc("test_run_cron", sweep))
        phone.on_broadcast(seq)
        assert phone.store.row("items", item)["purged_at"] is not None

        assert not other_rt.wait_for(lambda seqs: len(seqs) > 0, timeout=2), "B got A's broadcast"
    finally:
        phone_rt.close()
        other_rt.close()

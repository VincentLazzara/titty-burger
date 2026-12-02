"""Storage helpers against the local stack (service role)."""

import hashlib
import os

import pytest
from saver_worker.jobs import RpcError
from saver_worker.storage import IntegrityError, StoredObject, output_asset

pytestmark = pytest.mark.anyio


async def test_upload_download_and_remove(storage, user, tmp_path):
    data = b"derived:" + os.urandom(32)
    sha = hashlib.sha256(data).hexdigest()
    obj = await storage.upload_derived(user.id, data, "text/html")
    assert (obj.bucket, obj.path, obj.sha256, obj.bytes, obj.created) == (
        "derived",
        f"{user.id}/{sha}",
        sha,
        len(data),
        True,
    )
    # Same bytes, same path: the object exists and that counts as success.
    assert (await storage.upload_derived(user.id, data, "text/html")).created is False

    assert await storage.download("derived", obj.path, sha256=sha, expected_bytes=len(data)) == data
    dest = tmp_path / "copy"
    assert await storage.download_to("derived", obj.path, dest, sha256=sha) == len(data)
    assert dest.read_bytes() == data
    with pytest.raises(IntegrityError):
        await storage.download("derived", obj.path, sha256="0" * 64)
    with pytest.raises(IntegrityError):
        await storage.download_to("derived", obj.path, dest, expected_bytes=1)

    assert await storage.remove("derived", [obj.path]) == [obj.path]
    with pytest.raises(RpcError) as missing:
        await storage.download("derived", obj.path)
    assert missing.value.status == 404 and not missing.value.transient


def test_output_asset():
    obj = StoredObject("derived", "u/abc", "abc", 12, True)
    out = output_asset(obj, "article_image", "image/webp", width=4, source_image_url="https://x/y")
    assert out == {
        "entity": "assets",
        "fields": {
            "role": "article_image",
            "mime": "image/webp",
            "bytes": 12,
            "sha256": "abc",
            "width": 4,
            "source_image_url": "https://x/y",
        },
    }

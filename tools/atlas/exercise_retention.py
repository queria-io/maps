"""Opt-in integration test. Use small real tiles under a fresh isolated R2 prefix."""

import argparse
import hashlib
import io
import os
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from pmtiles.reader import MmapSource, Reader
from pmtiles.tile import zxy_to_tileid
from pmtiles.writer import Writer

import release as r


def sample(path, kind):
    output = io.BytesIO()
    with path.open("rb") as f:
        original = Reader(MmapSource(f))
        writer = Writer(output)
        points = [(14, 14552, 6451)]
        if kind == "world":
            points = [(0, 0, 0), (12, 1206, 1539), *points]
        for xyz in points:
            writer.write_tile(zxy_to_tileid(*xyz), original.get(*xyz))
        writer.finalize(original.header(), original.metadata())
    return output.getvalue()


def exercise(world, detail):
    samples = {
        kind: sample(path, kind)
        for kind, path in (("world", world), ("detail", detail))
    }
    root = "retention-test/" + uuid4().hex + "/"
    bucket = os.environ["ATLAS_BUCKET"]

    def listing():
        result = r.client().list_objects_v2(Bucket=bucket, Prefix=root)
        assert not result["IsTruncated"]
        return {x["Key"]: x["ETag"] for x in result.get("Contents", [])}

    def store(kind):
        data = samples[kind]
        key = r.generation() + kind + ".pmtiles"
        assert key.startswith(root)
        response = r.client().put_object(**r.obj(key), Body=data, IfNoneMatch="*")
        return {
            "key": key,
            "bytes": len(data),
            "etag": response["ETag"].strip('"'),
            "sha256_by_part": [hashlib.sha256(data).hexdigest()],
        }

    def build(n, corrupt=False):
        os.environ["GENERATION"] = f"{n}-1"
        pair = {
            "date": f"202601{n:02d}",
            "world": store("world"),
            "detail": store("detail"),
        }
        if corrupt:
            pair["detail"]["sha256_by_part"] = ["0" * 64]
        r.publish(pair, False)

    def check(a, b):
        state, _ = r.current()
        for kind, num in (("active", a), ("previous", b)):
            assert state[kind] == root + f"{num}-1/pair.json"
            assert r.verify_pair(state[kind], True) == f"202601{num:02d}"
        print("checked active/previous", a, b, flush=True)

    with (
        patch.object(r, "ROOT", root),
        patch.object(r, "CURRENT", root + "current.json"),
        patch.dict(os.environ),
    ):
        assert not listing()
        try:
            build(1)
            build(2)
            check(2, 1)
            baseline = listing()
            os.environ["GENERATION"] = "3-1"
            store("world")  # Interrupted between uploads.
            try:
                build(4, corrupt=True)
            except AssertionError:
                pass
            else:
                raise RuntimeError("corrupt pair unexpectedly accepted")
            assert baseline.items() <= listing().items()
            check(2, 1)
            r.rollback()
            check(1, 2)
            r.rollback()
            check(2, 1)
            assert baseline.items() <= listing().items()
            r.put(root + "1-1/keep.json", {"unrelated": True})
            build(5)
            check(5, 2)
            expected = {
                root + f"{n}-1/{file}"
                for n in (2, 5)
                for file in ("pair.json", "world.pmtiles", "detail.pmtiles")
            }
            assert set(listing()) == expected | {
                root + "current.json",
                root + "1-1/keep.json",
            }
            r.rollback()
            check(2, 5)
            r.rollback()
            check(5, 2)
            print("retention exercise passed", flush=True)
        finally:
            for key, tag in listing().items():
                if not key.startswith(root):
                    raise RuntimeError("unexpected test key")
                r.client().delete_object(**r.obj(key), IfMatch=tag)
            assert not listing()
            print("test prefix empty", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("world", type=Path)
    parser.add_argument("detail", type=Path)
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("assertions required")
    exercise(args.world, args.detail)

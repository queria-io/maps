"""Publish a pair atomically within a dedicated private bucket."""

import gzip
import hashlib
import json
import os
import re
import sys
from functools import cache
from pathlib import Path

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from mapbox_vector_tile.Mapbox.vector_tile_pb2 import tile
from pmtiles.reader import Reader

from storage import PART, Multipart

ROOT = "preview/atlas/"
CURRENT = ROOT + "current.json"


@cache
def client():
    ep = os.environ["ATLAS_ENDPOINT"]
    if not re.fullmatch(r"https://[0-9a-f]{32}\.r2\.cloudflarestorage\.com", ep):
        raise ValueError("invalid storage endpoint")
    return boto3.client(
        "s3",
        endpoint_url=ep,
        region_name="auto",
        config=Config(
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
            read_timeout=180,
            retries={"mode": "standard", "max_attempts": 6},
        ),
    )


def obj(key):
    return {"Bucket": os.environ["ATLAS_BUCKET"], "Key": key}


def generation():
    name = os.environ["GENERATION"]
    if not re.fullmatch(r"[0-9]+-[0-9]+", name):
        raise ValueError("invalid generation")
    return ROOT + name + "/"


def upload(kind):
    return Multipart(
        client(), os.environ["ATLAS_BUCKET"], generation() + kind + ".pmtiles"
    )


def put(key, value, tag=None):
    cond = {"IfMatch": tag} if tag else {"IfNoneMatch": "*"}
    client().put_object(
        **obj(key),
        **cond,
        Body=json.dumps(value, sort_keys=True).encode(),
        ContentType="application/json",
        CacheControl="no-store",
    )


def read(key):
    r = client().get_object(**obj(key))
    return json.loads(r["Body"].read()), r["ETag"]


def current():
    try:
        return read(CURRENT)
    except ClientError as e:
        if e.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
            raise
        return {"active": None, "previous": None}, None


def verify_file(info, kind, full):
    target = obj(info["key"])
    h = client().head_object(**target)
    assert h["ContentLength"] == info["bytes"] and h["ETag"].strip('"') == info["etag"]

    def fetch(p, n):
        b = (
            client()
            .get_object(**target, Range=f"bytes={p}-{p + n - 1}", IfMatch=h["ETag"])[
                "Body"
            ]
            .read()
        )
        assert len(b) == n
        return b

    if full:
        hashes = info["sha256_by_part"]
        assert len(hashes) == (info["bytes"] + PART - 1) // PART
        for i, digest in enumerate(hashes):
            assert (
                hashlib.sha256(
                    fetch(i * PART, min(PART, info["bytes"] - i * PART))
                ).hexdigest()
                == digest
            )
    r = Reader(fetch)
    header = r.header()
    assert header["max_zoom"] == 14 and header["min_zoom"] == (
        14 if kind == "detail" else 0
    )
    assert r.metadata()["vector_layers"]
    coords = [(14, 14552, 6451)]
    if kind == "world":
        coords.extend([(0, 0, 0), (12, 1206, 1539)])
    for z, x, y in coords:
        body = r.get(z, x, y)
        assert body and tile.FromString(gzip.decompress(body)).layers
    print("verified", kind, info["bytes"], "full" if full else "sample", flush=True)


def verify_pair(key, full=False):
    assert key.startswith(ROOT) and key.endswith("/pair.json")
    pair, _ = read(key)
    for kind in ("world", "detail"):
        verify_file(pair[kind], kind, full)
    return pair["date"]


def switch(expected, tag, target):
    date = verify_pair(target)
    state = {"active": target, "previous": expected["active"]}
    put(CURRENT, state, tag)
    seen, newtag = current()
    assert seen == state and verify_pair(seen["active"]) == date
    print("selected", date, flush=True)
    return state, newtag


def prune(state, tag):
    """Called only after a successful build under the workflow concurrency lock."""
    if not state.get("previous"):
        return
    pairs = (state["active"], state["previous"])
    if not tag or len(set(pairs)) != 2:
        raise RuntimeError("ambiguous retention roots")
    keep = set(pairs)
    pattern = re.escape(ROOT) + r"[0-9]+-[0-9]+/"
    for key in pairs:
        if not re.fullmatch(pattern + r"pair[.]json", key):
            raise RuntimeError("invalid retained manifest")
        # A migrated generation may reference an existing file outside its directory.
        verify_pair(key)
        pair, _ = read(key)
        keep.update(pair[kind]["key"] for kind in ("world", "detail"))

    def check_pointer():
        if current() != (state, tag):
            raise RuntimeError("selection changed during retention")

    check_pointer()
    pages = (
        client()
        .get_paginator("list_objects_v2")
        .paginate(Bucket=os.environ["ATLAS_BUCKET"], Prefix=ROOT)
    )
    managed = re.compile(pattern + r"(?:world[.]pmtiles|detail[.]pmtiles|pair[.]json)")
    pending = [
        entry
        for page in pages
        for entry in page.get("Contents", [])
        if managed.fullmatch(entry["Key"]) and entry["Key"] not in keep
    ]
    # Retire manifests first. A retry after interruption also finds orphaned files.
    for entry in sorted(
        pending, key=lambda item: not item["Key"].endswith("/pair.json")
    ):
        check_pointer()
        client().delete_object(**obj(entry["Key"]), IfMatch=entry["ETag"])
    print("retired objects", len(pending), flush=True)


def publish(pair, exercise):
    key = generation() + "pair.json"
    put(key, pair)
    verify_pair(key, True)
    old, tag = current()
    if old["active"]:
        if verify_pair(old["active"]) > pair["date"]:
            raise ValueError("older source")
    elif exercise:
        raise RuntimeError("no rollback baseline")
    new, tag = switch(old, tag, key)
    if exercise:
        restored, tag = switch(new, tag, new["previous"])
        assert restored["active"] == old["active"]
        again, tag = switch(restored, tag, restored["previous"])
        assert again == new
        print("rollback and reselect passed")
    prune(new, tag)


def finish():
    load = lambda name: json.loads(Path(name).read_text())
    info = load("build.json")
    src = load("work/source.json")
    assert info["sourceDate"] == src["date"] and info["sourceEtag"] == src["etag"]
    with upload("detail") as out, open("domestic-detail.pmtiles", "rb") as f:
        head = f.read(16384)
        out.write(head)
        for block in iter(lambda: f.read(PART), b""):
            out.write(block)
        detail = out.finish(head)
    assert detail["bytes"] == info["bytes"]
    publish(
        {
            "date": src["date"],
            "source": src["etag"],
            "world": load("work/world.json"),
            "detail": detail,
        },
        os.getenv("MODE") == "exercise",
    )


def rollback():
    old, tag = current()
    if not old["previous"]:
        raise ValueError("no previous generation")
    switch(old, tag, old["previous"])


if __name__ == "__main__":
    if sys.argv[1] == "rollback":
        rollback()
    else:
        finish()

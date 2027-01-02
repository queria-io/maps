"""Store immutable FDL files, then conditionally switch the private Maps catalog."""

import argparse
import base64
import csv
import hashlib
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID

from botocore.exceptions import BotoCoreError, ClientError
from release import client, obj

DIRECT = os.getenv("ATLAS_DIRECT") == "1"
ROOT = "preview/maps-credits-v1/" if DIRECT else "preview/maps-v2/"
INDEX = "datapackage.json"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def target(key):
    require(
        re.fullmatch(r"[a-zA-Z0-9_./=-]+", key)
        and ".." not in key
        and not key.startswith("/"),
        "invalid path",
    )
    return obj(ROOT + key)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def head(key):
    try:
        return client().head_object(**target(key), ChecksumMode="ENABLED")
    except ClientError as exc:
        if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
            raise
        return None


def verify(row, info):
    size, sha = row
    require(
        info
        and info["ContentLength"] == size
        and info.get("ChecksumSHA256") == base64.b64encode(bytes.fromhex(sha)).decode(),
        "missing or corrupt object",
    )


def put(key, row, path):
    remote = head(key)
    if remote is None:
        size, sha = row
        with path.open("rb") as stream:
            client().put_object(
                **target(key),
                Body=stream,
                ContentLength=size,
                ChecksumSHA256=base64.b64encode(bytes.fromhex(sha)).decode(),
                IfNoneMatch="*",
                ContentType="application/octet-stream",
            )
        remote = head(key)
    verify(row, remote)


def current():
    try:
        result = client().get_object(**target(INDEX))
    except ClientError as exc:
        if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
            raise
        return None, None, None
    meta = result["Metadata"]
    body = result["Body"].read()
    require(digest(body) == meta["active"], "current catalog mismatch")
    return meta["active"], meta.get("previous"), result["ETag"]


def retained_snapshot(path):
    """Keep all public asset references except the Atlas pair being replaced."""
    doc = json.loads(path.read_bytes())
    rows = [
        json.loads(line)
        for name in ("tiles.jsonl", "tile_sections.jsonl")
        for line in (path.parent / name).read_text().splitlines()
    ]
    references = {f"assets/{r['sha256']}": r["bytes"] for r in rows}
    assets = {
        r["path"]: r["bytes"] for r in doc["resources"] if r.get("fdl:role") == "asset"
    }
    require(references == assets, "snapshot rows and assets differ")
    keep = {
        f"assets/{r['sha256']}"
        for r in rows
        if r["name"] not in ("atlas", "atlas_detail")
    }
    return {
        "fdl:commit": doc["fdl:commit"],
        "resources": [r for r in doc["resources"] if r.get("path") in keep],
    }


def atlas_assets(directory, doc):
    resources = {r["name"]: r for r in doc["resources"]}

    def attachment(name):
        row = resources[name]
        sha = row["hash"].removeprefix("sha256:")
        require(
            re.fullmatch("[0-9a-f]{64}", sha)
            and row["path"] == f"assets/{sha}"
            and 0 < row["bytes"] < 1 << 20,
            "invalid Atlas document",
        )
        data = (directory / row["path"]).read_bytes()
        require(digest(data) == sha and len(data) == row["bytes"], "bad Atlas document")
        return data.decode("utf-8")

    notice = attachment("atlas-NOTICE.md")
    rows = list(csv.DictReader(attachment("atlas-files.csv").splitlines()))
    files = {r["path"]: (int(r["bytes"]), r["sha256"]) for r in rows}
    require(
        len(rows) == len(files) == 8
        and {r["filename"] for r in rows}
        == {f"{k}.pmtiles" for k in ("low", "z12", "z13", "q0", "q1", "q2", "q3", "detail")}
        and len({r["input_digest"] for r in rows}) == 1
        and rows[0]["input_digest"] in notice,
        "inconsistent Atlas documents",
    )
    return files


def inventory(directory, snapshot=None):
    catalog = (directory / INDEX).read_bytes()
    versions = json.loads(catalog)["resources"]
    require(len(versions) == 1, "expected an isolated FDL build")
    version = versions[0]
    cid = str(UUID(version["fdl:commit"]))
    require(version["path"] == f"datapackage-{cid}.json", "bad manifest")
    manifest = (directory / version["path"]).read_bytes()
    require("sha256:" + digest(manifest) == version["hash"], "bad manifest hash")
    doc = json.loads(manifest)
    assets = {
        r["path"]: (r["bytes"], r["hash"][7:])
        for r in doc["resources"]
        if r.get("fdl:role") == "asset"
    }
    require(len(assets) >= 8 and doc["fdl:commit"] == cid, "incomplete release")
    atlas = atlas_assets(directory, doc)
    require(atlas.items() <= assets.items(), "missing Atlas asset")
    if snapshot:
        base = {
            r["path"]: (r["bytes"], r["hash"][7:])
            for r in snapshot["resources"]
            if r.get("fdl:role") == "asset"
        }
        require(
            base and base | atlas == assets,
            "expected all Maps assets plus eight Atlas files",
        )
    records = {}
    for f in directory.rglob("*"):
        k = f.relative_to(directory).as_posix()
        if (
            not f.is_file()
            or k in (INDEX, "commits/HEAD", "rest/v1/config")
            or k.startswith(("releases/", "."))
        ):
            continue
        if k in assets:
            require(
                k == "assets/" + assets[k][1] and f.stat().st_size == assets[k][0],
                "bad asset",
            )
            records[k] = assets[k]
        else:
            require(f.stat().st_size < 32 << 20, "unexpected file")
            records[k] = (f.stat().st_size, digest(f.read_bytes()))
    require(assets.keys() <= records.keys(), "missing staged asset")
    return catalog, records


def descriptor(sha):
    require(re.fullmatch("[a-f0-9]{64}", sha), "bad generation")
    return "versions/" + sha + ".json"


def load(sha):
    result = client().get_object(**target(descriptor(sha)))
    data = json.loads(result["Body"].read())
    require(digest(data["catalog"].encode()) == sha, "bad release")
    return data


def verify_all(data):
    def check(item):
        key, row = item
        verify(row, head(key))

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(check, data["files"].items()))


def verify_downloads(directory, catalog):
    """Re-read the completed eight objects from R2, resuming failed ranges."""
    version = json.loads(catalog)["resources"][0]
    doc = json.loads((directory / version["path"]).read_bytes())
    files = atlas_assets(directory, doc)

    def download(item):
        key, (size, sha) = item
        require(key == "assets/" + sha and re.fullmatch("[0-9a-f]{64}", sha), "bad asset")
        checksum = hashlib.sha256()
        block = 16 << 20
        for start in range(0, size, block):
            end = min(start + block, size) - 1
            for attempt in range(3):
                try:
                    part = client().get_object(
                        **target(key), Range=f"bytes={start}-{end}"
                    )
                    try:
                        data = part["Body"].read()
                    finally:
                        part["Body"].close()
                    require(
                        part["ContentRange"] == f"bytes {start}-{end}/{size}"
                        and len(data) == end - start + 1, "short read"
                    )
                    break
                except (OSError, BotoCoreError, ClientError):
                    if attempt == 2:
                        raise
            checksum.update(data)
        require(checksum.hexdigest() == sha, "R2 download checksum mismatch")
        return size

    with ThreadPoolExecutor(4) as pool:
        total = sum(pool.map(download, files.items()))
    print("R2 download verified", len(files), total, flush=True)


def stage(directory, source, day, snapshot=None):
    catalog, records = inventory(directory, snapshot)
    sha = digest(catalog)
    data = {"catalog": catalog.decode(), "files": records, "source": source, "day": day}
    with ThreadPoolExecutor(4) as pool:
        list(
            pool.map(
                lambda key: put(key, records[key], directory / key), sorted(records)
            )
        )
    if DIRECT:
        verify_downloads(directory, catalog)
    raw = json.dumps(data, sort_keys=True).encode()
    key = descriptor(sha)
    if head(key) is None:
        client().put_object(
            **target(key), Body=raw, IfNoneMatch="*", ContentType="application/json"
        )
    require(json.loads(raw) == load(sha), "release changed")
    print("verified", sha, len(records))
    return sha


def switch(expected, sha, rollback=False):
    active, previous, etag = expected
    require(
        sha and sha != active and (not rollback or previous == sha),
        "no different release",
    )
    candidate = load(sha)
    if active:
        existing = load(active)
        if not rollback:
            require(
                candidate["day"] >= existing["day"], "older source requires rollback"
            )
        if not rollback:
            verify_all(existing)
    verify_all(candidate)
    metadata = {"active": sha}
    if active:
        metadata["previous"] = active
    condition = {"IfMatch": etag} if etag else {"IfNoneMatch": "*"}
    client().put_object(
        **target(INDEX),
        Body=candidate["catalog"].encode(),
        Metadata=metadata,
        ContentType="application/json",
        CacheControl="no-store",
        **condition,
    )
    now = current()
    require(now[:2] == (sha, active), "switch verification failed")
    print("active", sha, candidate["day"], "previous", active, flush=True)
    return now


def prune(now, retired):
    # Only a superseded generation from this serialized workflow can be removed.
    if not retired or not now[1] or retired in now[:2]:
        return
    keep = set()
    for sha in now[:2]:
        data = load(sha)
        verify_all(data)
        keep.update(data["files"])
    stale = set(load(retired)["files"]) - keep
    for key in sorted(stale) + [descriptor(retired)]:
        require(current() == now, "generation changed during cleanup")
        require(
            (key != INDEX and not key.startswith("versions/"))
            or key == descriptor(retired),
            "protected key",
        )
        client().delete_object(**target(key))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["build", "rollback", "exercise"])
    parser.add_argument("--store", type=Path)
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--day")
    args = parser.parse_args()
    require(
        os.environ.get("ATLAS_BUCKET", "").endswith("-private"),
        "private bucket required",
    )
    old = current()
    if args.mode == "rollback":
        switch(old, old[1], True)
    else:
        require(args.day and re.fullmatch(r"[0-9]{8}", args.day), "invalid day")
        snapshot = retained_snapshot(args.snapshot)
        if DIRECT and os.getenv("OPERATION") == "credits" and args.mode == "exercise" and old[0]:
            require(load(old[0])["source"] == snapshot["fdl:commit"], "base changed")
        new = stage(args.store, snapshot["fdl:commit"], args.day, snapshot)
        now = switch(old, new)
        if args.mode == "exercise" and old[0]:
            now = switch(switch(now, old[0], True), new, True)
        prune(now, old[1])

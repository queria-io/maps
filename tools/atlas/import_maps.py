"""Pin the public Maps release and stage its three complete tables for a private build."""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import duckdb

ROOT = "https://data.queria.io/datasets/queria/maps/"
TABLES = {
    "tilesets": "tiles.jsonl",
    "tileset_sections": "tile_sections.jsonl",
    "extents": "extents.csv",
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def get(key, start, size):
    check(
        re.fullmatch(r"[a-zA-Z0-9_./=-]+", key)
        and ".." not in key
        and not key.startswith("/"),
        "invalid key",
    )
    cmd = [
        "curl",
        "-fsS",
        "--connect-timeout",
        "15",
        "--max-time",
        "150",
        "--max-filesize",
        str(size),
    ]
    if start is not None:
        cmd.extend(["--range", f"{start}-{start + size - 1}"])
    else:
        cmd.extend(["--header", "Cache-Control: no-cache"])
    # Each retry needs fresh stdout. curl --retry cannot rewind a pipe after
    # a partial range, so it would concatenate the partial and complete bodies.
    for attempt in range(6):
        result = subprocess.run([*cmd, ROOT + key], check=False, stdout=subprocess.PIPE)
        if result.returncode == 0 and (start is None or len(result.stdout) == size):
            return result.stdout
        if attempt < 5:
            time.sleep(2**attempt)
    raise RuntimeError(f"download failed: {key} at {start}, curl {result.returncode}")


def pin(target):
    listing = json.loads(get("datapackage.json", None, 8 << 20))
    latest = listing["resources"][-1]
    check(
        "fdl:withdrawn" not in latest and "fdl:expired" not in latest,
        "release unavailable",
    )
    raw = get(latest["path"], None, 16 << 20)
    check(
        "sha256:" + hashlib.sha256(raw).hexdigest() == latest["hash"],
        "manifest hash mismatch",
    )
    doc = json.loads(raw)
    check(
        doc["name"] == "maps" and doc["fdl:commit"] == latest["fdl:commit"],
        "wrong release",
    )
    check(
        "fdl:withdrawn" not in doc and "fdl:expired" not in doc, "manifest unavailable"
    )
    target.write_bytes(raw)


def stage(folder, row):
    key = row["path"]
    check(
        re.fullmatch(r"(assets/[a-f0-9]{64}|tables/[a-zA-Z0-9_./=-]+[.]parquet)", key)
        and ".." not in key,
        "bad asset path",
    )
    path = folder / key
    path.parent.mkdir(parents=True, exist_ok=True)
    n = row["bytes"]
    check(0 < n < 5 * 2**30, "oversize asset")
    if not path.exists():
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            part = Path(tmp) / "partial"
            h = hashlib.sha256()
            with part.open("wb") as f:
                for i in range(0, n, 32 << 20):
                    check(shutil.disk_usage(folder).free > 9 * 2**30, "low disk space")
                    size = min(n - i, 32 << 20)
                    data = get(key, i, size)
                    h.update(data)
                    f.write(data)
            check(
                "sha256:" + h.hexdigest() == row["hash"], "download checksum mismatch"
            )
            part.rename(path)
    else:
        with path.open("rb") as f:
            check(
                path.stat().st_size == n
                and "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
                == row["hash"],
                "cached checksum mismatch",
            )
    return path


def tables(folder):
    doc = json.loads((folder / "snapshot.json").read_bytes())
    rows = {r["name"]: r for r in doc["resources"]}
    expected = {}
    retained = {}
    with duckdb.connect() as db:
        for name, filename in TABLES.items():
            files = rows["tilesets." + name]["fdl:files"]
            check(
                files and not any(f.get("deletes") for f in files),
                "expected complete Maps table",
            )
            table = db.read_parquet([str(stage(folder, f)) for f in files])
            check(
                table.count("*").fetchall()[0][0] == sum(f["rows"] for f in files),
                "unexpected row count",
            )
            if name == "extents":
                table.write_csv(str(folder / filename), header=True)
            else:
                for tileset, sha, size in table.project("name, sha256, bytes").fetchall():
                    asset = rows["assets/" + sha]
                    check(
                        asset["bytes"] == size
                        and asset["hash"] == "sha256:" + sha
                        and asset["path"] == "assets/" + sha
                        and asset["fdl:role"] == "asset",
                        "wrong asset",
                    )
                    expected[sha] = asset
                    if tileset not in ("atlas", "atlas_detail"):
                        retained[sha] = asset
                table.create_view("export_rows", replace=True)
                db.execute(
                    "COPY export_rows TO ? (FORMAT JSON, ARRAY false)",
                    [str(folder / filename)],
                )
    check(
        set(expected)
        == {r["path"][7:] for r in rows.values() if r.get("fdl:role") == "asset"},
        "incomplete Maps import",
    )
    print("maps", doc["fdl:commit"], len(expected), flush=True)
    return retained


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    args.folder.mkdir(parents=True)
    pin(args.folder / "snapshot.json")
    files = tables(args.folder)
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda row: stage(args.folder, row), files.values()))

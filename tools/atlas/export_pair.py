"""Materialize the exact eight reviewed files from private storage. No writes to R2."""
import argparse
import csv
import hashlib
import json
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import private_maps as storage
from private_maps import require


def export_pair(generation, destination):
    require(storage.DIRECT and os.environ["ATLAS_BUCKET"].endswith("-private"), "private preview required")
    require(not destination.exists(), "destination already exists")
    before = storage.current()
    require(generation in before[:2], "expected the current or previous generation")
    release = storage.load(generation)
    versions = json.loads(release["catalog"])["resources"]
    require(len(versions) == 1, "unexpected version count")
    version = versions[0]
    commit = str(UUID(version["fdl:commit"]))
    require(version["path"] == f"datapackage-{commit}.json", "unexpected manifest path")
    with TemporaryDirectory(dir=destination.parent) as tmp:
        root = Path(tmp)
        def fetch(row, output, limit):
            key = row["path"]
            require(0 < row["bytes"] < limit, "invalid file size")
            storage.client().download_file(**storage.target(key), Filename=str(output))
            with output.open("rb") as stream:
                checksum = hashlib.file_digest(stream, "sha256").hexdigest()
            require(row["hash"] == "sha256:" + checksum and output.stat().st_size == row["bytes"], "checksum mismatch")

        manifest = root / "manifest.json"
        # FDL version entries may omit the manifest length.
        size = storage.head(version["path"])["ContentLength"]
        fetch(dict(version, bytes=size), manifest, 16 << 20)
        doc = json.loads(manifest.read_bytes())
        require(doc["fdl:commit"] == commit, "different FDL commit")
        for name in ("atlas-files.csv", "atlas-NOTICE.md"):
            attachment, = [r for r in doc["resources"] if r["name"] == name]
            require(attachment["path"] == "assets/" + attachment["hash"].removeprefix("sha256:"), "invalid document")
            fetch(attachment, root / name, 1 << 20)
        files = list(csv.DictReader((root / "atlas-files.csv").read_text().splitlines()))
        names = {k + ".pmtiles" for k in ("low", "detail", "z12", "z13", "q0", "q1", "q2", "q3")}
        require(len(files) == 8 and {r["filename"] for r in files} == names, "invalid filenames")
        assets = {r["path"]: r for r in doc["resources"] if r.get("fdl:role") == "asset"}
        for row in files:
            asset = assets[row["path"]]
            require(row["path"] == "assets/" + row["sha256"] and asset["hash"] == "sha256:" + row["sha256"]
                    and int(row["bytes"]) == asset["bytes"], "asset mismatch")
            require(shutil.disk_usage(root).free > asset["bytes"] + 14 * 2**30, "insufficient disk")
            fetch(asset, root / row["filename"], 5 * 2**30)
        require(storage.current() == before, "preview changed during download")
        (root / "catalog.json").write_text(release["catalog"])
        root.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("generation")
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    export_pair(args.generation, args.directory)

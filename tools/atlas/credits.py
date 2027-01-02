"""Credit each Atlas archive and migrate a local eight-file generation atomically."""

import argparse
import gzip
import json
import shutil
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

LICENSE = "ODbL-1.0"
LICENSE_URL = "https://opendatacommons.org/licenses/odbl/1-0/"
DATASET_URL = "https://queria.io/datasets/queria/maps"
OSM_URL = "https://www.openstreetmap.org/copyright"
ATTRIBUTION = (
    f'<a href="{OSM_URL}">© OpenStreetMap contributors</a> · '
    f'<a href="{LICENSE_URL}">ODbL 1.0</a> · '
    '<a href="https://protomaps.com/">Protomaps</a> · '
    '<a href="https://www.naturalearthdata.com/">Natural Earth</a>'
)


def with_credits(meta, key):
    day = date.fromisoformat(meta.get("source_date") or "")
    if not meta.get("source_etag") or meta["source_date"] != day.strftime("%Y%m%d"):
        raise ValueError(f"{key}: expected source ETag and YYYYMMDD")
    credited = dict(meta)
    if meta.get("attribution") and meta["attribution"] != ATTRIBUTION:
        credited.setdefault("source_attribution", meta["attribution"])
    credited.update(
        attribution=ATTRIBUTION,
        license=LICENSE,
        license_url=LICENSE_URL,
        license_scope="OpenStreetMap-derived database",
        source_url=f"https://build.protomaps.com/{day:%Y%m%d}.pmtiles",
        source_notices="https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md",
        dataset_url=DATASET_URL,
        modifications=(
            "Queria extracted Japan-area z14 detail and filtered features and attributes."
            if key == "detail"
            else "Queria filtered features and attributes and split the world by zoom and region."
        ),
    )
    return credited


def validate_credits(meta, key):
    if with_credits(meta, key) != meta:
        raise ValueError(f"{key}: missing or inconsistent Atlas credits")


def read_metadata(path):
    from pmtiles.tile import Compression, deserialize_header

    with path.open("rb") as f:
        header = deserialize_header(f.read(127))
        if header["internal_compression"] != Compression.GZIP:
            raise ValueError(f"{path}: expected gzip")
        f.seek(header["metadata_offset"])
        return header, json.loads(gzip.decompress(f.read(header["metadata_length"])))


def rewrite(path, output, header, meta):
    """Only metadata size changes. Preserve all relative tile and leaf offsets."""
    from pmtiles.tile import serialize_header

    packed = gzip.compress(json.dumps(meta).encode(), mtime=0)
    start = header["metadata_offset"]
    end = start + header["metadata_length"]
    if not 127 <= start < end <= path.stat().st_size:
        raise ValueError(f"{path}: invalid metadata range")
    updated = dict(header, metadata_length=len(packed))
    for part in ("root", "leaf_directory", "tile_data"):
        offset = header[part + "_offset"]
        if offset >= end:
            updated[part + "_offset"] += len(packed) - header["metadata_length"]
        elif offset + header[part + "_length"] > start:
            raise ValueError(f"{path}: overlapping {part}")
    with path.open("rb") as src, output.open("xb") as dst:
        dst.write(serialize_header(updated))
        src.seek(127)
        while src.tell() < start:
            chunk = src.read(min(4 << 20, start - src.tell()))
            if not chunk:
                raise ValueError(f"{path}: truncated input")
            dst.write(chunk)
        dst.write(packed)
        src.seek(end)
        shutil.copyfileobj(src, dst, length=4 << 20)


def migrate(source, output):
    from shards import NAMES, digest

    if output.exists():
        raise FileExistsError(output)
    keys = (*NAMES[1:], "detail", "low")
    paths = {k: source / f"{k}.pmtiles" for k in keys}
    inputs = {k: read_metadata(path) for k, path in paths.items()}
    detail = inputs["detail"][1]
    snapshot = {k: detail[k] for k in ("source_date", "source_etag")}
    if any(
        meta.get(k, v) != v for _, meta in inputs.values() for k, v in snapshot.items()
    ):
        raise ValueError("source snapshot mismatch")
    if inputs["low"][1]["atlas"] != {k: digest(paths[k]) for k in keys[:-1]}:
        raise ValueError("Atlas input hashes do not match low.pmtiles")
    hashes = {}
    with TemporaryDirectory(dir=output.parent) as tmp:
        for key in keys:
            path = paths[key]
            if shutil.disk_usage(tmp).free < path.stat().st_size + 8 * 2**30:
                raise RuntimeError("disk guard")
            header, original = inputs[key]
            # Older replay archives only have the snapshot in the linked detail.
            meta = with_credits(snapshot | original, key)
            if key == "low":
                meta["atlas"] = hashes.copy()
            dest = Path(tmp) / path.name
            rewrite(path, dest, header, meta)
            if read_metadata(dest)[1] != meta:
                raise ValueError(f"{key}: metadata read-back failed")
            hashes[key] = digest(dest)
            print(path.name, dest.stat().st_size, hashes[key], flush=True)
        Path(tmp).rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    migrate(args.source, args.output)

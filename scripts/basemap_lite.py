# /// script
# requires-python = ">=3.13"
# dependencies = ["mapbox-vector-tile==2.3.0", "pmtiles==3.8.2"]
# ///
"""uv run scripts/basemap_lite.py basemap.pmtiles basemap-lite.pmtiles

Also accepts a directory of z/x/y.mvt files. Keep the original MVT geometry
commands, layer extents and feature order. The land color belongs to the style.
"""

import argparse
import gzip
from functools import lru_cache
import math
import tempfile
from pathlib import Path

from mapbox_vector_tile.Mapbox.vector_tile_pb2 import tile
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import write

FIELDS = {
    "boundaries": {"kind_detail": "Number"},
    "water": {"kind": "String"},
    "places": {
        "kind": "String", "name": "String", "name:ja": "String",
        "sort_key": "Number", "population_rank": "Number", "min_zoom": "Number",
    },
}


def filter_mvt(raw):
    source = tile.FromString(gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw)
    result = tile()
    for layer in source.layers:
        if layer.name not in FIELDS:
            continue
        out = tile.layer(name=layer.name, version=layer.version, extent=layer.extent)
        keys, values = {}, {}
        for feature in layer.features:
            tags = {layer.keys[k]: v for k, v in zip(feature.tags[::2], feature.tags[1::2], strict=True)}
            kind = layer.values[tags["kind"]].string_value if "kind" in tags else None
            if layer.name == "places" and kind not in ("country", "region", "locality"):
                continue
            if layer.name == "water" and feature.type != tile.Polygon and kind != "river":
                continue
            if layer.name == "boundaries" and "kind_detail" not in tags:
                continue
            kept = out.features.add()
            kept.CopyFrom(feature)
            del kept.tags[:]
            for name, idx in tags.items():
                if name not in FIELDS[layer.name]:
                    continue
                if layer.name == "water" and kind != "river":
                    continue
                if name == "name" and "name:ja" in tags:
                    continue
                if name == "min_zoom" and "sort_key" in tags:
                    continue
                if name not in keys:
                    keys[name] = len(out.keys)
                    out.keys.append(name)
                if idx not in values:
                    values[idx] = len(out.values)
                    out.values.append(layer.values[idx])
                kept.tags.extend((keys[name], values[idx]))
        if out.features:
            result.layers.append(out)
    return result.SerializeToString()


def files(root):
    paths = {tuple(map(int, p.relative_to(root).with_suffix("").parts)): p
             for p in root.glob("*/*/*.mvt")}
    for xyz in sorted(paths, key=lambda xyz: zxy_to_tileid(*xyz)):
        yield xyz, paths[xyz].read_bytes()


def coordinates(z, x, y):
    scale = 2 ** z
    return x / scale * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / scale))))


def build(rows, output, attribution, bounds=None):
    # Adjacent ocean tiles often share the same payload. Keep the cache local to a build.
    @lru_cache(maxsize=128)
    def compress(raw):
        data = filter_mvt(raw)
        return gzip.compress(data, compresslevel=6, mtime=0) if data else None

    west, south, east, north = 180, 90, -180, -90
    count = 0
    with write(output) as archive:
        for (z, x, y), raw in rows:
            reduced = compress(raw)
            if not reduced:
                continue
            archive.write_tile(zxy_to_tileid(z, x, y), reduced)
            count += 1
            if bounds:
                continue
            left, top = coordinates(z, x, y)
            right, bottom = coordinates(z, x+1, y+1)
            west, south, east, north = min(west, left), min(south, bottom), max(east, right), max(north, top)
        if not count:
            raise ValueError("No matching tiles")
        archive.finalize({
            "tile_type": TileType.MVT, "tile_compression": Compression.GZIP,
            "min_lon_e7": round(west * 1e7), "min_lat_e7": round(south * 1e7),
            "max_lon_e7": round(east * 1e7), "max_lat_e7": round(north * 1e7),
            **(bounds or {}),
        }, {
            "name": "basemap-lite", "attribution": attribution,
            "vector_layers": [{"id": name, "fields": fields} for name, fields in FIELDS.items()],
        })
    return count


def convert(source, output, attribution=""):
    if source.resolve() == output.resolve():
        raise ValueError("Choose a separate output path")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        path = Path(tmp) / "out.pmtiles"
        if source.is_dir():
            count = build(files(source), path, attribution)
        else:
            with source.open("rb") as f:
                read = MmapSource(f)
                reader = Reader(read)
                header = reader.header()
                if header["tile_type"] != TileType.MVT or header["tile_compression"] not in (Compression.GZIP, Compression.NONE):
                    raise ValueError("Expected gzip or plain MVT")
                bounds = {k: header[k] for k in ("min_lon_e7", "min_lat_e7", "max_lon_e7", "max_lat_e7")}
                count = build(all_tiles(read), path, attribution or reader.metadata().get("attribution", ""), bounds)
        path.replace(output)
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--attribution", default="")
    args = parser.parse_args()
    print(convert(args.source, args.output, args.attribution), "tiles")

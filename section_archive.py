"""Write the PMTiles archive that describes a tileset's section assets."""

import gzip
import json
import math
import struct
import urllib.request
from pathlib import Path
from typing import BinaryIO

# PMTiles v3 uses a fixed 127-byte little-endian header.
# https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
HEADER = struct.Struct("<8s11Q6B4iB2i")
MAGIC = b"PMTiles\x03"
UNCOMPRESSED = 1
GZIP = 2
MVT = 1
COORDINATE_SCALE = 10_000_000
MERCATOR_LIMIT = 85.0511287798066


def _read_header(stream: BinaryIO) -> bytes:
    header = stream.read(HEADER.size)
    if len(header) != HEADER.size or not header.startswith(MAGIC):
        raise ValueError(f"{stream.name}: expected PMTiles v3")
    return header


def has_tiles(path: Path) -> bool:
    with path.open("rb") as stream:
        header = _read_header(stream)
    addressed_tiles, = struct.unpack_from("<Q", header, 72)
    return addressed_tiles > 0


def _read_range(url: str, offset: int, size: int) -> bytes:
    request = urllib.request.Request(url, headers={"Range": f"bytes={offset}-{offset + size - 1}"})
    with urllib.request.urlopen(request, timeout=60) as response:
        if response.status != 206 or len(data := response.read(size)) != size:
            raise ValueError(f"Expected {size} bytes at {offset} from {url}")
        return data


def _section_info(path: Path, remote: str | None = None) -> tuple[int, int, list[int], dict]:
    if remote and not path.exists():
        url = f"{remote}/{path.name}"
        header = _read_range(url, 0, HEADER.size)
        if not header.startswith(MAGIC):
            raise ValueError(f"{url}: expected PMTiles v3")
        offset, size = struct.unpack_from("<2Q", header, 24)
        metadata = _read_range(url, offset, size)
    else:
        with path.open("rb") as stream:
            header = _read_header(stream)
            metadata_offset, metadata_size = struct.unpack_from("<2Q", header, 24)
            stream.seek(metadata_offset)
            metadata = stream.read(metadata_size)
    compression = header[97]
    if compression == GZIP:
        metadata = gzip.decompress(metadata)
    elif compression != UNCOMPRESSED:
        raise ValueError(f"{path}: unsupported PMTiles compression {compression}")
    minzoom, maxzoom, *bounds = struct.unpack_from("<2B4i", header, 100)
    return minzoom, maxzoom, bounds, json.loads(metadata)


def _merge_layers(layers: dict[str, dict], vector_layers: list[dict]) -> None:
    for layer in vector_layers:
        merged = layers.setdefault(layer["id"], {**layer, "fields": {}})
        merged["fields"].update(layer.get("fields", {}))
        if "minzoom" in layer:
            merged["minzoom"] = min(merged.get("minzoom", layer["minzoom"]), layer["minzoom"])
        if "maxzoom" in layer:
            merged["maxzoom"] = max(merged.get("maxzoom", layer["maxzoom"]), layer["maxzoom"])


def _tile_id(zoom: int, center_lon: int, center_lat: int) -> int:
    side = 1 << zoom
    lon = center_lon / COORDINATE_SCALE
    lat = max(-MERCATOR_LIMIT, min(MERCATOR_LIMIT, center_lat / COORDINATE_SCALE))
    x = max(0, min(side - 1, int((lon + 180) / 360 * side)))
    y = max(0, min(side - 1, int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * side / 2)))
    tile_id = (side * side - 1) // 3
    # PMTiles orders tiles by a Hilbert curve within each zoom level.
    step = side >> 1
    while step:
        east, south = int(bool(x & step)), int(bool(y & step))
        tile_id += step * step * ((3 * east) ^ south)
        if not south:
            if east:
                x, y = step - 1 - x, step - 1 - y
            x, y = y, x
        step >>= 1
    return tile_id


def _varint(value: int) -> bytes:
    data = bytearray()
    while value >= 128:
        data.append((value & 127) | 128)
        value >>= 7
    data.append(value)
    return bytes(data)


def write_section_archive(path: Path, sections: dict[str, str], assets: Path, remote: str | None = None) -> None:
    """Write the extent and vector metadata for the sections at their asset digests."""
    if not sections:
        raise ValueError("A section archive needs at least one section")

    minzoom, maxzoom = 255, 0
    west, south = 180 * COORDINATE_SCALE, 90 * COORDINATE_SCALE
    east, north = -west, -south
    layers: dict[str, dict] = {}
    attributions: set[str] = set()
    for digest in sorted(set(sections.values())):
        low, high, bounds, meta = _section_info(assets / digest, remote)
        minzoom, maxzoom = min(minzoom, low), max(maxzoom, high)
        west, south = min(west, bounds[0]), min(south, bounds[1])
        east, north = max(east, bounds[2]), max(north, bounds[3])
        _merge_layers(layers, meta.get("vector_layers", []))
        if attribution := meta.get("attribution"):
            attributions.add(attribution)

    center_lon, center_lat = (west + east) // 2, (south + north) // 2
    metadata = gzip.compress(
        json.dumps(
            {
                "sections": sections,
                "vector_layers": list(layers.values()),
                "attribution": ", ".join(sorted(attributions)),
                "minzoom": minzoom,
                "maxzoom": maxzoom,
                "bounds": [edge / COORDINATE_SCALE for edge in (west, south, east, north)],
                "center": [center_lon / COORDINATE_SCALE, center_lat / COORDINATE_SCALE, minzoom],
            },
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode(),
        mtime=0,
    )

    # v3 requires a nonempty root directory. Both zoom endpoints can share an empty MVT.
    empty_tile = gzip.compress(b"", mtime=0)
    tile_ids = [_tile_id(zoom, center_lon, center_lat) for zoom in sorted({minzoom, maxzoom})]
    count = len(tile_ids)
    deltas = [tile_ids[0], *(right - left for left, right in zip(tile_ids, tile_ids[1:]))]
    # Entry count, tile ID deltas, run lengths, compressed lengths, then offset + 1.
    run_lengths = offsets = [1] * count
    lengths = [len(empty_tile)] * count
    directory = gzip.compress(
        b"".join(map(_varint, [count, *deltas, *run_lengths, *lengths, *offsets])), mtime=0
    )
    metadata_offset = HEADER.size + len(directory)
    tile_offset = metadata_offset + len(metadata)
    header = HEADER.pack(
        MAGIC,
        HEADER.size, len(directory),
        metadata_offset, len(metadata),
        tile_offset, 0,
        tile_offset, len(empty_tile),
        count, count, 1,
        1, GZIP, GZIP, MVT, minzoom, maxzoom,
        west, south, east, north,
        minzoom, center_lon, center_lat,
    )
    path.write_bytes(header + directory + metadata + empty_tile)

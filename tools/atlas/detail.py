"""Read the common Protomaps snapshot directly. No intermediate Japan archive."""

import gzip
import hashlib
import io
import json
import math
import tempfile
import time
from collections import Counter, deque
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from pmtiles.tile import (
    Compression,
    TileType,
    deserialize_directory,
    deserialize_header,
    zxy_to_tileid,
)
from pmtiles.writer import Writer, finalize_header

import convert as src
from credits import with_credits
from filter_detail import reduce

BBOX = (122.5, 20.2, 154.1, 45.7)


def xy(x, y):
    return int(16384 * (180 + x) / 360), int(
        8192 * (1 - math.asinh(math.tan(math.radians(y))) / math.pi)
    )


def intervals():
    x0, y0 = xy(BBOX[0], BBOX[3])
    x1, y1 = xy(BBOX[2], BBOX[1])

    def visit(x, y, n):
        if x > x1 or y > y1 or x + n <= x0 or y + n <= y0:
            return
        if x0 <= x and y0 <= y and x + n - 1 <= x1 and y + n - 1 <= y1:
            a = zxy_to_tileid(14, x, y)
            base = (4**14 - 1) // 3
            a = base + (a - base) // (n * n) * (n * n)
            yield a, a + n * n
            return
        m = n // 2
        for i in (0, m):
            for j in (0, m):
                yield from visit(x + i, y + j, m)

    out = []
    for a, b in sorted(visit(0, 0, 16384)):
        if out and a == out[-1][1]:
            out[-1] = (out[-1][0], b)
        else:
            out.append((a, b))
    assert sum(b - a for a, b in out) == 2023234
    return out


def plan():
    data = (src.D / "index").read_bytes()
    h = deserialize_header(data[:127])
    roots = deserialize_directory(data[127 : 127 + h["root_length"]])
    ranges = intervals()
    i = 0
    for j, e in enumerate(roots):
        if i == len(ranges):
            break
        if j + 1 < len(roots) and roots[j + 1].tile_id <= ranges[i][0]:
            continue
        p = 16384 + e.offset
        for leaf in deserialize_directory(data[p : p + e.length]):
            end = leaf.tile_id + leaf.run_length
            while i < len(ranges) and ranges[i][0] < end:
                a, b = ranges[i]
                start = max(a, leaf.tile_id)
                count = min(b, end) - start
                assert count > 0
                yield start, count, h["tile_data_offset"] + leaf.offset, leaf.length
                if b > end:
                    break
                i += 1
    assert i == len(ranges)


def batches(coords):
    start = end = None
    chunk = []
    for p, n in sorted({(p, n) for _, _, p, n in coords}):
        if chunk and (p - end > 131072 or p + n - start > 8 * 1024**2):
            yield start, end - start, chunk
            chunk = []
        if not chunk:
            start = p
        chunk.append((p, n))
        end = p + n
    if chunk:
        yield start, end - start, chunk


def job(batch):
    p, n, items = batch
    body = src.get(p, n)
    return [(a, *reduce(body[a - p : a - p + l])) for a, l in items]


def run():
    begin = time.monotonic()
    src.guard()

    coords = list(plan())
    total = sum(c for _, c, _, _ in coords)
    assert total == 2023234
    tasks = list(batches(coords))
    size = sum(t[1] for t in tasks)
    print("plan", len(coords), total, len(tasks), size, flush=True)
    assert size < 2500000000
    result = {}
    with ProcessPoolExecutor(5) as pool:
        q = deque()

        def consume():
            for pos, raw, c in q.popleft().result():
                if raw:
                    result[pos] = (raw, c)

        for i, batch in enumerate(tasks):
            q.append(pool.submit(job, batch))
            if len(q) >= 12:
                consume()
            if i % 20 == 0:
                print(i, len(tasks), round(time.monotonic() - begin, 2), flush=True)
        while q:
            consume()
    writer = Writer(io.BytesIO())
    writer.tile_f.close()
    writer.tile_f = io.BytesIO()
    counts = Counter()
    for a, num, pos, n in coords:
        if pos not in result:
            continue
        raw, c = result[pos]
        for k, v in c.items():
            counts[k] += num * v
        for j in range(num):
            writer.write_tile(a + j, raw)
    assert {"roads", "pois", "water", "landuse"} <= set(counts)
    raw = (src.D / "metadata").read_bytes()
    m = json.loads(gzip.decompress(raw))
    metadata = {
        "name": "Queria Japan detail",
        "attribution": m.get("attribution")
        or "© OpenStreetMap contributors · Protomaps · Natural Earth",
        "source_date": src.manifest["date"],
        "source_etag": src.manifest["etag"],
        "vector_layers": [],
    }
    for layer in m["vector_layers"]:
        if layer["id"] in counts:
            layer.update(minzoom=14, maxzoom=14)
            layer["fields"] = {
                k: v
                for k, v in layer["fields"].items()
                if not k.startswith("name:") or k in ("name:ja", "name:en")
            }
            metadata["vector_layers"].append(layer)
    assert len(metadata["vector_layers"]) == len(counts)
    metadata = with_credits(metadata, "detail")
    header = dict(
        zip(
            ("min_lon_e7", "min_lat_e7", "max_lon_e7", "max_lat_e7"),
            [round(n * 1e7) for n in BBOX],
        )
    )
    header.update(
        tile_type=TileType.MVT,
        tile_compression=Compression.GZIP,
        center_zoom=14,
        center_lon_e7=1397670000,
        center_lat_e7=356810000,
    )
    head = b"".join(
        finalize_header(
            header,
            writer.addressed_tiles,
            writer.tile_entries,
            len(writer.hash_to_offset),
            metadata,
            writer.clustered,
            writer.offset,
        )
    )
    payload = writer.tile_f.getbuffer()
    sha = hashlib.sha256(head)
    sha.update(payload)
    src.guard()
    dest = Path("domestic-detail.pmtiles")
    with tempfile.TemporaryDirectory(dir=".") as tmp:
        f = Path(tmp) / "new.pmtiles"
        with f.open("wb") as w:
            w.write(head)
            w.write(payload)
        f.replace(dest)
    payload.release()
    info = {
        "seconds": time.monotonic() - begin,
        "sourceDate": src.manifest["date"],
        "sourceEtag": src.manifest["etag"],
        "sourceTileBytes": src.manifest["size"],
        "scanned": total,
        "ranges": len(tasks),
        "requestedTileBytes": size,
        "bytes": dest.stat().st_size,
        "sha256": sha.hexdigest(),
        "tiles": writer.addressed_tiles,
        "unique": len(writer.hash_to_offset),
        "features": counts,
    }
    Path("build.json").write_text(json.dumps(info, indent=2))
    print(info["bytes"], info["seconds"], counts)


if __name__ == "__main__":
    run()

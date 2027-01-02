"""Stream one immutable clustered Protomaps snapshot into private R2."""

import concurrent.futures as cf
import gzip
import hashlib
import json
import re
import subprocess
import time

from pmtiles.tile import (
    Compression,
    Entry,
    TileType,
    deserialize_directory,
    deserialize_header,
    serialize_directory,
    serialize_header,
)

PART = 64 * 1024**2
HEAD = 16384


def require(condition, msg):
    if not condition:
        raise RuntimeError(msg)


def digest(b):
    return hashlib.sha256(b).hexdigest()


def request(url, start, n, tag=None):
    require(0 < n <= PART, "oversize range")
    data = bytearray()
    for trial in range(10):
        pos = start + len(data)
        args = [
            "curl",
            "-fsS",
            "--max-filesize",
            str(n - len(data)),
            "--speed-limit",
            "180000",
            "--speed-time",
            "15",
            "--max-time",
            "150",
            "--connect-timeout",
            "15",
            "--range",
            f"{pos}-{start + n - 1}",
            "-D",
            "-",
            url,
        ]
        if tag:
            args += ["-H", "If-Match: " + tag]
        r = subprocess.run(args, check=False, capture_output=True)
        if r.returncode in (0, 18, 28, 56) and b"\r\n\r\n" in r.stdout:
            raw = r.stdout
            while raw.startswith(b"HTTP/"):
                header, _sep, raw = raw.partition(b"\r\n\r\n")
                if b" 206 " in header or header.split(b"\r\n")[0].endswith(b" 206"):
                    break
            headers = header.decode("latin1")
            m = re.search(r"(?im)^etag:\s*([^\r\n]+)", headers)
            cr = re.search(r"(?im)^content-range:\s*bytes (\d+)-(\d+)/(\d+)", headers)
            require(
                m
                and cr
                and int(cr[1]) == pos
                and int(cr[2]) == start + n - 1
                and len(raw) <= n - len(data),
                "incorrect Content-Range or missing ETag",
            )
            require(not tag or m[1] == tag, "source changed")
            tag = m[1]
            data.extend(raw)
            if len(data) == n:
                return bytes(data), tag
        time.sleep(min(8, 1 + trial))
    raise RuntimeError(f"Range failed at offset {start}")


def scan(buf, cut):
    entries = deserialize_directory(buf)
    if cut:
        entries = [e for e in entries if e.tile_id < cut]
        entries[-1].run_length = min(entries[-1].run_length, cut - entries[-1].tile_id)
        buf = serialize_directory(entries)
    return entries, buf


def plan(url, z):
    head, tag = request(url, 0, HEAD)
    h = deserialize_header(head[:127])
    require(
        h["clustered"]
        and h["tile_data_offset"] == HEAD
        and h["tile_type"] == TileType.MVT
        and h["internal_compression"] == Compression.GZIP,
        "unsupported source",
    )
    limit = (4 ** (z + 1) - 1) // 3
    roots = [
        e
        for e in deserialize_directory(
            head[h["root_offset"] : h["root_offset"] + h["root_length"]]
        )
        if e.tile_id < limit
    ]
    require(
        roots and all(not e.run_length for e in roots) and z <= h["max_zoom"],
        "expected leaf directories",
    )
    size = roots[-1].offset + roots[-1].length
    meta = json.loads(
        gzip.decompress(
            request(url, h["metadata_offset"], h["metadata_length"], tag)[0]
        )
    )
    for layer in meta.get("vector_layers", []):
        if "maxzoom" in layer:
            layer["maxzoom"] = min(layer["maxzoom"], z)
    if "vector_layers" in meta:
        meta["vector_layers"] = [
            l for l in meta["vector_layers"] if l.get("minzoom", 0) <= z
        ]
    meta["maxzoom"] = z
    meta = gzip.compress(
        json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode(), mtime=0
    )
    print("source directory", size, len(roots), flush=True)

    def fetch(i):
        return request(url, h["leaf_directory_offset"] + i, min(PART, size - i), tag)[0]

    with cf.ThreadPoolExecutor(3) as pool:
        raw = b"".join(pool.map(fetch, range(0, size, PART)))
    leaves = bytearray()
    processed = []
    cursor = end = contents = groups = 0
    for i, d in enumerate(roots):
        entries, data = scan(
            raw[d.offset : d.offset + d.length], limit if i == len(roots) - 1 else 0
        )
        for e in entries:
            require(e.tile_id == cursor and e.run_length > 0, "tile id discontinuity")
            cursor += e.run_length
            if e.offset == end:
                end += e.length
                contents += 1
            else:
                require(e.offset + e.length <= end, "tile data gap")
        groups += len(entries)
        processed.append(Entry(d.tile_id, len(leaves), len(data), 0))
        leaves.extend(data)
        if i % 200 == 0:
            print("index", i, cursor, end, flush=True)
    require(cursor == limit and end <= h["tile_data_length"], "invalid zoom cutoff")
    root = serialize_directory(processed)
    require(len(root) + 127 <= HEAD, "oversize root")
    h.update(
        root_offset=127,
        root_length=len(root),
        tile_data_length=end,
        metadata_offset=HEAD + end,
        metadata_length=len(meta),
        leaf_directory_offset=HEAD + end + len(meta),
        leaf_directory_length=len(leaves),
        addressed_tiles_count=cursor,
        tile_contents_count=contents,
        tile_entries_count=groups,
        max_zoom=z,
    )
    return (serialize_header(h) + root).ljust(HEAD, b"\0"), meta + leaves, tag, end

"""Build seven clustered archives without materializing the global archive."""

import argparse
import bisect
import gzip
import hashlib
import json
import mmap
import shutil
from contextlib import ExitStack
from pathlib import Path

from pmtiles.tile import (
    Entry,
    deserialize_directory,
    deserialize_header,
    serialize_directory,
    serialize_header,
)

from upstream import HEAD, require

NAMES = ("low", "z12", "z13", "q0", "q1", "q2", "q3")
# Each quarter of the z14 Hilbert curve is a hemisphere pair: NW, SW, SE, NE.
BOUNDS = [(4**z - 1) // 3 for z in (0, 12, 13)] + [
    (4**14 - 1) // 3 + i * 4**13 for i in range(5)
]
LIMIT = 5 * 2**30


def digest(path):
    require(0 < path.stat().st_size < LIMIT, f"invalid asset size: {path.name}")
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


class Pending:
    """Accept one newly converted tile from assemble.rows at a time."""

    def __init__(self):
        self.end = HEAD
        self.body = None

    def tell(self):
        return self.end

    def flush(self):
        pass

    def write(self, body):
        require(self.body is None, "unconsumed tile")
        self.end += len(body)
        self.body = body

    def take(self, pos, length):
        require(self.end == HEAD + pos + length, "unclustered input")
        body, self.body = self.body, None
        return body


class Layout:
    """Translate virtual body offsets using only discontinuities caused by copies."""

    def __init__(self):
        self.starts = []
        self.locations = []

    def record(self, pos, f, local):
        delta = local - pos
        if not self.locations or self.locations[-1] != (f, delta):
            self.starts.append(pos)
            self.locations.append((f, delta))

    def lookup(self, pos):
        i = bisect.bisect_right(self.starts, pos) - 1
        require(i >= 0, "invalid tile reference")
        f, delta = self.locations[i]
        return f, pos + delta


def finish(f, header, metadata):
    meta = gzip.compress(json.dumps(metadata).encode(), mtime=0)
    f.seek(0, 2)
    header.update(metadata_offset=f.tell(), metadata_length=len(meta))
    f.write(meta)
    require(f.tell() < LIMIT, "archive exceeds asset limit")
    f.seek(0)
    f.write(serialize_header(header))
    f.flush()


def write_shard(i, f, header, it, entry, take, layout, cursor, directory):
    start = cursor
    extra = {}
    root = []
    leaves = bytearray()
    chunk = []
    tiles = contents = groups = local = 0
    f.write(bytes(HEAD))

    def flush():
        require(shutil.disk_usage(directory).free > 8 * 2**30, "disk guard")
        packed = serialize_directory(chunk)
        root.append(Entry(chunk[0].tile_id, len(leaves), len(packed), 0))
        leaves.extend(packed)
        chunk.clear()

    while entry and entry.tile_id < BOUNDS[i + 1]:
        pos, size, tid = entry.offset, entry.length, entry.tile_id
        n = min(entry.run_length, BOUNDS[i + 1] - tid)
        require(tid >= BOUNDS[i] and n > 0 and size > 0, "bad tile range")
        if pos == cursor:
            data = take(pos, size)
            require(len(data) == size, "truncated tile")
            layout.record(pos, f, local)
            offset = local
            f.write(data)
            local += size
            cursor += size
            contents += 1
        elif pos < start:
            # A run or back-reference crossed a shard boundary. Each archive
            # remains independently readable, including after an update.
            if pos not in extra:
                src, loc = layout.lookup(pos)
                src.seek(HEAD + loc)
                data = src.read(size)
                require(len(data) == size, "truncated back-reference")
                f.write(data)
                extra[pos] = local
                local += size
                contents += 1
            offset = extra[pos]
        else:
            require(pos + size <= cursor, "invalid forward reference")
            _, offset = layout.lookup(pos)
        if (
            chunk
            and chunk[-1].offset == offset
            and (chunk[-1].tile_id + chunk[-1].run_length == tid)
        ):
            chunk[-1].run_length += n
        else:
            chunk.append(Entry(tid, offset, size, n))
            groups += 1
        tiles += n
        if len(chunk) >= 16384:
            flush()
        if n < entry.run_length:
            entry = Entry(tid + n, pos, size, entry.run_length - n)
        else:
            entry = next(it, None)
    if chunk:
        flush()
    require(root and f.tell() == HEAD + local, "invalid shard")
    packed = serialize_directory(root)
    require(len(packed) + 127 <= HEAD, "oversized root")
    header.update(
        min_zoom=0 if i == 0 else min(11 + i, 14),
        max_zoom=min(11 + i, 14),
        root_offset=127,
        root_length=len(packed),
        tile_data_offset=HEAD,
        tile_data_length=local,
        leaf_directory_offset=f.tell(),
        leaf_directory_length=len(leaves),
        addressed_tiles_count=tiles,
        tile_entries_count=groups,
        tile_contents_count=contents,
    )
    header["center_zoom"] = header["min_zoom"]
    if i >= 3:
        west = i in (3, 4)
        north = i in (3, 6)
        header["max_lon_e7" if west else "min_lon_e7"] = 0
        header["min_lat_e7" if north else "max_lat_e7"] = 0
        header["center_lon_e7"] = -900000000 if west else 900000000
        header["center_lat_e7"] = 450000000 if north else -450000000
    f.write(leaves)
    f.seek(127)
    f.write(packed)
    f.flush()
    print(NAMES[i], tiles, local, flush=True)
    return entry, cursor


def build(directory, header, metadata, it, take):
    hashes = {"detail": digest(directory / "detail.pmtiles")}
    layout = Layout()
    entry = next(it)
    cursor = total = 0
    with ExitStack() as stack:
        for i, name in enumerate(NAMES):
            path = directory / (name + ".pmtiles")
            f = stack.enter_context(path.open("x+b", buffering=2**20))
            h = header.copy()
            entry, cursor = write_shard(
                i, f, h, it, entry, take, layout, cursor, directory
            )
            total += h["addressed_tiles_count"]
            if i == 0:
                low, low_header = f, h
            else:
                finish(f, h, metadata)
                hashes[name] = digest(path)
        require(entry is None, "unexpected tile after z14")
        finish(low, low_header, dict(metadata, atlas=hashes))
    return total, cursor


def replay(directory, world):
    with (
        world.open("rb") as src,
        mmap.mmap(src.fileno(), 0, access=mmap.ACCESS_READ) as data,
    ):
        h = deserialize_header(data[:127])

        def block(k):
            p = h[k + "_offset"]
            return data[p : p + h[k + "_length"]]

        def entries():
            for d in deserialize_directory(block("root")):
                require(not d.run_length, "expected leaf directory")
                p = h["leaf_directory_offset"] + d.offset
                yield from deserialize_directory(data[p : p + d.length])

        def take(pos, size):
            p = h["tile_data_offset"] + pos
            return data[p : p + size]

        meta = json.loads(gzip.decompress(block("metadata")))
        result = build(directory, h, meta, entries(), take)
        require(
            result == (h["addressed_tiles_count"], h["tile_data_length"]),
            "replay count mismatch",
        )


def direct(directory):
    from assemble import rows, world_metadata
    from convert import D

    with (D / "index").open("rb") as f:
        h = deserialize_header(f.read(127))
    pending = Pending()
    meta = world_metadata()
    total, size = build(directory, h, meta, rows(pending), pending.take)
    require(total > 100000000 and size + HEAD == pending.end, "invalid world")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--replay", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.replay:
        replay(args.directory, args.replay)
    else:
        direct(args.directory)

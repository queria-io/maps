import array
import bisect
import gzip
import hashlib
import json
import time
from collections import OrderedDict

from pmtiles.tile import (
    Entry,
    deserialize_header,
    serialize_directory,
    serialize_header,
)

from convert import D, batches, entries, file, guard, high, manifest
from credits import with_credits
from filter_medium import FIELDS


def records(out):
    recent = OrderedDict()
    for base, sizes in batches():
        f = file(base)
        while not f.exists():
            if (D / "stop").exists():
                raise RuntimeError("conversion stopped")
            time.sleep(1)
        raw = f.read_bytes()
        i = 4 * len(sizes)
        guard()
        for n, k in zip(sizes, memoryview(raw)[:i].cast("I"), strict=True):
            loc = 0
            if k:
                b = raw[i : i + k]
                i += k
                assert len(b) == k and b[:2] == b"\x1f\x8b"
                key = hashlib.sha256(b).digest()
                loc = recent.get(key)
                if loc is None:
                    loc = out.tell() - 16384
                    out.write(b)
                    recent[key] = loc
                    if len(recent) > 200000:
                        recent.popitem(last=False)
                else:
                    recent.move_to_end(key)
            yield n, loc, k
        assert i == len(raw)
        out.flush()
        f.unlink()
        print("assembled", base, out.tell(), flush=True)


def rows(out):
    offsets = array.array("Q")
    ranges = array.array("Q")
    pos = last = 0
    stream = records(out)
    for e in entries():
        assert last == e.tile_id
        last += e.run_length
        if e.offset == pos:
            offsets.append(pos)
            n, loc, k = next(stream)
            assert n == e.length
            assert k < 2**24
            ranges.append((loc << 24) | k)
            pos += e.length
        else:
            idx = bisect.bisect_left(offsets, e.offset)
            assert offsets[idx] == e.offset
            loc, k = divmod(ranges[idx], 1 << 24)
        if k:
            yield Entry(e.tile_id, loc, k, last - e.tile_id)
    assert pos == high() and last == (4**15 - 1) // 3 and next(stream, None) is None


def merge(it):
    prev = None
    for e in it:
        if (
            prev
            and prev.offset == e.offset
            and prev.tile_id + prev.run_length == e.tile_id
        ):
            assert prev.length == e.length
            prev.run_length += e.run_length
        else:
            if prev:
                yield prev
            prev = e
    if prev:
        yield prev


def world_metadata():
    source = json.loads(gzip.decompress((D / "metadata").read_bytes()))
    meta = {
        "name": "Queria Maps global medium z0–14",
        "attribution": source.get("attribution"),
        "source_date": manifest["date"],
        "source_etag": manifest["etag"],
        "vector_layers": [
            {"id": key, "fields": values, "minzoom": 0, "maxzoom": 14}
            for key, values in FIELDS.items()
        ],
    }
    return with_credits(meta, "world")


def assemble():
    from release import upload

    guard()
    h = deserialize_header((D / "index").open("rb").read(127))
    metadata = world_metadata()
    metadata["modifications"] = "Queria filtered world features and attributes."
    with upload("world") as out:
        meta = gzip.compress(json.dumps(metadata).encode(), mtime=0)
        assert h["tile_data_offset"] == 16384 and h["max_zoom"] == 14
        out.write(bytes(16384))
        out.flush()
        root = []
        chunk = []
        leaves = bytearray()

        def flush():
            data = serialize_directory(chunk)
            root.append(Entry(chunk[0].tile_id, len(leaves), len(data), 0))
            leaves.extend(data)
            chunk.clear()

        addresses = contents = groups = tail = last = 0
        for e in merge(rows(out)):
            assert e.tile_id >= last
            last = e.tile_id + e.run_length
            if e.offset == tail:
                contents += 1
                tail += e.length
            else:
                assert e.offset + e.length <= tail
            groups += 1
            addresses += e.run_length
            chunk.append(e)
            if len(chunk) >= 24576:
                flush()
        if chunk:
            flush()
        r = serialize_directory(root)
        print(
            "counts", addresses, contents, groups, tail, len(leaves), len(r), flush=True
        )
        assert len(r) + 127 <= 16384 and out.tell() == 16384 + tail
        h.update(
            root_offset=127,
            root_length=len(r),
            tile_data_offset=16384,
            tile_data_length=tail,
            metadata_offset=16384 + tail,
            metadata_length=len(meta),
            leaf_directory_offset=16384 + tail + len(meta),
            leaf_directory_length=len(leaves),
            addressed_tiles_count=addresses,
            tile_entries_count=groups,
            tile_contents_count=contents,
            max_zoom=14,
        )
        guard()
        out.write(meta)
        out.write(leaves)
        head = (serialize_header(h) + r).ljust(16384, b"\0")
        result = out.finish(head)
    assert addresses > 100000000 and contents > 10000000
    (D / "world.json").write_text(json.dumps(result))
    print(
        "world",
        result["bytes"],
        "seconds",
        round(time.time() - float((D / "started").read_text())),
        flush=True,
    )


if __name__ == "__main__":
    try:
        assemble()
    except BaseException:
        (D / "stop").touch()
        raise

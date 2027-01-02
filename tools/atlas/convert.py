import array
import gzip
import json
import shutil
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from pmtiles.tile import deserialize_directory, deserialize_header

from filter_medium import filter_mvt
from upstream import request

D = Path("work")
manifest = json.loads((D / "source.json").read_text())
LOW = 0


def high():
    with (D / "index").open("rb") as f:
        return deserialize_header(f.read(127))["tile_data_length"]


START = 0


def get(p, n):
    assert 16384 <= p and p + n <= 16384 + manifest["size"]
    return request(manifest["url"], p, n, manifest["etag"])[0]


def guard():
    if shutil.disk_usage(".").free < 2 * 1024**3:
        raise RuntimeError("disk guard")


def entries(skip=False):
    data = (D / "index").read_bytes()
    h = deserialize_header(data[:127])
    roots = deserialize_directory(data[127 : 127 + h["root_length"]])
    for i, d in enumerate(roots):
        if skip and i + 1 < len(roots) and roots[i + 1].tile_id <= START:
            continue
        p = 16384 + d.offset
        yield from deserialize_directory(data[p : p + d.length])


def batches():
    pos = base = LOW
    sizes = array.array("I")
    for e in entries(True):
        if e.tile_id < START or e.offset < pos:
            continue
        assert e.offset == pos, (pos, e.offset)
        sizes.append(e.length)
        pos += e.length
        if pos - base >= 16 << 20:
            yield base, sizes
            base = pos
            sizes = array.array("I")
    if sizes:
        yield base, sizes
    assert pos == high()


def file(base):
    return D / f"{base}.bin"


def convert(pair):
    base, sizes = pair
    f = file(base)
    if f.exists():
        return base + sum(sizes), f.stat().st_size
    while sum(1 for _ in D.glob("*.bin")) > 20:
        if (D / "stop").exists():
            raise RuntimeError("stopped")
        time.sleep(1)
    guard()
    raw = get(16384 + base, sum(sizes))
    out = bytearray()
    lengths = array.array("I")
    i = 0
    for n in sizes:
        body = filter_mvt(raw[i : i + n])
        i += n
        b = gzip.compress(body, compresslevel=6, mtime=0) if body else b""
        lengths.append(len(b))
        out.extend(b)
    guard()
    with f.with_suffix(".tmp").open("wb") as w:
        lengths.tofile(w)
        w.write(out)
    f.with_suffix(".tmp").rename(f)
    return base + i, f.stat().st_size


if __name__ == "__main__":
    assert manifest["zoom"] == 14
    (D / "started").write_text(str(time.time()))
    assert not (D / "stop").exists()
    t = time.monotonic()

    print("index", time.monotonic() - t, flush=True)
    total = 0
    with ProcessPoolExecutor(5) as pool:
        from collections import deque

        q = deque()

        def consume():
            global total
            end, size = q.popleft().result()
            total += size
            print(
                round(time.monotonic() - t, 2),
                end,
                total,
                shutil.disk_usage(".").free,
                flush=True,
            )

        for pair in batches():
            q.append(pool.submit(convert, pair))
            if len(q) >= 12:
                consume()
        while q:
            consume()

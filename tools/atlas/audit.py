import gzip
import hashlib
import json
import time
from collections import Counter
from pathlib import Path

from mapbox_vector_tile.Mapbox.vector_tile_pb2 import tile
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import zxy_to_tileid

from credits import validate_credits

dst = Path("domestic-detail.pmtiles")


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


t = time.monotonic()
info = json.loads(Path("build.json").read_text())
assert digest(dst) == info["sha256"]
n = 0
counts = Counter()
with dst.open("rb") as f:
    read = MmapSource(f)
    r = Reader(read)
    h = r.header()
    meta = r.metadata()
    validate_credits(meta, "detail")
    assert (
        meta["source_etag"] == info["sourceEtag"]
        and meta["source_date"] == info["sourceDate"]
    )
    layers = {l["id"] for l in meta["vector_layers"]}
    last = -1
    for (z, x, y), compressed in all_tiles(read):
        tid = zxy_to_tileid(z, x, y)
        assert z == 14 and last < tid
        last = tid
        obj = tile.FromString(gzip.decompress(compressed))
        assert obj.layers
        for layer in obj.layers:
            assert layer.name in layers and layer.features
            counts[layer.name] += len(layer.features)
            for feat in layer.features:
                assert len(feat.tags) % 2 == 0 and feat.geometry
                assert not feat.tags or (
                    max(feat.tags[::2]) < len(layer.keys)
                    and max(feat.tags[1::2]) < len(layer.values)
                )
        n += 1
    assert n == h["addressed_tiles_count"] == info["tiles"]
    assert counts == info["features"]
    audit = {
        "tiles": n,
        "features": counts,
        "sha256": info["sha256"],
        "seconds": time.monotonic() - t,
    }
    Path("audit.json").write_text(json.dumps(audit, indent=2))
    print(audit)

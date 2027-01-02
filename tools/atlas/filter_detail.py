import gzip
from collections import Counter

from mapbox_vector_tile.Mapbox.vector_tile_pb2 import tile

kinds = {
    "landuse": {"pedestrian", "pier", "dam"},
    "buildings": {"address"},
    "water": {"stream"},
    "roads": {"minor_road", "other", "path", "rail"},
    "pois": set(),
}


def reduce(raw):
    out = tile()
    cnt = Counter()
    for l in tile.FromString(gzip.decompress(raw)).layers:
        if l.name not in kinds:
            continue
        o = tile.layer(name=l.name, version=l.version, extent=l.extent)
        keys, vals = {}, {}
        for f in l.features:
            tags = {
                l.keys[k]: v for k, v in zip(f.tags[::2], f.tags[1::2], strict=True)
            }

            def val(key, l=l, tags=tags):
                return l.values[tags[key]].string_value if key in tags else ""

            extra = l.name == "roads" and (
                val("kind_detail") == "pier"
                or val("oneway") == "yes"
                or "shield_text" in tags
            )
            if l.name != "pois" and val("kind") not in kinds[l.name] and not extra:
                continue
            feat = o.features.add()
            feat.CopyFrom(f)
            del feat.tags[:]
            for key, v in tags.items():
                if key.startswith("name:") and key not in ("name:en", "name:ja"):
                    continue
                if key not in keys:
                    keys[key] = len(o.keys)
                    o.keys.append(key)
                if v not in vals:
                    vals[v] = len(o.values)
                    o.values.append(l.values[v])
                feat.tags.extend((keys[key], vals[v]))
        if o.features:
            cnt[l.name] += len(o.features)
            out.layers.append(o)
    return (
        gzip.compress(out.SerializeToString(), compresslevel=6, mtime=0)
        if out.layers
        else None,
        cnt,
    )

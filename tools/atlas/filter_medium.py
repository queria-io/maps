import gzip

from mapbox_vector_tile.Mapbox.vector_tile_pb2 import tile

FIELDS = {
    "boundaries": {"kind_detail": "Number", "disputed": "Boolean"},
    "water": {"kind": "String"},
    "places": {
        "kind": "String",
        "name": "String",
        "name:ja": "String",
        "name:en": "String",
        "sort_key": "Number",
        "population_rank": "Number",
        "min_zoom": "Number",
    },
}


FIELDS["roads"] = {
    k: v
    for k, v in FIELDS["places"].items()
    if k in ("kind", "name", "name:ja", "name:en", "sort_key")
}
FIELDS["pois"] = dict(FIELDS["roads"])


def filter_mvt(raw):
    source = tile.FromString(
        gzip.decompress(raw) if raw.startswith(b"\x1f\x8b") else raw
    )
    result = tile()
    for layer in source.layers:
        if layer.name not in FIELDS:
            continue
        out = tile.layer(name=layer.name, version=layer.version, extent=layer.extent)
        keys, values = {}, {}
        for feature in layer.features:
            tags = {
                layer.keys[k]: v
                for k, v in zip(feature.tags[::2], feature.tags[1::2], strict=True)
            }
            kind = layer.values[tags["kind"]].string_value if "kind" in tags else None
            if layer.name == "places" and kind not in (
                "country",
                "region",
                "locality",
                "neighbourhood",
                "macrohood",
                "borough",
            ):
                continue
            if layer.name == "roads" and kind not in ("major_road", "highway"):
                continue
            if layer.name == "pois" and (kind != "station" or "name" not in tags):
                continue
            if (
                layer.name == "water"
                and feature.type != tile.Polygon
                and kind != "river"
            ):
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

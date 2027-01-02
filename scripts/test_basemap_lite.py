# /// script
# requires-python = ">=3.13"
# dependencies = ["mapbox-vector-tile==2.3.0", "pmtiles==3.8.2"]
# ///
"""uv run scripts/test_basemap_lite.py"""

import gzip
import tempfile
import unittest
from pathlib import Path

from basemap_lite import convert, filter_mvt, tile
from pmtiles.reader import MmapSource, Reader


def example():
    t = tile()
    for name in ("earth", "roads", "boundaries", "water", "places"):
        layer = t.layers.add(name=name, extent=8192, version=2)
        layer.keys.extend(("kind", "name", "name:ja", "population_rank", "kind_detail", "unused"))
        for value in ("village", "locality", "river", "English", "日本語", "unused"):
            layer.values.add(string_value=value)
        layer.values.add(int_value=7)
        for i in range(3):
            feature = layer.features.add(id=i+1, type=tile.Point)
            feature.tags.extend([0, i, 1, 3, 2, 4, 3, 6, 4, 6, 5, 5])
            feature.geometry.extend([9, 2*i, 4*i])
        if name == "water":
            layer.features[0].type = tile.Polygon
            layer.features[2].type = tile.LineString
    return t.SerializeToString()


class BasemapLiteTest(unittest.TestCase):
    def test_compact_dictionaries_and_preserve_geometry(self):
        raw = example()
        result = filter_mvt(raw)
        self.assertEqual(result, filter_mvt(gzip.compress(raw)))
        self.assertEqual(result, filter_mvt(result))
        self.assertNotIn(b"unused", result)
        layers = {layer.name: layer for layer in tile.FromString(result).layers}
        self.assertEqual(set(layers), {"boundaries", "water", "places"})
        self.assertEqual([f.id for f in layers["water"].features], [1, 3])
        self.assertEqual(list(layers["boundaries"].keys), ["kind_detail"])
        places = layers["places"]
        self.assertEqual(places.extent, 8192)
        self.assertEqual(len(places.features), 1)
        self.assertEqual(places.features[0].id, 2)
        self.assertEqual(list(places.features[0].geometry), [9, 2, 4])
        self.assertEqual(list(places.keys), ["kind", "name:ja", "population_rank"])
        self.assertEqual(places.values[1].string_value, "日本語")

    def test_xyz_and_pmtiles(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            source = root / "8/227/100.mvt"
            source.parent.mkdir(parents=True)
            source.write_bytes(example())
            a, b = root / "a.pmtiles", root / "b.pmtiles"
            self.assertEqual(convert(root, a, "test attribution"), 1)
            self.assertEqual(convert(a, b), 1)
            with b.open("rb") as f:
                reader = Reader(MmapSource(f))
                self.assertEqual(reader.metadata()["attribution"], "test attribution")
                self.assertEqual(gzip.decompress(reader.get(8, 227, 100)), filter_mvt(example()))
            with self.assertRaises(ValueError):
                convert(a, a)


if __name__ == "__main__":
    unittest.main()

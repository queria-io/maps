import array
import gzip
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from pmtiles.reader import MemorySource, Reader
from pmtiles.tile import (
    Compression,
    Entry,
    TileType,
    serialize_directory,
    serialize_header,
    tileid_to_zxy,
)

from credits import read_metadata, rewrite, validate_credits
from shards import BOUNDS, HEAD, NAMES, digest


class ShardsTest(unittest.TestCase):
    def test_direct(self):
        # Clustered original. Includes a run across every split, a back-reference
        # from a different shard, and a tile removed by the medium filter.
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            work = directory / "work"
            work.mkdir()
            out = directory / "assets"
            out.mkdir()
            (out / "detail.pmtiles").write_bytes(b"detail")
            (work / "source.json").write_text('{"date": "20261230", "etag": "test"}')
            (work / "metadata").write_bytes(gzip.compress(b'{"attribution":"credit"}'))
            n = BOUNDS[1]
            entries = [
                Entry(0, 0, 1, n + 1),
                Entry(n + 1, 1, 1, 1),
                Entry(n + 2, 0, 1, 1),
                Entry(n + 3, 2, 1, 1),
                Entry(n + 4, 3, 1, 1),
                Entry(n + 5, 1, 1, 1),
                Entry(n + 6, 3, 1, BOUNDS[-1] - n - 6),
            ]
            leaf = serialize_directory(entries)
            root = serialize_directory([Entry(0, 0, len(leaf), 0)])
            h = {
                "clustered": True,
                "internal_compression": Compression.GZIP,
                "tile_compression": Compression.GZIP,
                "tile_type": TileType.MVT,
                "root_offset": 127,
                "root_length": len(root),
                "leaf_directory_offset": HEAD,
                "leaf_directory_length": len(leaf),
                "metadata_offset": 0,
                "metadata_length": 0,
                "tile_data_offset": HEAD,
                "tile_data_length": 4,
                "min_zoom": 0,
                "max_zoom": 14,
            }
            (work / "index").write_bytes(
                (serialize_header(h) + root).ljust(HEAD, b"\0") + leaf
            )
            a, b, c = [gzip.compress(bytes([v])) for v in range(3)]
            (work / "0.bin").write_bytes(
                array.array("I", [len(a), len(b), 0, len(c)]).tobytes() + a + b + c
            )
            subprocess.run(
                [sys.executable, "-B", Path(__file__).with_name("shards.py"), out],
                cwd=tmp,
                check=True,
            )
            reader = Reader(MemorySource((out / "low.pmtiles").read_bytes()))
            self.assertEqual(
                reader.metadata()["atlas"],
                {
                    name: digest(out / (name + ".pmtiles"))
                    for name in (*NAMES[1:], "detail")
                },
            )
            for i, name in enumerate(NAMES):
                r = Reader(MemorySource((out / (name + ".pmtiles")).read_bytes()))
                self.assertEqual(r.get(*tileid_to_zxy(BOUNDS[i])), a if i < 2 else c)
                self.assertEqual(
                    r.get(*tileid_to_zxy(BOUNDS[i + 1] - 1)), c if i else a
                )
                self.assertEqual(
                    r.header()["min_zoom"], 0 if not i else min(11 + i, 14)
                )
                self.assertEqual(r.header()["max_zoom"], min(11 + i, 14))
                self.assertEqual(r.metadata()["source_date"], "20261230")
                self.assertEqual(r.metadata()["source_etag"], "test")
                self.assertEqual(r.metadata()["source_attribution"], "credit")
                validate_credits(r.metadata(), name)
                # Shards store their metadata at EOF, after the leaf directory.
                original = out / (name + ".pmtiles")
                updated = directory / original.name
                header, meta = read_metadata(original)
                rewrite(original, updated, header, dict(meta, label="test"))
                result = Reader(MemorySource(updated.read_bytes()))
                self.assertEqual(result.metadata()["label"], "test")
                self.assertEqual(
                    result.get(*tileid_to_zxy(BOUNDS[i])), a if i < 2 else c
                )
                if i == 1:
                    for j, value in enumerate([a, b, a, None, c, b, c]):
                        self.assertEqual(r.get(*tileid_to_zxy(n + j)), value)


if __name__ == "__main__":
    unittest.main()

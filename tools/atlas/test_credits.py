"""Check archive migration with both PMTiles layouts without any network I/O."""

import gzip
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pmtiles.reader import MemorySource, Reader
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

from credits import LICENSE_URL, OSM_URL, migrate, validate_credits
from shards import NAMES, digest


class CreditsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name) / "original"
        self.source.mkdir()
        self.dest = Path(tmp.name) / "updated"
        self.tile = gzip.compress(b"payload")
        self.names = (*NAMES[1:], "detail")
        self.snapshot = {"source_date": "20261231", "source_etag": "test"}
        for key in self.names:
            self.archive(key, self.snapshot if key == "detail" else {})
        self.archive("low", {"atlas": self.hashes(self.source)})

    def archive(self, key, extra):
        with (self.source / f"{key}.pmtiles").open("wb") as f:
            writer = Writer(f)
            writer.write_tile(zxy_to_tileid(14, 300, 400), self.tile)
            writer.finalize(
                {"tile_type": TileType.MVT, "tile_compression": Compression.GZIP},
                {"attribution": "original notice", "vector_layers": [], **extra},
            )

    def hashes(self, directory):
        return {key: digest(directory / f"{key}.pmtiles") for key in self.names}

    def test_migrate(self):
        before = self.hashes(self.source)
        with patch("credits.shutil.disk_usage") as usage:
            usage.return_value.free = 9 * 2**30
            migrate(self.source, self.dest)
        self.assertEqual(before, self.hashes(self.source))
        after = self.hashes(self.dest)
        for key in (*self.names, "low"):
            path = self.dest / f"{key}.pmtiles"
            reader = Reader(MemorySource(path.read_bytes()))
            self.assertEqual(reader.get(14, 300, 400), self.tile)
            meta = reader.metadata()
            self.assertEqual(meta["source_attribution"], "original notice")
            self.assertIn(OSM_URL, meta["attribution"])
            self.assertEqual(meta["license_url"], LICENSE_URL)
            self.assertEqual(meta["source_date"], "20261231")
            self.assertIn(
                "Japan" if key == "detail" else "world", meta["modifications"]
            )
            validate_credits(meta, key)
            if key == "low":
                self.assertEqual(meta["atlas"], after)
            else:
                self.assertNotEqual(before[key], after[key])
            with self.assertRaises(ValueError):
                validate_credits(dict(meta, license_url=""), key)
        with self.assertRaises(FileExistsError):
            migrate(self.source, self.dest)

    def test_reject_mixed_snapshot(self):
        self.archive("q0", dict(self.snapshot, source_etag="other"))
        with self.assertRaisesRegex(ValueError, "snapshot"):
            migrate(self.source, self.dest)
        self.assertFalse(self.dest.exists())

    def test_reject_corrupt_generation(self):
        with (self.source / "detail.pmtiles").open("ab") as stream:
            stream.write(b"corrupt")
        with self.assertRaisesRegex(ValueError, "hashes"):
            migrate(self.source, self.dest)
        self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    unittest.main()

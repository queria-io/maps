"""The lite tileset follows the same extraction through local and staged builds."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import main


class BasemapBuildTest(unittest.TestCase):
    def test_basemap_pair(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        published = [{"name": "basemap", "input_digest": "current"}]
        self.enterContext(patch.object(main, "DATA", root))
        self.enterContext(patch.object(main, "pin"))
        self.enterContext(patch.object(main, "dbt_build"))
        self.enterContext(patch.object(main, "published", side_effect=lambda names: (
            [r for r in published if r["name"] not in names], []
        )))
        self.enterContext(patch.object(main, "whole_digests", return_value={"basemap": "current"}))
        self.enterContext(patch.object(main, "run"))
        self.enterContext(patch.dict(os.environ, {
            "MAPS_TILESETS": "basemap-lite", "GITHUB_OUTPUT": str(root / "output"), "SYNC_MODE": ""
        }))

        def make():
            path = root / "basemap.pmtiles"
            path.write_bytes(b"base")
            return path, {"source_date": "2026-12-08", "source_urls": ["source"]}

        def derive(src, dst, attribution):
            self.assertEqual(src.read_bytes(), b"base")
            dst.write_bytes(b"lite")

        self.enterContext(patch.dict(main.WHOLE, {"basemap": (make, ())}))
        convert = self.enterContext(patch.object(main.basemap_lite, "convert", side_effect=derive))

        def command(*args):
            (root / "output").write_text("")
            with patch("sys.argv", ["main.py", *args]):
                main.main()
            return dict(line.split("=", 1) for line in (root / "output").read_text().splitlines())

        self.assertEqual(command("--plan")["count"], "1")
        command("--tileset", "basemap")
        artifact = root / "maps-basemap"
        artifact.mkdir()
        for name in ("assets", "result.json"):
            (root / name).rename(artifact / name)
        command("--assemble", str(root))
        published[:] = [json.loads(line) for line in (root / "tiles.jsonl").read_text().splitlines()]
        self.assertEqual([r["name"] for r in published], ["basemap", "basemap-lite"])
        self.assertEqual([r["source_date"] for r in published], ["2026-12-08"] * 2)
        self.assertEqual(command("--plan")["count"], "0")
        command()
        self.assertEqual(len((root / "tiles.jsonl").read_text().splitlines()), 2)
        self.assertEqual(convert.call_count, 2)

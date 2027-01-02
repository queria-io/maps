"""Exercise the local Atlas handoff with real PMTiles and the Maps raw models."""

import io
import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import duckdb

import atlas_catalog
import main
from tools.atlas.credits import with_credits


class AtlasCatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        for day in ("20261230", "20261231"):
            directory = cls.root / day
            directory.mkdir()
            refs = {}
            # Build the low zoom file last, pinning the other seven files by digest.
            for key, (lo, hi) in reversed(atlas_catalog.ZOOMS.items()):
                path = directory / f"{key}.pmtiles"
                subprocess.run(
                    ["tippecanoe", "-q", "-l", "test", "-Z", str(lo), "-z", str(hi), "-o", str(path)],
                    input=b'{"type":"MultiPoint","coordinates":[[139.7,35.6],[139.8,35.7]]}\n', check=True,
                )
                meta = {"name": key, "source_date": day, "source_etag": f"snapshot-{day}"}
                if key == "low":
                    meta["atlas"] = refs
                metadata = directory / "metadata.json"
                metadata.write_text(json.dumps(with_credits(meta, key)))
                subprocess.run(["pmtiles", "-q", "edit", str(path), "--metadata", str(metadata)], check=True)
                refs[key] = main.sha256(path)

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name) / "data"
        self.enterContext(patch.object(main, "DATA", self.data))

    def test_update_and_restore(self):
        main.prepare_atlas(self.root / "20261230", "20261230")
        first, sections = atlas_catalog.read(self.data)
        self.assertEqual([r["name"] for r in first], ["atlas", "atlas_detail"])
        self.assertEqual([r["section"] for r in sections], ["q0", "q1", "q2", "q3", "z12", "z13"])
        self.assertEqual({r["sha256"] for r in first + sections}, {p.name for p in (self.data / "assets").iterdir()})
        with duckdb.connect() as con:
            for model, count in [("tiles", 2), ("tile_sections", 6), ("extents", 0)]:
                query = Path(f"models/tilesets/raw/raw_{model}.sql").read_text().split("#}")[-1]
                rows = con.sql(query.replace("'data/", f"'{self.data}/")).fetchall()
                self.assertEqual(len(rows), count)
        previous = self.data.parent / "previous"
        self.data.rename(previous)
        main.prepare_atlas(self.root / "20261231", "20261231", previous)
        updated, parts = atlas_catalog.read(self.data)
        self.assertNotEqual(first, updated)
        self.assertNotEqual(sections, parts)
        # Keep unrelated, more recent changes when restoring just the Atlas pair.
        building = {**updated[0], "name": "building"}
        cell = {**parts[0], "name": "building", "section": "8/225/100"}
        main.write_catalog(updated + [building], parts + [cell])
        extents = "code,west,south,east,north\n13,139,35,140,36\n"
        (self.data / "extents.csv").write_text(extents)
        main.restore_atlas(previous, self.data)
        self.assertEqual(atlas_catalog.read(self.data), (first + [building], sections + [cell]))
        self.assertEqual((self.data / "extents.csv").read_text(), extents)

    def test_cli_and_apply_guard(self):
        self.enterContext(patch.dict(os.environ, {"SYNC_MODE": "maps-assemble:poi:0:token", "MAPS_TILESETS": ""}))
        self.enterContext(patch("sys.argv", ["main.py", "--atlas", str(self.root / "20261230"), "--source-date", "20261230"]))
        with patch("sys.stderr", new_callable=io.StringIO) as err, self.assertRaises(SystemExit):
            main.main()
        self.assertIn("cannot run as part of Apply", err.getvalue())
        self.assertFalse(self.data.exists())
        os.environ["SYNC_MODE"] = ""
        main.main()
        self.assertEqual(len(atlas_catalog.historical(self.data)[0]), 2)

    def test_missing_license_rejected_before_catalog_publish(self):
        candidate = self.data.parent / "candidate"
        shutil.copytree(self.root / "20261231", candidate)
        metadata = candidate / "meta.json"
        low = candidate / "low.pmtiles"
        meta = atlas_catalog._section_info(low)[3]
        del meta["license_url"]
        metadata.write_text(json.dumps(meta))
        subprocess.run(["pmtiles", "-q", "edit", str(low), "--metadata", str(metadata)], check=True)
        with self.assertRaisesRegex(ValueError, "credits"):
            main.prepare_atlas(candidate, "20261231")
        self.assertFalse((self.data / "tiles.jsonl").exists())

    def test_etag_mismatch(self):
        candidate = self.data.parent / "candidate"
        shutil.copytree(self.root / "20261231", candidate)
        metadata = candidate / "meta.json"
        metadata.write_text(json.dumps({"source_date": "20261231", "source_etag": "replacement"}))
        subprocess.run(["pmtiles", "-q", "edit", str(candidate / "detail.pmtiles"), "--metadata", str(metadata)], check=True)
        with self.assertRaisesRegex(ValueError, "different ETags"):
            main.prepare_atlas(candidate, "20261231")
        self.assertFalse((self.data / "tiles.jsonl").exists())

    def test_mixed_or_incomplete_history(self):
        main.prepare_atlas(self.root / "20261230", "20261230")
        rows, sections = atlas_catalog.read(self.data)
        main.write_catalog(rows, sections[:-1])
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            main.restore_atlas(self.data, self.data)
        sections[0]["sha256"] = "a" * 64
        main.write_catalog(rows, sections)
        with self.assertRaisesRegex(ValueError, "Inconsistent"):
            main.restore_atlas(self.data, self.data)

    def test_failed_update_does_not_replace_rows(self):
        main.prepare_atlas(self.root / "20261230", "20261230")
        before = atlas_catalog.read(self.data)
        candidate = self.data.parent / "candidate"
        shutil.copytree(self.root / "20261231", candidate)
        shutil.copyfile(candidate / "q1.pmtiles", candidate / "q2.pmtiles")
        with self.assertRaisesRegex(ValueError, "metadata does not match"):
            main.prepare_atlas(candidate, "20261231", self.data)
        with self.assertRaisesRegex(ValueError, "source date"):
            main.prepare_atlas(candidate, "20261230", self.data)
        self.assertEqual(atlas_catalog.read(self.data), before)
        self.assertEqual(len(list((self.data / "assets").iterdir())), 8)

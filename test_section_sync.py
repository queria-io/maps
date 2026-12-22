"""Exercise the section planner and artifact handoff with local DuckLake files."""

import json
import os
import unittest
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import duckdb

import main
import section_archive
from section_inputs import SOURCES


class SectionSyncTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.enterContext(patch.object(main, "DATA", root))
        (root / "assets").mkdir()
        self.con = duckdb.connect()
        self.addCleanup(self.con.close)
        self.con.sql("LOAD ducklake; LOAD spatial; SET geometry_always_xy = true")
        self.enterContext(patch.object(main, "section_connection", side_effect=lambda _: nullcontext(self.con)))
        for dataset, schema, _, _ in SOURCES["parcel"]:
            self.con.sql(f"ATTACH 'ducklake:{root}/{dataset}.db' AS {dataset} (DATA_INLINING_ROW_LIMIT 0)")
            self.con.sql(f"CREATE SCHEMA {dataset}.{schema}")
        self.con.sql("""
            CREATE TABLE geocoder_coverage.address.parcel_coverages (
                city_code VARCHAR, local_government_code VARCHAR, file VARCHAR, fude_id VARCHAR,
                street_address_id VARCHAR, land_number VARCHAR, coverage VARCHAR, point_source VARCHAR, reason VARCHAR
            );
            CREATE TABLE geospatial.cadastral_maps.parcels (
                city_code VARCHAR, file VARCHAR, parcel_id VARCHAR, geometry GEOMETRY
            );
            CREATE TABLE estimated_parcels.cadastral_maps.parcels AS
                FROM geospatial.cadastral_maps.parcels;
            CREATE TABLE geocoder.address.parcels (
                local_government_code VARCHAR, street_address_id VARCHAR, land_number VARCHAR,
                street_address_code VARCHAR, land_id VARCHAR
            )
        """)
        self.cells = {"8/225/100": (225, 100, ("11111",)), "8/226/100": (226, 100, ("22222",))}
        for x, _, (code,) in self.cells.values():
            west = main.cell_bounds(x, 100)[0] + 0.2
            self.con.sql(f"""
                INSERT INTO geocoder_coverage.address.parcel_coverages VALUES
                    ('{code}', '000000', 'map', '1', '2', '3', 'match', 'survey', 'test');
                INSERT INTO geospatial.cadastral_maps.parcels VALUES
                    ('{code}', 'map', '1', ST_MakeEnvelope({west}, 36, {west + 0.001}, 36.001))
            """)

    def plan(self, previous, force=False):
        return main.plan({"parcel"}, self.cells, previous, force)

    def test_reuse_update_and_delete(self):
        _, (job,) = self.plan([])
        result = main.build_batch(job, self.cells)
        rows = result["rows"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(self.plan(rows), (rows, []))
        self.assertEqual(self.plan(rows, True), ([], [job]))
        self.con.sql("UPDATE geocoder_coverage.address.parcel_coverages SET reason = 'changed' WHERE city_code = '11111'")
        kept, (changed,) = self.plan(rows)
        self.assertEqual(kept, rows[1:])
        self.assertEqual(changed["sections"], "8/225/100")
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            main.build_batch(job, self.cells)
        self.con.sql("DELETE FROM geospatial.cadastral_maps.parcels WHERE city_code = '11111'")
        kept, (deleted,) = self.plan(rows)
        self.assertEqual(kept, rows[1:])
        self.assertEqual(main.build_batch(deleted, self.cells)["rows"], [])
        del self.cells["8/225/100"]
        self.assertEqual(self.plan(rows), (rows[1:], []))

    def test_building_and_local_assembly(self):
        root = main.DATA
        self.con.sql(f"""
            ATTACH 'ducklake:{root}/buildings.db' AS overturemaps (DATA_INLINING_ROW_LIMIT 0);
            CREATE SCHEMA overturemaps.buildings;
            CREATE TABLE overturemaps.buildings.building AS
                SELECT parcel_id AS building_id, 5 AS height, false AS is_underground, geometry
                FROM geospatial.cadastral_maps.parcels
        """)
        self.enterContext(patch.dict(os.environ, {"MAPS_TILESETS": "building", "SYNC_MODE": ""}))
        self.enterContext(patch.object(main, "published", return_value=([], [])))
        self.enterContext(patch.object(main, "candidates", return_value=self.cells))
        _, (job,) = main.plan({"building"}, self.cells, [], False)
        with patch("sys.argv", ["main.py", "--sections", job["sections"], "--key", job["key"]]):
            main.main()
        directory = root / f"maps-{job['key']}"
        directory.mkdir()
        for file in ("result.json", "assets"):
            (root / file).rename(directory / file)
        with patch("sys.argv", ["main.py", "--assemble", str(root)]):
            main.main()
        self.assertEqual(json.loads((root / "tiles.jsonl").read_text())["name"], "building")
        sections = [json.loads(line) for line in (root / "tile_sections.jsonl").read_text().splitlines()]
        self.assertEqual([row["section"] for row in sections], list(self.cells))
        self.assertEqual(main.plan({"building"}, self.cells, sections, False), (sections, []))

    def test_artifacts(self):
        _, (job,) = self.plan([])
        result = main.build_batch(job, self.cells)
        directory = main.DATA / "batch"
        directory.mkdir()
        (directory / "result.json").write_text(json.dumps({**result, "rows": []}))
        with self.assertRaisesRegex(ValueError, "Incomplete section results"):
            main.collect(job, directory)
        (directory / "result.json").write_text(json.dumps(result))
        (main.DATA / "assets").rename(directory / "assets")
        (main.DATA / "assets").mkdir()
        rows = main.collect(job, directory)
        archive = main.store_section_archive("parcel", rows, [])
        sections = {r["section"]: r["sha256"] for r in rows}
        path = main.DATA / "assets" / archive["sha256"]
        self.assertEqual(section_archive._section_info(path)[3]["sections"], sections)
        asset = main.DATA / "assets" / rows[0]["sha256"]
        data = asset.read_bytes()
        asset.unlink()
        with self.assertRaises(FileNotFoundError):
            main.collect(job, directory)
        with patch.object(section_archive, "_read_range", side_effect=lambda url, start, size: data[start:start + size]):
            self.assertEqual(main.store_section_archive("parcel", rows, [])["sha256"], archive["sha256"])
        asset.write_bytes(b"broken")
        with self.assertRaisesRegex(ValueError, "Invalid section asset"):
            main.collect(job, directory)

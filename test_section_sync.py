"""Exercise the section planner and artifact handoff with local DuckLake files."""

import json
import os
import re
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
                SELECT *, NULL::VARCHAR AS level, NULL::BOOLEAN AS crosses_building FROM geospatial.cadastral_maps.parcels;
            CREATE TABLE geocoder.address.parcels (
                local_government_code VARCHAR, street_address_id VARCHAR, land_number VARCHAR,
                street_address_code VARCHAR, land_id VARCHAR
            );
            CREATE TABLE municipal_chiban.ods.parcel_numbers ("全国地方公共団体コード" VARCHAR, "形状" VARCHAR)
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

    def test_estimates_shown(self):
        # 11111 has its own parcel map (the code with the check digit is 111112). Only the reliable estimates that do
        # not cut through a building are kept
        self.con.sql("""
            INSERT INTO municipal_chiban.ods.parcel_numbers VALUES ('111112', 'POLYGON EMPTY');
            INSERT INTO geocoder_coverage.address.parcel_coverages
                SELECT code, code, 'local', level || crosses, '2', '3', 'match', 'survey', 'test'
                FROM unnest(['11111', '22222']) AS c(code), unnest(['sheet', 'block', 'estimate']) AS l(level),
                    unnest(['', 'true', 'false']) AS x(crosses);
            INSERT INTO estimated_parcels.cadastral_maps.parcels
                SELECT code, 'local', level || crosses, ST_MakeEnvelope(0, 0, 1, 1), level,
                    nullif(crosses, '')::BOOLEAN
                FROM unnest(['11111', '22222']) AS c(code), unnest(['sheet', 'block', 'estimate']) AS l(level),
                    unnest(['', 'true', 'false']) AS x(crosses)
        """)

        def shown(code):
            sql = f"SELECT level, estimated, count(*) FROM ({main.parcel_section_sql((code,))}) GROUP BY ALL"
            return self.con.sql(f"{sql} ORDER BY level NULLS FIRST").fetchall()

        self.assertEqual(shown("11111"), [(None, False, 1)])
        self.assertEqual(shown("22222"), [(None, False, 1), ("block", True, 2), ("sheet", True, 2)])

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

    def test_whole_tilesets(self):
        root = main.DATA
        table = "geospatial.cadastral_maps.parcels"
        made = []

        def make():
            made.append(1)
            path = root / "whole.pmtiles"
            path.write_bytes(b"tiles")
            return path, {"source_date": "2026-01-01", "source_urls": []}

        def digests(names):
            return {name: main.digest(main.table_files(self.con, table)) for name in names}

        published = []
        self.enterContext(patch.object(main, "WHOLE", {"zoning": (make, (table,)), "poi": (make, (table,))}))
        self.enterContext(patch.object(main, "whole_digests", side_effect=digests))
        self.enterContext(patch.object(main, "run"))
        self.enterContext(patch.object(main, "pin"))
        self.enterContext(patch.object(
            main, "published", side_effect=lambda only: ([r for r in published if r["name"] not in only], [])
        ))
        output = root / "output"
        self.enterContext(patch.dict(os.environ, {"SYNC_MODE": "", "GITHUB_OUTPUT": str(output)}))

        def command(tilesets, *args):
            output.write_text("")
            with patch.dict(os.environ, {"MAPS_TILESETS": tilesets}), patch("sys.argv", ["main.py", *args]):
                main.main()
            return dict(line.split("=", 1) for line in output.read_text().splitlines())

        plan = command("zoning poi", "--plan")
        self.assertEqual([job["key"] for job in json.loads(plan["matrix"])["include"]], ["poi", "zoning"])
        self.assertTrue(plan["mode"].startswith("maps-assemble:poi,zoning:0:"))
        for name in ("poi", "zoning"):
            command("", "--tileset", name)
            directory = root / f"maps-{name}"
            directory.mkdir()
            for file in ("result.json", "assets"):
                (root / file).rename(directory / file)
        command("zoning poi", "--assemble", str(root))
        published = [json.loads(line) for line in (root / "tiles.jsonl").read_text().splitlines()]
        self.assertEqual([row["name"] for row in published], ["poi", "zoning"])
        self.assertEqual(len(made), 2)
        self.assertEqual(command("zoning poi", "--plan")["count"], "0")
        self.assertEqual(command("zoning", "--plan", "--force")["count"], "1")
        self.con.sql(f"UPDATE {table} SET file = 'changed'")
        self.assertEqual(command("zoning", "--plan")["count"], "1")

    def test_pinned_inputs(self):
        """A dataset updated after planning keeps the rows and the digest of the planned version."""
        root = main.DATA / "published"
        (root / "places").mkdir(parents=True)
        catalog = f"ducklake:{root}/places/metadata.db"
        options = f"DATA_PATH '{root}/places/tables/', DATA_INLINING_ROW_LIMIT 0"

        def publish(sql):
            with duckdb.connect() as con:
                con.sql(f"ATTACH '{catalog}' AS places ({options})")
                con.sql(sql)

        def read():
            with duckdb.connect() as con:
                main.attach(con, "places")
                return con.sql("SELECT name FROM places.main.poi").fetchall(), main.table_files(con, "places.main.poi")

        self.enterContext(patch.object(main, "QUERIA", root.as_uri()))
        publish("CREATE TABLE places.main.poi AS SELECT 'old' AS name")
        main.pin({"places"})
        planned = read()
        self.assertEqual(planned[0], [("old",)])
        publish("UPDATE places.main.poi SET name = 'new'")
        self.assertEqual(read(), planned)
        main.pin({"places"})
        self.assertEqual(read()[0], [("new",)])

    def test_tables_read(self):
        """The tables listed for the change check are the ones the SQL reads."""
        for name, tables, sql, *_ in main.OVERLAYS:
            self.assertEqual(set(re.findall(r"(?:FROM|JOIN) (\w+\.\w+\.\w+)", sql)), set(tables), name)
        sql = " ".join(layer[4] for layer in main.COVERAGE_LAYERS)
        self.assertEqual(set(re.findall(r"(?:FROM|JOIN) (\w+\.\w+\.\w+)", sql)), set(main.COVERAGE_TABLES))

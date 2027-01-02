"""Check what the building_population tiles say about a building."""

import gzip
import shutil
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import duckdb

import main

ROW = "SELECT '{id}' AS id, {year} AS year, {lon} AS longitude, 35.0 AS latitude, {population}::DOUBLE AS population"


def tiles(rows: list[dict]) -> dict[tuple[int, int, int], bytes]:
    with TemporaryDirectory() as tmp, duckdb.connect() as con:
        con.sql("INSTALL spatial; LOAD spatial")
        kept = Path(tmp) / "kept.mbtiles"
        with patch.object(main, "run", side_effect=lambda *args: shutil.copy(args[2], kept)):
            main.building_population_archive(con, " UNION ALL ".join(ROW.format(**r) for r in rows), Path(tmp) / "out.pmtiles")
        db = sqlite3.connect(kept)
        found = {(z, x, y): gzip.decompress(data) for z, x, y, data in db.execute("SELECT * FROM tiles")}
        db.close()
        return found


def building(population, year=2020, lon=139.0) -> dict:
    return {"id": f"b{lon}", "year": year, "lon": lon, "population": population}


class BuildingPopulationTest(unittest.TestCase):
    def test_zooms(self):
        self.assertEqual({z for z, _, _ in tiles([building(50)])}, set(range(3, 14)))

    def test_small_buildings_look_the_same(self):
        crowd = building(500, lon=139.0001)
        at_13 = [
            {key: tile for key, tile in tiles([building(population), crowd]).items() if key[0] == 13}
            for population in ("NULL", 0.4, 9.9, 10)
        ]
        self.assertEqual(at_13[0], at_13[1])
        self.assertEqual(at_13[0], at_13[2])
        self.assertNotEqual(at_13[0], at_13[3])

    def test_no_residents(self):
        self.assertEqual(tiles([building(50)]), tiles([building(50), building(0, lon=140.0)]))

    def test_year_without_an_estimate_has_no_attribute(self):
        only = tiles([building(50)])
        both = tiles([building(50), building(50, year=2025)])
        # The tags of a feature (field 2, packed): key 0 only, then keys 0 and 1
        self.assertTrue(all(b"\x12\x02\x00\x00" in tile for tile in only.values()))
        self.assertTrue(all(b"\x12\x04\x00\x00\x01\x00" in tile for tile in both.values()))



class ReadSecret(unittest.TestCase):
    def test_a_build_with_a_token_reads_each_source_dataset_with_it(self):
        with duckdb.connect() as con:
            for dataset in ("population_estimates", "nlftp"):
                con.execute(*main.read_secret(dataset, "token"))
            found = con.sql("SELECT name, scope FROM duckdb_secrets() ORDER BY name").fetchall()
        self.assertEqual(
            found,
            [
                ("queria_nlftp", [f"{main.QUERIA}/nlftp/"]),
                ("queria_population_estimates", [f"{main.QUERIA}/population_estimates/"]),
            ],
        )

    def test_a_build_without_a_token_reads_as_anyone(self):
        self.assertIsNone(main.read_secret("population_estimates", None))


if __name__ == "__main__":
    unittest.main()

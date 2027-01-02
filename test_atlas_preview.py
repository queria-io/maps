"""Local integration test. Requires shared/, FDL_V2, tippecanoe and pmtiles."""

import csv
import hashlib
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import test_atlas_catalog


@unittest.skipUnless(
    os.environ.get("MAPS_TEST_LOCAL_FDL") == "1", "requires dedicated Maps checkout"
)
class PreviewTest(unittest.TestCase):
    def test_publish_and_restore(self):
        fixture = test_atlas_catalog.AtlasCatalogTest
        fixture.setUpClass()
        self.addCleanup(fixture.doClassCleanups)
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp).resolve()
            env = {**os.environ, "FDL_V2_STORE": str(store)}

            def run(*args, success=True):
                result = subprocess.run(
                    ["bash", "scripts/atlas-preview.sh", *args], env=env
                )
                self.assertEqual(result.returncode == 0, success)
                return json.loads((store / "datapackage.json").read_bytes())[
                    "resources"
                ]

            def assets(entry):
                doc = json.loads((store / entry["path"]).read_bytes())
                resources = {r["name"]: r for r in doc["resources"]}

                def text(name):
                    attachment = resources[name]
                    body = (store / attachment["path"]).read_bytes()
                    self.assertEqual(attachment["hash"], "sha256:" + hashlib.sha256(body).hexdigest())
                    return body.decode()

                rows = list(csv.DictReader(text("atlas-files.csv").splitlines()))
                self.assertEqual(len(rows), 8)
                self.assertIn(rows[0]["input_digest"], text("atlas-NOTICE.md"))
                paths = {r["path"] for r in doc["resources"] if r.get("fdl:role") == "asset"}
                self.assertEqual({r["path"] for r in rows}, paths)
                return paths

            (a,) = run(
                "--atlas", fixture.root / "20261230", "--source-date", "20261230"
            )
            self.assertEqual(run("--rollback", success=False), [a])
            _, b = run(
                "--atlas", fixture.root / "20261231", "--source-date", "20261231"
            )
            self.assertEqual(len(assets(b)), 8)
            self.assertTrue(assets(a).isdisjoint(assets(b)))
            self.assertEqual(
                run(
                    "--atlas",
                    fixture.root / "20261230",
                    "--source-date",
                    "20261230",
                    success=False,
                ),
                [a, b],
            )
            _, _, c = run("--rollback")
            self.assertEqual(assets(c), assets(a))
            _, _, _, d = run("--rollback")
            self.assertEqual(assets(d), assets(b))

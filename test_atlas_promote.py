"""Integrate an exported private generation into an existing local FDL store."""
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import test_atlas_catalog


@unittest.skipUnless(os.getenv("MAPS_TEST_LOCAL_FDL") == "1", "local FDL only")
class PromotionTest(unittest.TestCase):
    def test_review_gate(self):
        fixture = test_atlas_catalog.AtlasCatalogTest
        fixture.setUpClass()
        self.addCleanup(fixture.doClassCleanups)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            private, public = root / "private", root / "target"
            for store, day in ((private, "20261231"), (public, "20261230")):
                subprocess.run(
                    ["bash", "scripts/atlas-preview.sh", "--atlas", fixture.root / day, "--source-date", day],
                    env=dict(os.environ, FDL_V2_STORE=str(store)), check=True,
                )
            folder = root / "pair"
            shutil.copytree(fixture.root / "20261231", folder)
            catalog = (private / "datapackage.json").read_bytes()
            generation = hashlib.sha256(catalog).hexdigest()
            (folder / "catalog.json").write_bytes(catalog)
            manifest = private / json.loads(catalog)["resources"][0]["path"]
            shutil.copyfile(manifest, folder / "manifest.json")
            for resource in json.loads(manifest.read_bytes())["resources"]:
                if resource["name"] in {"atlas-files.csv", "atlas-NOTICE.md"}:
                    shutil.copyfile(private / resource["path"], folder / resource["name"])
            initial = (public / "datapackage.json").read_bytes()
            parent = json.loads(initial)["resources"][0]["fdl:commit"]
            env = dict(os.environ, RUNNER_TEMP=str(root), FDL_V2_STORE=str(public), FDL_ASSETS=str(root / "checked"),
                       FDL_REMOTE="http://127.0.0.1:8743/datasets/queria/maps/")
            def execute(pin):
                return subprocess.run(
                    ["bash", "scripts/build.sh", "python", "atlas_promote.py", folder, pin, parent],
                    env=env, check=False,
                ).returncode

            self.assertNotEqual(execute("0" * 64), 0)
            self.assertEqual((public / "datapackage.json").read_bytes(), initial)
            self.assertEqual(execute(generation), 0)
            refs = json.loads((public / "datapackage.json").read_bytes())["resources"]
            self.assertEqual(len(refs), 2)
            released = json.loads((public / refs[-1]["path"]).read_bytes())
            def hashes(doc):
                return {r["hash"] for r in doc["resources"] if r.get("fdl:role") == "asset"}
            self.assertEqual(hashes(released), hashes(json.loads(manifest.read_bytes())))
            self.assertEqual(len(hashes(released)), 8)

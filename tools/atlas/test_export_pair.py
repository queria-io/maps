"""Check the read-only release export without cloud credentials."""
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import export_pair


class ExportTest(unittest.TestCase):
    def test_export(self):
        commit = str(uuid4())
        content = {}
        resources = []

        def add(name, data):
            sha = hashlib.sha256(data).hexdigest()
            path = "assets/" + sha
            content[path] = data
            row = {"hash": "sha256:" + sha, "name": name, "bytes": len(data), "path": path}
            resources.append(row)
            return path, sha

        csv = "filename,sha256,path,bytes\n"
        for name in ("low", "detail", "z12", "z13", "q0", "q1", "q2", "q3"):
            key, sha = add(name, name.encode())
            resources[-1]["fdl:role"] = "asset"
            csv += f"{name}.pmtiles,{sha},{key},{len(name)}\n"
        add("atlas-files.csv", csv.encode())
        add("atlas-NOTICE.md", b"OSM")
        manifest = "datapackage-" + commit + ".json"
        data = json.dumps({"fdl:commit": commit, "resources": resources}).encode()
        content[manifest] = data
        version = {"path": manifest, "hash": "sha256:" + hashlib.sha256(data).hexdigest(), "fdl:commit": commit}
        catalog = json.dumps({"resources": [version]})
        generation = hashlib.sha256(catalog.encode()).hexdigest()
        now = (generation, None, "etag")
        self.enterContext(patch.dict(os.environ, {"ATLAS_BUCKET": "test-private"}))
        storage = self.enterContext(patch.object(export_pair, "storage"))
        storage.current.return_value = now
        storage.load.return_value = {"catalog": catalog}
        storage.head.return_value = {"ContentLength": len(data)}
        storage.target.side_effect = lambda key: {"Key": key}
        storage.client.return_value.download_file.side_effect = lambda Key, Filename: Path(Filename).write_bytes(content[Key])
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "out"
            export_pair.export_pair(generation, target)
            self.assertEqual(len(list(target.glob("*.pmtiles"))), 8)
            self.assertEqual((target / "detail.pmtiles").read_bytes(), b"detail")
            failed = target.with_name("failed")
            content[key] = b"xx"
            with self.assertRaisesRegex(ValueError, "checksum"):
                export_pair.export_pair(generation, failed)
            self.assertFalse(failed.exists())
            with self.assertRaisesRegex(ValueError, "expected"):
                export_pair.export_pair("a" * 64, failed)

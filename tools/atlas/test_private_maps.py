"""Exercise the private catalog without credentials or a network."""

import base64
import hashlib
import io
import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import private_maps as maps
from botocore.exceptions import ClientError


def error(code):
    return ClientError({"ResponseMetadata": {"HTTPStatusCode": code}}, "test")


class Store:
    def __init__(self):
        self.objects = {}

    def get_object(self, *, Key, Bucket):
        if Key not in self.objects:
            raise error(404)
        body, metadata = self.objects[Key]
        return {
            "Body": io.BytesIO(body),
            "Metadata": metadata,
            "ETag": maps.digest(body),
        }

    def head_object(self, *, Key, Bucket, ChecksumMode):
        body = self.get_object(Key=Key, Bucket=Bucket)["Body"].read()
        return {
            "ContentLength": len(body),
            "ChecksumSHA256": base64.b64encode(hashlib.sha256(body).digest()).decode(),
        }

    def put_object(self, *, Key, Body, Metadata=None, **kwargs):
        if kwargs.get("IfNoneMatch") == "*":
            if Key in self.objects:
                raise error(412)
        elif kwargs["IfMatch"] != maps.digest(self.objects[Key][0]):
            raise error(412)
        self.objects[Key] = (Body if isinstance(Body, bytes) else Body.read(), Metadata)

    def delete_object(self, *, Key, Bucket):
        del self.objects[Key]


def asset(name):
    return "assets/" + maps.digest(name.encode())


class SnapshotTest(unittest.TestCase):
    def test_full_range_read_before_switch(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "manifest").write_text("{}")
            catalog = json.dumps({"resources": [{"path": "manifest"}]})
            data = b"credited"
            sha = maps.digest(data)
            files = {"assets/" + sha: (len(data), sha)}
            self.enterContext(patch.object(maps, "atlas_assets", return_value=files))
            client = self.enterContext(patch.object(maps, "client")).return_value
            client.get_object.side_effect = [
                OSError("retry"),
                {"Body": io.BytesIO(data), "ContentRange": "bytes 0-7/8"},
                {"Body": io.BytesIO(b"modified"), "ContentRange": "bytes 0-7/8"},
                {"Body": io.BytesIO(data), "ContentRange": "bytes 1-8/9"},
            ]
            with patch.dict(os.environ, {"ATLAS_BUCKET": "test-private"}):
                maps.verify_downloads(root, catalog)
                self.assertEqual(client.get_object.call_args.kwargs["Range"], "bytes=0-7")
                with self.assertRaisesRegex(ValueError, "checksum"):
                    maps.verify_downloads(root, catalog)
                with self.assertRaisesRegex(ValueError, "short read"):
                    maps.verify_downloads(root, catalog)

    def test_atlas_documents_must_match_one_generation(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "assets").mkdir()

            def resource(name, data):
                sha = maps.digest(data)
                path = "assets/" + sha
                (directory / path).write_bytes(data)
                return {"name": name, "path": path, "bytes": len(data), "hash": "sha256:" + sha}

            token = "a" * 64
            keys = ("low", "z12", "z13", "q0", "q1", "q2", "q3", "detail")
            csv = "filename,input_digest,path,bytes,sha256\n"
            for key in keys:
                sha = maps.digest(key.encode())
                csv += f"{key}.pmtiles,{token},assets/{sha},4,{sha}\n"
            records = [
                resource("atlas-NOTICE.md", token.encode()),
                resource("atlas-files.csv", csv.encode()),
            ]
            doc = {"resources": records}
            self.assertEqual(len(maps.atlas_assets(directory, doc)), 8)
            records[0] = resource("atlas-NOTICE.md", b"wrong generation")
            with self.assertRaisesRegex(ValueError, "inconsistent"):
                maps.atlas_assets(directory, doc)
            (directory / records[1]["path"]).write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError, "bad Atlas document"):
                maps.atlas_assets(directory, doc)

    def test_replace_atlas_keep_other_assets_and_reject_missing_rows(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            base = directory / "snapshot.json"
            rows = [
                {"name": name, "sha256": maps.digest(name.encode()), "bytes": 4}
                for name in ("building", "atlas", "atlas_detail")
            ]
            resources = [
                {"fdl:role": "asset", "path": "assets/" + row["sha256"], "bytes": 4}
                for row in rows
            ]
            base.write_text(json.dumps({"fdl:commit": "base", "resources": resources}))
            (directory / "tiles.jsonl").write_text("\n".join(map(json.dumps, rows)))
            sections = directory / "tile_sections.jsonl"
            sections.write_text(json.dumps(dict(rows[1], section="z12")))
            self.assertEqual(maps.retained_snapshot(base)["resources"], resources[:1])
            (directory / "tiles.jsonl").write_text(json.dumps(rows[2]))
            with self.assertRaisesRegex(ValueError, "snapshot rows"):
                maps.retained_snapshot(base)


class PrivateMapsTest(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.enterContext(patch.object(maps, "client", return_value=self.store))
        self.enterContext(patch.dict(os.environ, {"ATLAS_BUCKET": "test-private"}))
        self.a = self.stage("20260101")
        self.first = maps.switch(maps.current(), self.a)
        self.b = self.stage("20260201")
        self.second = maps.switch(self.first, self.b)

    def stage(self, day, *, invalid=False):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "assets").mkdir()
            files = {}
            for name in ("shared", day):
                data = name.encode()
                (directory / asset(name)).write_bytes(data)
                files[asset(name)] = (len(data), maps.digest(data))
            if invalid:
                (directory / asset(day)).unlink()
            with patch.object(maps, "inventory", return_value=(day.encode(), files)):
                return maps.stage(directory, "source", day)

    def test_rollback_and_restore_preserve_both_generations(self):
        self.assertEqual(self.second[:2], (self.b, self.a))
        saved = self.store.objects.copy()
        back = maps.switch(self.second, self.a, rollback=True)
        self.assertEqual(back[:2], (self.a, self.b))
        maps.prune(back, self.b)
        maps.switch(back, self.b, rollback=True)
        self.assertEqual(self.store.objects, saved)

    def test_failed_stage_does_not_change_serving_or_rollback(self):
        saved = self.store.objects.copy()
        with self.assertRaises(FileNotFoundError):
            self.stage("20260301", invalid=True)
        self.assertEqual(self.store.objects, saved)
        self.assertEqual(maps.switch(self.second, self.a, rollback=True)[0], self.a)

    def test_corrupt_candidate_cannot_be_activated(self):
        c = self.stage("20260301")
        self.store.objects[maps.ROOT + asset("20260301")] = (b"xxxxxxxx", None)
        with self.assertRaisesRegex(ValueError, "missing or corrupt"):
            maps.switch(self.second, c)
        self.assertEqual(maps.current(), self.second)

    def test_stale_writer_and_accidental_downgrade_rejected(self):
        with self.assertRaises(ClientError) as exc:
            maps.switch(self.first, self.stage("20260301"))
        self.assertEqual(
            exc.exception.response["ResponseMetadata"]["HTTPStatusCode"], 412
        )
        with self.assertRaisesRegex(ValueError, "older source"):
            maps.switch(self.second, self.a)
        self.assertEqual(maps.current(), self.second)

    def test_prune_only_unshared_files_of_retired_release(self):
        third = maps.switch(self.second, self.stage("20260301"))
        before = set(self.store.objects)
        maps.prune(third, self.a)
        self.assertEqual(
            before - self.store.objects.keys(),
            {maps.ROOT + asset("20260101"), maps.ROOT + maps.descriptor(self.a)},
        )
        self.assertEqual(maps.switch(third, self.b, rollback=True)[0], self.b)

    def test_prune_aborts_when_pointer_changed_or_fallback_missing(self):
        third = maps.switch(self.second, self.stage("20260301"))
        back = maps.switch(third, self.b, rollback=True)
        saved = self.store.objects.copy()
        with self.assertRaisesRegex(ValueError, "generation changed"):
            maps.prune(third, self.a)
        self.assertEqual(self.store.objects, saved)
        del self.store.objects[maps.ROOT + asset("20260301")]
        saved = self.store.objects.copy()
        with self.assertRaisesRegex(ValueError, "missing or corrupt"):
            maps.prune(back, self.a)
        self.assertEqual(self.store.objects, saved)

    def test_restore_when_active_asset_missing(self):
        del self.store.objects[maps.ROOT + asset("20260201")]
        back = maps.switch(self.second, self.a, rollback=True)
        self.assertEqual(back[:2], (self.a, self.b))
        with self.assertRaisesRegex(ValueError, "missing or corrupt"):
            maps.switch(back, self.b, rollback=True)

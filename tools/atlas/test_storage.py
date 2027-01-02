import base64
import hashlib
import unittest
from unittest.mock import patch

from botocore.exceptions import ClientError

import storage


class Fake:
    def __init__(self):
        self.parts = {}
        self.stored = None
        self.aborted = False

    def head_object(self, **kwargs):
        if self.stored is None:
            raise ClientError(
                {"Error": {"Code": "404"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
                "HeadObject",
            )
        return self.stored

    def create_multipart_upload(self, **kwargs):
        return {"UploadId": "test"}

    def upload_part(self, PartNumber, Body, ContentMD5, **kwargs):
        digest = hashlib.md5(Body, usedforsecurity=False).digest()
        assert ContentMD5 == base64.b64encode(digest).decode()
        self.parts[PartNumber] = Body
        return {"ETag": f'"{digest.hex()}"'}

    def complete_multipart_upload(self, MultipartUpload, **kwargs):
        rows = MultipartUpload["Parts"]
        assert [p["PartNumber"] for p in rows] == list(range(1, len(rows) + 1))
        raw = b"".join(bytes.fromhex(p["ETag"].strip('"')) for p in rows)
        etag = hashlib.md5(raw, usedforsecurity=False).hexdigest() + f"-{len(rows)}"
        self.stored = {
            "ETag": f'"{etag}"',
            "ContentLength": sum(map(len, self.parts.values())),
        }
        return dict(self.stored)

    def abort_multipart_upload(self, **kwargs):
        self.aborted = True


class TestStorage(unittest.TestCase):
    @patch.object(storage, "PART", 32768)
    def test_stream(self):
        for size in (16384, 32768, 32769, 65536, 3 * 32768 + 200):
            client = Fake()
            header = b"h" * storage.HEADER
            data = bytes(range(256)) * (size // 256) + bytes(size % 256)
            with storage.Multipart(client, "bucket", "file") as out:
                out.write(data[:13])
                out.flush()
                out.write(data[13:])
                self.assertEqual(out.tell(), size)
                self.assertNotIn(1, client.parts)
                obj = out.finish(header)
            self.assertFalse(client.aborted)
            parts = [client.parts[i] for i in sorted(client.parts)]
            self.assertEqual(b"".join(parts), header + data[storage.HEADER :])
            self.assertTrue(all(len(p) == storage.PART for p in parts[:-1]))
            self.assertTrue(0 < len(parts[-1]) <= storage.PART)
            self.assertEqual(obj["bytes"], size)
            self.assertEqual(
                obj["sha256_by_part"], [hashlib.sha256(p).hexdigest() for p in parts]
            )

    def test_large_directory(self):
        client = Fake()
        with storage.Multipart(client, "bucket", "file") as out:
            out.write(bytes(45 << 20))
            out.write(bytes(56 << 20))
            self.assertEqual(list(client.parts), [2, 3])
            out.finish(bytes(storage.HEADER))
        self.assertEqual(
            [len(client.parts[i]) >> 20 for i in range(1, 5)], [32, 32, 32, 5]
        )

    def test_no_overwrite(self):
        for already_exists in (True, False):
            client = Fake()
            if already_exists:
                client.stored = {}
            with (
                self.assertRaises(FileExistsError),
                storage.Multipart(client, "bucket", "file") as out,
            ):
                out.write(bytes(storage.HEADER))
                client.stored = {}
                out.finish(bytes(storage.HEADER))
            self.assertEqual(client.aborted, not already_exists)

    def test_abort(self):
        client = Fake()
        client.upload_part = lambda **kw: {"ETag": "bad"}
        with (
            self.assertRaises(IOError),
            storage.Multipart(client, "bucket", "file") as out,
        ):
            out.write(bytes(storage.HEADER))
            out.finish(bytes(storage.HEADER))
        self.assertTrue(client.aborted)
        self.assertIsNone(client.stored)

    def test_incomplete(self):
        client = Fake()
        with (
            self.assertRaises(RuntimeError),
            storage.Multipart(client, "bucket", "file") as out,
        ):
            out.write(b"unfinished")
        self.assertTrue(client.aborted)

    def test_bad_head(self):
        client = Fake()
        complete = client.complete_multipart_upload

        def truncated(**kwargs):
            result = complete(**kwargs)
            client.stored["ContentLength"] -= 1
            return result

        client.complete_multipart_upload = truncated
        with (
            self.assertRaises(IOError),
            storage.Multipart(client, "bucket", "file") as out,
        ):
            out.write(bytes(storage.HEADER))
            out.finish(bytes(storage.HEADER))
        self.assertFalse(client.aborted)

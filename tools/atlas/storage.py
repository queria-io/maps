"""Bounded-memory PMTiles writer for a unique, immutable R2 object key."""

import base64
import hashlib

from botocore.exceptions import ClientError

PART = 32 * 1024**2
HEADER = 16384


def _md5(data):
    # R2 requires Content-MD5 for the transport integrity check.
    return hashlib.md5(data, usedforsecurity=False).digest()


class Multipart:
    """Keep part 1 local until the root directory is known.

    Callers must use a unique run_id-attempt prefix and serialize writers.
    HEAD prevents accidental reuse, but does not provide a cross-writer lock.
    """

    def __init__(self, client, bucket, key):
        self.client = client
        self.obj = {"Bucket": bucket, "Key": key}
        self.upload = None
        self.first = bytearray()
        self.tail = bytearray()
        self.total = 0
        self.parts = {}

    def _expect_missing(self):
        try:
            self.client.head_object(**self.obj)
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
                raise
        else:
            raise FileExistsError("refusing to replace a completed object")

    def __enter__(self):
        if self.upload or self.total:
            raise RuntimeError("writer already used")
        self._expect_missing()
        result = self.client.create_multipart_upload(
            **self.obj, ContentType="application/vnd.pmtiles"
        )
        self.upload = dict(**self.obj, UploadId=result["UploadId"])
        return self

    def __exit__(self, typ, exc, traceback):
        if self.upload:
            try:
                self.client.abort_multipart_upload(**self.upload)
            except Exception as abort_error:
                if exc is None:
                    raise
                exc.add_note(f"abort also failed: {type(abort_error).__name__}")
            finally:
                self.upload = None
            if exc is None:
                raise RuntimeError("writer exited without finish()")

    def tell(self):
        return self.total

    def flush(self):
        # An incomplete part may only be uploaded at end of stream.
        pass

    def _send(self, number, block):
        body = bytes(block)
        digest = _md5(body)
        response = self.client.upload_part(
            **self.upload,
            PartNumber=number,
            Body=body,
            ContentMD5=base64.b64encode(digest).decode("ascii"),
        )
        if response["ETag"].strip('"') != digest.hex():
            raise OSError(f"bad part ETag for part {number}")
        self.parts[number] = (digest, hashlib.sha256(body).hexdigest())

    def write(self, data):
        if not self.upload:
            raise RuntimeError("writer is not active")
        size = len(data)
        self.total += size
        if len(self.first) == PART and len(self.tail) + size < PART:
            self.tail.extend(data)
            return size
        remaining = memoryview(data)
        if len(self.first) < PART:
            n = min(size, PART - len(self.first))
            self.first.extend(remaining[:n])
            remaining = remaining[n:]
        while remaining:
            n = min(len(remaining), PART - len(self.tail))
            self.tail.extend(remaining[:n])
            remaining = remaining[n:]
            if len(self.tail) == PART:
                self._send(2 + len(self.parts), self.tail)
                self.tail.clear()
        return size

    def finish(self, head):
        if not self.upload:
            raise RuntimeError("writer is not active")
        if len(head) != HEADER or self.total < HEADER:
            raise ValueError("missing reserved PMTiles header")
        if self.tail:
            self._send(2 + len(self.parts), self.tail)
            self.tail.clear()
        self.first[:HEADER] = head
        self._send(1, self.first)
        self.first.clear()
        ordered = [self.parts[i + 1] for i in range(len(self.parts))]
        etag = _md5(b"".join(md for md, _ in ordered)).hex() + f"-{len(ordered)}"
        parts = [
            {"PartNumber": i, "ETag": f'"{md.hex()}"'}
            for i, (md, _) in enumerate(ordered, 1)
        ]
        self._expect_missing()
        result = self.client.complete_multipart_upload(
            IfNoneMatch="*", **self.upload, MultipartUpload={"Parts": parts}
        )
        self.upload = None
        stored = self.client.head_object(**self.obj)
        if (
            result["ETag"].strip('"') != etag
            or stored["ETag"].strip('"') != etag
            or stored["ContentLength"] != self.total
        ):
            raise OSError("completed object failed verification")
        return {
            "key": self.obj["Key"],
            "bytes": self.total,
            "etag": etag,
            "sha256_by_part": [sha for _, sha in ordered],
        }
